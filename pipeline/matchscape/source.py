"""Lecture d'un match StatsBomb Open Data et mise dans un repère unique.

Deux conventions de StatsBomb sont défaites ici, et nulle part ailleurs :

- chaque événement est décrit du point de vue de l'équipe qui agit, toujours de
  gauche à droite, quelle que soit la mi-temps ;
- le chronomètre repart à chaque période, temps additionnel compris.

En sortie : des mètres (origine au centre, x vers la droite, y vers le fond), les
équipes changent de côté à chaque période, et un seul temps continu en secondes.
"""

from __future__ import annotations

import json
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

BASE_URL = "https://raw.githubusercontent.com/statsbomb/open-data/master/data"
LENGTH, WIDTH = 105.0, 68.0
# Real half-time lasts 15 min. Players only need the time to walk to the other side.
BREAK = 28.0
# After the last whistle: time to see the winners celebrate.
EPILOGUE = 16.0
SHOOTOUT = 5


@dataclass
class Player:
    idx: int
    id: int
    name: str
    number: int
    team: int  # 0 home, 1 away
    position: int  # StatsBomb position id, 1 to 25
    on: float
    off: float
    starter: bool


@dataclass
class Event:
    t: float
    period: int
    type: str
    team: int
    player: int | None
    pos: np.ndarray | None
    raw: dict[str, Any]
    duration: float = 0.0
    end: np.ndarray | None = None  # x, y, z


@dataclass
class Frame:
    """Une image 360 : des positions réelles, mais anonymes."""

    t: float
    period: int
    actor: int | None
    # one array (n, 2) per team, and the index of the keeper in it (or None)
    points: tuple[np.ndarray, np.ndarray]
    keeper: tuple[int | None, int | None]
    actor_point: np.ndarray | None


@dataclass
class Match:
    id: int
    teams: list[str]
    title: str
    players: list[Player]
    events: list[Event]
    frames: list[Frame]
    period_start: dict[int, float]
    period_end: dict[int, float]
    by_id: dict[int, int] = field(default_factory=dict)

    @property
    def duration(self) -> float:
        return max(self.period_end.values())

    def side(self, team: int, period: int) -> int:
        """+1 si l'équipe attaque vers x positif pendant cette période."""
        home = 1 if period % 2 == 1 else -1
        return home if team == 0 else -home


def fetch(match_id: int, cache: Path) -> dict[str, Any]:
    """Télécharge les trois fichiers du match, une seule fois."""
    out = {}
    cache.mkdir(parents=True, exist_ok=True)
    for kind in ("events", "lineups", "three-sixty"):
        path = cache / f"{match_id}_{kind}.json"
        if not path.exists():
            with urllib.request.urlopen(f"{BASE_URL}/{kind}/{match_id}.json", timeout=60) as r:
                path.write_bytes(r.read())
        out[kind] = json.loads(path.read_text(encoding="utf-8"))
    return out


def to_metres(loc: list[float], side: int) -> np.ndarray:
    """120 x 80, origine en haut à gauche, vers des mètres centrés."""
    return np.array([(loc[0] / 120 - 0.5) * LENGTH * side, (0.5 - loc[1] / 80) * WIDTH * side])


# Without a keeper in view, what a mirrored frame of these types turned out to be.
SEEN_BY_OPPONENT = {"Ball Receipt*", "Duel"}


def frame_viewpoint(
    freeze_frame: list[dict[str, Any]], location: list[float], event_type: str
) -> tuple[bool, bool]:
    """De quel point de vue cette image 360 est-elle enregistrée ?

    Elle devrait être dans le repère de l'équipe qui agit. Ce n'est pas toujours vrai, et la
    documentation n'en parle pas : pour un événement subi ou raté (faute obtenue, ballon
    perdu, réception manquée), l'image vient de l'événement jumeau de l'adversaire.

    Renvoie (repère retourné, équipes échangées). Le premier se lit sur l'acteur, qui se
    retrouve au symétrique de l'événement ; le second sur les gardiens, qui doivent être
    chacun devant leur but.
    """
    actor = next((p["location"] for p in freeze_frame if p["actor"]), None)
    mirrored = False
    if actor is not None:
        here = np.hypot(actor[0] - location[0], actor[1] - location[1])
        there = np.hypot(120 - actor[0] - location[0], 80 - actor[1] - location[1])
        mirrored = bool(there < here)
    votes = 0
    for p in freeze_frame:
        if p["keeper"]:
            x = 120 - p["location"][0] if mirrored else p["location"][0]
            votes += 1 if (x < 60) == p["teammate"] else -1
    swapped = votes < 0 if votes else mirrored and event_type in SEEN_BY_OPPONENT
    return mirrored, swapped


def _seconds(ts: str) -> float:
    h, m, s = ts.split(":")
    return int(h) * 3600 + int(m) * 60 + float(s)


def _players(raw: dict[str, Any], team_ids: list[int], clock) -> list[Player]:
    info = {}
    for lineup in raw["lineups"]:
        for p in lineup["lineup"]:
            name = p.get("player_nickname") or p["player_name"]
            info[p["player_id"]] = (name, p["jersey_number"], team_ids.index(lineup["team_id"]))

    end = float("inf")
    players: dict[int, Player] = {}

    def add(pid: int, position: int, on: float, starter: bool) -> None:
        name, number, team = info[pid]
        players[pid] = Player(len(players), pid, name, number, team, position, on, end, starter)

    for e in raw["events"]:
        if e["type"]["name"] == "Starting XI":
            for p in e["tactics"]["lineup"]:
                add(p["player"]["id"], p["position"]["id"], 0.0, True)
    for e in raw["events"]:
        kind = e["type"]["name"]
        if kind == "Substitution":
            t = clock(e)
            players[e["player"]["id"]].off = t
            add(e["substitution"]["replacement"]["id"], e["position"]["id"], t, False)
        card = e.get("foul_committed", e.get("bad_behaviour", {})).get("card", {}).get("name", "")
        if card in ("Red Card", "Second Yellow"):
            players[e["player"]["id"]].off = clock(e)
    return list(players.values())


def load(match_id: int, cache: Path) -> Match:
    return parse(match_id, fetch(match_id, cache))


def parse(match_id: int, raw: dict[str, Any]) -> Match:
    events = sorted(raw["events"], key=lambda e: e["index"])
    starts = [e for e in events if e["type"]["name"] == "Starting XI"]
    team_ids = [e["team"]["id"] for e in starts]
    teams = [e["team"]["name"] for e in starts]

    length: dict[int, float] = {}
    for e in events:
        length[e["period"]] = max(length.get(e["period"], 0.0), _seconds(e["timestamp"]))
    length[max(length)] += EPILOGUE
    start: dict[int, float] = {}
    cursor = 0.0
    for period in sorted(length):
        start[period] = cursor
        cursor += length[period] + BREAK
    stop = {p: start[p] + length[p] for p in length}

    def clock(e: dict[str, Any]) -> float:
        return start[e["period"]] + _seconds(e["timestamp"])

    players = _players(raw, team_ids, clock)
    match = Match(match_id, teams, " - ".join(teams), players, [], [], start, stop)
    match.by_id = {p.id: p.idx for p in players}
    for p in players:
        p.off = min(p.off, match.duration)

    lookup = {}
    for e in events:
        team = team_ids.index(e["team"]["id"])
        side = match.side(team, e["period"])
        detail = e.get(e["type"]["name"].lower().replace(" ", "_"), {})
        end = detail.get("end_location")
        end_xyz = None
        if end:
            # StatsBomb heights are in yards, like the 120-long pitch
            z = end[2] * 0.9144 if len(end) == 3 else 0.0
            end_xyz = np.array([*to_metres(end, side), z])
        event = Event(
            t=clock(e),
            period=e["period"],
            type=e["type"]["name"],
            team=team,
            player=match.by_id.get(e.get("player", {}).get("id")),
            pos=to_metres(e["location"], side) if "location" in e else None,
            raw=e,
            duration=float(e.get("duration") or 0.0),
            end=end_xyz,
        )
        match.events.append(event)
        lookup[e["id"]] = event

    for f in raw["three-sixty"]:
        event = lookup.get(f["event_uuid"])
        if event is None or event.period == SHOOTOUT:
            continue
        mirrored, swapped = (
            frame_viewpoint(f["freeze_frame"], event.raw["location"], event.type)
            if "location" in event.raw
            else (False, False)
        )
        side = match.side(event.team, event.period) * (-1 if mirrored else 1)
        owner = 1 - event.team if swapped else event.team
        points: tuple[list, list] = ([], [])
        keeper: list[int | None] = [None, None]
        actor_point = None
        for p in f["freeze_frame"]:
            xy = to_metres(p["location"], side)
            if p["actor"] and not swapped:
                actor_point = xy
                continue
            team = owner if p["teammate"] else 1 - owner
            if p["keeper"]:
                keeper[team] = len(points[team])
            points[team].append(xy)
        match.frames.append(
            Frame(
                t=event.t,
                period=event.period,
                # a swapped frame is centred on an opponent, who stays anonymous
                actor=None if swapped else event.player,
                points=(
                    np.array(points[0]).reshape(-1, 2),
                    np.array(points[1]).reshape(-1, 2),
                ),
                keeper=(keeper[0], keeper[1]),
                actor_point=actor_point,
            )
        )
    match.frames.sort(key=lambda f: f.t)
    return match
