"""La trajectoire du ballon, touche par touche.

Contrairement aux joueurs, le ballon change brutalement de vitesse : c'est ce qui fait
qu'une frappe ressemble à une frappe. On ne le lisse donc pas. On décrit chaque tronçon
par sa nature (roulé, en l'air, conduit, arrêté), et le rendu applique la bonne physique.

Un ballon conduit n'a pas de trajectoire propre : il est attaché aux pieds du porteur.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .source import SHOOTOUT, Event, Match
from .tracks import Tracks

GROUND, AIR, CARRY, DEAD = 0, 1, 2, 3
RADIUS = 0.11
MAX_SPEED = 36.0  # m/s, about the fastest strikes ever measured
GRAVITY = 9.81

TOUCHES = {
    "Pass", "Shot", "Carry", "Ball Receipt*", "Ball Recovery", "Interception", "Clearance",
    "Goal Keeper", "Block", "Miscontrol", "Dribble", "Dispossessed",
}  # fmt: skip
RESTARTS = {"Corner", "Free Kick", "Goal Kick", "Throw-in", "Kick Off", "Penalty"}


@dataclass
class Key:
    """Le ballon est ici à cet instant ; `kind` décrit le tronçon qui suit."""

    t: float
    pos: np.ndarray  # x, y, z
    kind: int = GROUND
    apex: float = 0.0
    player: int = -1


def at_feet(tracks: Tracks, player: int, t: float, z: float = RADIUS) -> np.ndarray:
    p, v = tracks.at(player, t), tracks.velocity(player, t)
    speed = float(np.hypot(*v))
    ahead = v / speed * 0.55 * min(1.0, speed / 3) if speed > 1e-6 else np.zeros(2)
    return np.array([*(p + ahead), z])


def restart_of(e: Event) -> str | None:
    detail = e.raw.get("pass") or e.raw.get("shot") or {}
    kind = detail.get("type", {}).get("name")
    return kind if kind in RESTARTS else None


def _headed(e: Event) -> bool:
    detail = e.raw.get("pass") or e.raw.get("shot") or {}
    return detail.get("body_part", {}).get("name") == "Head" or bool(
        e.raw.get("clearance", {}).get("head")
    )


def _pass_apex(e: Event, duration: float) -> tuple[int, float]:
    height = e.raw["pass"].get("height", {}).get("name", "Ground Pass")
    if height == "Ground Pass":
        return GROUND, 0.0
    # a ball in the air for T seconds rises g T² / 8 above its chord, drag brings it down a bit
    apex = 0.85 * GRAVITY * duration**2 / 8
    return AIR, float(np.clip(apex, 0.5, 1.6 if height == "Low Pass" else 14.0))


def build(match: Match, tracks: Tracks) -> tuple[list[Key], list[tuple[float, float]]]:
    """Renvoie les tronçons, et les intervalles où le jeu est arrêté."""
    keys = [Key(0.0, np.array([0.0, 0.0, RADIUS]))]
    dead: list[tuple[float, float]] = []

    def push(key: Key) -> None:
        # an interception cuts the pass short: what was planned after it never happens
        while len(keys) > 1 and keys[-1].t >= key.t - 0.02:
            keys.pop()
        keys.append(key)

    events = [
        e for e in match.events if e.type in TOUCHES and e.pos is not None and e.player is not None
    ]
    for e in events:
        if e.type == "Ball Receipt*" and "ball_receipt" in e.raw:
            continue  # incomplete: the ball never got there
        if e.type == "Goal Keeper":
            kind = e.raw["goalkeeper"]["type"]["name"]
            if kind in ("Shot Faced", "Goal Conceded", "Penalty Conceded", "Shot Saved Off Target"):
                continue
        z = 1.95 if _headed(e) else RADIUS
        if e.period == SHOOTOUT:
            if e.type != "Shot":
                continue
            here = np.array([*e.pos, RADIUS])
        else:
            here = at_feet(tracks, e.player, e.t, z)

        restart = restart_of(e)
        last = keys[-1]
        gap = e.t - last.t
        received = e.type in ("Ball Receipt*", "Ball Recovery", "Interception")
        if received and abs(gap) < 0.4 and np.hypot(*(last.pos[:2] - here[:2])) < 3.0:
            continue  # already delivered by the pass
        if (restart or e.period == SHOOTOUT) and gap > 1.0:
            if restart != "Penalty" or e.period != SHOOTOUT:
                here[:2] = e.pos
            dead.append((last.t, e.t))
            # the ball stays where it stopped, then someone brings it to the spot
            carried = min(gap * 0.5, 12.0)
            last.kind = GROUND
            still = Key(e.t - carried, last.pos * (1, 1, 0) + (0, 0, RADIUS), DEAD)
            if last.pos[2] > 0.3:
                push(Key(min(last.t + 0.7, still.t - 0.1), still.pos.copy(), DEAD))
            push(still)
            push(Key(max(e.t - 1.2, still.t + 0.1), here.copy(), DEAD))
        elif gap > 0.02:
            # live gap: if the ball had been cleared or saved, let it fly
            if last.kind == AIR:
                last.apex = float(np.clip(0.85 * GRAVITY * gap**2 / 8, 0.5, 12.0))
            distance = float(np.hypot(*(here[:2] - last.pos[:2])))
            if distance / gap > MAX_SPEED:
                here[:2] = last.pos[:2] + (here[:2] - last.pos[:2]) * MAX_SPEED * gap / distance

        if e.type == "Pass":
            duration = max(e.duration, 0.2)
            if restart == "Throw-in":
                here[2] = 2.1
            target = e.raw["pass"].get("recipient", {}).get("id")
            complete = "outcome" not in e.raw["pass"]
            end = np.array([*e.end[:2], RADIUS])
            if complete and target in match.by_id:
                end = at_feet(tracks, match.by_id[target], e.t + duration)
            duration = max(duration, float(np.hypot(*(end[:2] - here[:2]))) / MAX_SPEED)
            kind, apex = _pass_apex(e, duration)
            push(Key(e.t, here, kind, apex, e.player))
            push(Key(e.t + duration, end))
        elif e.type == "Shot":
            end = e.end.copy()
            end[2] = max(end[2], RADIUS)
            if e.raw["shot"]["outcome"]["name"] == "Goal":
                end[0] += np.sign(end[0]) * 1.1  # into the net
            duration = max(e.duration, float(np.hypot(*(end[:2] - here[:2]))) / MAX_SPEED, 0.15)
            push(Key(e.t, here, AIR, 0.25, e.player))
            push(Key(e.t + duration, end))
        elif e.type == "Carry":
            if e.duration > 0.1:
                push(Key(e.t, here, CARRY, 0.0, e.player))
                push(Key(e.t + e.duration, at_feet(tracks, e.player, e.t + e.duration)))
        elif e.type == "Clearance":
            push(Key(e.t, here, AIR, 2.0, e.player))
        elif gap > 0.02:
            push(Key(e.t, here, GROUND, 0.0, e.player))

    _limit_speed(keys)

    # between two periods the ball goes back to the centre spot
    for period, stop in match.period_end.items():
        following = match.period_start.get(period + 1)
        if following is not None:
            dead.append((stop, following))
    keys.append(Key(match.duration + 5.0, keys[-1].pos * (1, 1, 0) + (0, 0, RADIUS)))
    return keys, [(a, b) for a, b in dead if b - a > 4.0]


def _limit_speed(keys: list[Key]) -> None:
    """Deux événements presque simultanés mais éloignés : le ballon va de l'un vers l'autre
    aussi vite qu'un vrai ballon, pas plus, et rattrape son retard au tronçon suivant."""
    for a, b in zip(keys, keys[1:], strict=False):
        gap = b.pos[:2] - a.pos[:2]
        distance, reach = float(np.hypot(*gap)), MAX_SPEED * (b.t - a.t)
        if distance > reach:
            b.pos = np.array([*(a.pos[:2] + gap * reach / distance), b.pos[2]])
