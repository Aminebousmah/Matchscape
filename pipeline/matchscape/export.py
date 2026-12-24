"""Écrit le match pour le navigateur : un JSON pour le récit, un binaire pour le mouvement.

Le binaire est UNE suite continue du début à la fin. L'ancien format découpait le match en
317 séquences, et chaque raccord cassait la vitesse des joueurs.
"""

from __future__ import annotations

import argparse
import gzip
import json
from pathlib import Path

import numpy as np

from .ball import Key, build, restart_of
from .source import SHOOTOUT, Match, load
from .tracks import DT, Tracks, solve

STEP = 0.4  # seconds between two stored positions; the renderer interpolates with a cubic
UNIT = 0.02  # metres
WALK_OFF = 14.0

ACTIONS = [
    "pass", "long", "shot", "head", "throw", "tackle", "dive", "catch", "kick",
    "celebrate", "fall", "penalty",
]  # fmt: skip

KITS = {
    "Argentina": {"short": "ARG", "shirt": "#f4f6f8", "stripe": "#6cb4e4", "shorts": "#f4f6f8",
                  "socks": "#f4f6f8", "keeper": "#2f9e58", "ui": "#6cb4e4"},
    "France": {"short": "FRA", "shirt": "#1b2a57", "stripe": "#1b2a57", "shorts": "#eef0f4",
               "socks": "#c8323c", "keeper": "#e9c43a", "ui": "#3f5fd0"},
}  # fmt: skip
DEFAULT_KITS = (
    {"shirt": "#c8323c", "stripe": "#c8323c", "shorts": "#f4f6f8", "socks": "#c8323c",
     "keeper": "#2f9e58", "ui": "#e0525c"},
    {"shirt": "#22355f", "stripe": "#22355f", "shorts": "#22355f", "socks": "#22355f",
     "keeper": "#e9c43a", "ui": "#5a7fe0"},
)  # fmt: skip


def actions(match: Match, scored: list[dict]) -> list[list]:
    """[instant, joueur, geste, dx, dy, destinataire] : quoi jouer, quand, et vers où."""
    out = []

    def add(t: float, player: int, name: str, toward=(0.0, 0.0), target: int = -1) -> None:
        norm = float(np.hypot(*toward)) or 1.0
        direction = [round(float(c) / norm, 2) for c in toward]
        out.append([round(t, 2), player, ACTIONS.index(name), *direction, target])

    for e in match.events:
        if e.player is None or e.pos is None:
            continue
        toward = e.end[:2] - e.pos if e.end is not None else (0.0, 0.0)
        if e.type == "Pass":
            p = e.raw["pass"]
            body = p.get("body_part", {}).get("name")
            length = float(np.hypot(*toward))
            name = "pass"
            if restart_of(e) == "Throw-in":
                name = "throw"
            elif body == "Head":
                name = "head"
            elif restart_of(e) == "Goal Kick":
                name = "kick"
            elif length > 28 or p.get("height", {}).get("name") == "High Pass":
                name = "long"
            target = -1
            if "outcome" not in p:
                target = match.by_id.get(p.get("recipient", {}).get("id"), -1)
            add(e.t, e.player, name, toward, target)
        elif e.type == "Shot":
            head = e.raw["shot"].get("body_part", {}).get("name") == "Head"
            still = e.raw["shot"]["type"]["name"] == "Penalty"
            add(e.t, e.player, "head" if head else "penalty" if still else "shot", toward)
        elif e.type == "Clearance":
            add(e.t, e.player, "head" if e.raw.get("clearance", {}).get("head") else "long")
        elif e.type == "Duel" and e.raw["duel"]["type"]["name"] == "Tackle":
            add(e.t, e.player, "tackle")
        elif e.type == "Foul Won":
            add(e.t, e.player, "fall")
        elif e.type == "Goal Keeper":
            kind = e.raw["goalkeeper"]["type"]["name"]
            if kind in (
                "Shot Saved",
                "Goal Conceded",
                "Penalty Saved",
                "Penalty Conceded",
                "Shot Saved to Post",
                "Saved to Post",
            ):
                shot = next(
                    (s for s in match.events
                     if s.type == "Shot" and s.raw["id"] in e.raw.get("related_events", [])),
                    None,
                )  # fmt: skip
                side = (0.0, 1.0 if shot is None or shot.end[1] >= 0 else -1.0)
                add((shot or e).t + 0.12, e.player, "dive", side)
            elif kind in ("Collected", "Smother", "Punch"):
                add(e.t, e.player, "catch")
    for g in scored:
        if g["period"] != SHOOTOUT:
            add(g["t"] + 2.4, g["player"], "celebrate")
    if SHOOTOUT in match.period_end:
        winners = [
            p for p in match.players if p.team == scored[-1]["team"] and p.off >= match.duration
        ]
        for i, p in enumerate(winners):
            for k in range(2):
                add(match.duration - 10.0 + 4.6 * k + (i * 0.37) % 1.3, p.idx, "celebrate")
    out.sort(key=lambda a: a[0])
    return out


def goals(match: Match, keys: list[Key]) -> list[dict]:
    """Un but est annoncé quand le ballon affiché entre dans la cage, pas avant."""
    starts = np.array([k.t for k in keys])
    score, shootout = [0, 0], [0, 0]
    out = []
    for e in match.events:
        scored = e.type == "Shot" and e.raw["shot"]["outcome"]["name"] == "Goal"
        if not (scored or e.type == "Own Goal For"):
            continue
        board = shootout if e.period == SHOOTOUT else score
        board[e.team] += 1
        kind = e.raw.get("shot", {}).get("type", {}).get("name", "Own Goal")
        struck = int(np.argmin(np.abs(starts - e.t)))
        out.append({"t": round(float(keys[struck + 1].t), 2), "period": e.period, "team": e.team,
                    "player": e.player, "kind": kind, "score": list(score),
                    "shootout": list(shootout)})  # fmt: skip
    return out


def story(match: Match, scored: list[dict]) -> list[dict]:
    """Ce que montre la frise : buts, tirs, cartons, remplacements."""
    out = [{"type": "goal", **g, "minute": _minute(match, g["t"], g["period"])} for g in scored]
    for e in match.events:
        base = {"t": round(e.t, 2), "period": e.period, "team": e.team, "player": e.player,
                "minute": e.raw["minute"] + 1}  # fmt: skip
        if e.type == "Shot" and e.period != SHOOTOUT:
            s = e.raw["shot"]
            out.append({"type": "shot", **base, "xg": round(s["statsbomb_xg"], 3),
                        "outcome": s["outcome"]["name"]})  # fmt: skip
        elif e.type == "Shot" and e.raw["shot"]["outcome"]["name"] != "Goal":
            out.append({"type": "miss", **base})
        elif e.type == "Substitution":
            replacement = match.by_id[e.raw["substitution"]["replacement"]["id"]]
            out.append({"type": "sub", **base, "replacement": replacement})
        card = e.raw.get("foul_committed", e.raw.get("bad_behaviour", {})).get("card")
        if card:
            out.append({"type": "card", **base, "card": card["name"]})
    out.sort(key=lambda s: s["t"])
    return out


def _minute(match: Match, t: float, period: int) -> int:
    first = {1: 0, 2: 45, 3: 90, 4: 105, 5: 120}[period]
    return first + int((t - match.period_start[period]) // 60) + 1


def pack(match: Match, tracks: Tracks, keys: list[Key]) -> tuple[bytes, list[dict]]:
    """Positions en int16, codées par doubles différences : presque que des petits nombres."""
    every = int(round(STEP / DT))
    chunks, index = [], []
    offset = 0
    for p in match.players:
        a = int(p.on / STEP)
        b = min(int((p.off + WALK_OFF) / STEP) + 2, (len(tracks.t) - 1) // every)
        q = np.round(tracks.pos[a * every : b * every + 1 : every, p.idx] / UNIT).astype(np.int64)
        for axis in (0, 1):
            d1 = np.diff(q[:, axis], prepend=0)
            d2 = np.diff(d1, prepend=0)
            chunks.append(d2.astype("<i2").tobytes())
        index.append({"first": a, "count": len(q), "offset": offset})
        offset += 2 * len(q)
    motion = b"".join(chunks)
    motion += b"\0" * (-len(motion) % 4)
    ball = np.array([[k.t, *k.pos, k.kind, k.apex, k.player] for k in keys], dtype="<f4").tobytes()
    return motion + ball, [{"motion_bytes": len(motion), "ball_keys": len(keys)}, *index]


def export(match: Match, tracks: Tracks, out: Path, quality: dict | None = None) -> dict:
    keys, dead = build(match, tracks)
    scored = goals(match, keys)
    blob, (layout, *index) = pack(match, tracks, keys)
    teams = []
    for i, name in enumerate(match.teams):
        kit = {"short": name[:3].upper(), **DEFAULT_KITS[i], **KITS.get(name, {})}
        teams.append({"name": name, **kit})
    doc = {
        "id": match.id,
        "title": match.title,
        "source": "StatsBomb Open Data",
        "duration": round(match.duration, 2),
        "step": STEP,
        "unit": UNIT,
        "layout": layout,
        "teams": teams,
        "players": [
            {"name": p.name, "number": p.number, "team": p.team, "keeper": p.position == 1,
             "on": round(p.on, 2), "off": round(p.off, 2), **index[p.idx]}
            for p in match.players
        ],
        "periods": [
            {"id": k, "start": round(start, 2), "end": round(match.period_end[k], 2)}
            for k, start in match.period_start.items()
        ],
        "dead": [[round(a, 2), round(b, 2)] for a, b in dead],
        "possession": _possession(match),
        "story": story(match, scored),
        "actionNames": ACTIONS,
        "actions": actions(match, scored),
        "quality": quality or {},
    }  # fmt: skip
    out.mkdir(parents=True, exist_ok=True)
    text = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))
    (out / "match.json").write_text(text, encoding="utf-8")
    # mtime=0: same input, same bytes
    (out / "motion.bin.gz").write_bytes(gzip.compress(blob, 9, mtime=0))
    return doc


def _possession(match: Match) -> list[list]:
    """[instant, équipe] à chaque changement de possession."""
    out: list[list] = []
    for e in match.events:
        team = match.teams.index(e.raw["possession_team"]["name"])
        if not out or out[-1][1] != team:
            out.append([round(e.t, 1), team])
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--match", type=int, default=3869685, help="id StatsBomb Open Data")
    parser.add_argument("--cache", type=Path, default=Path("cache"))
    parser.add_argument("--out", type=Path, default=Path("../web/public/match"))
    parser.add_argument("--quality", type=Path, default=Path("reports"))
    args = parser.parse_args()

    match = load(args.match, args.cache)
    print(f"{match.title} : {len(match.events)} événements, {len(match.frames)} images 360")
    tracks = solve(match, verbose=True)
    quality = {}
    for name in ("isolated", "10s"):
        path = args.quality / f"holdout_{name}.json"
        if path.exists():
            quality[name] = json.loads(path.read_text(encoding="utf-8"))
    export(match, tracks, args.out, quality)
    for f in sorted(args.out.iterdir()):
        print(f"  {f.name} : {f.stat().st_size / 1024:.0f} Ko")


if __name__ == "__main__":
    main()
