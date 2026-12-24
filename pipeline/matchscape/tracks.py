"""Où est chaque joueur à chaque instant ?

Trois sources, de la plus sûre à la plus floue :

1. les événements du joueur lui-même (il est là, à cet instant) ;
2. les images 360, qui donnent en moyenne 17 positions réelles mais anonymes ;
3. un modèle de placement, appris sur le match lui-même : où se tient ce joueur
   selon la position du ballon et l'équipe qui le possède.

L'identité des silhouettes 360 est inconnue. On alterne donc deux étapes, comme un
algorithme EM : suivre les joueurs dans le temps en attribuant chaque silhouette au plus
plausible (filtre de Kalman et algorithme hongrois), puis réapprendre le modèle de
placement avec ces attributions. Deux tours suffisent.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.optimize import linear_sum_assignment

from .smoother import smooth
from .source import BREAK, LENGTH, SHOOTOUT, WIDTH, Match

DT = 0.2
# Tuned on hidden 360 frames (evaluate.py). 1.5 m looks loose, but two real frames less than
# a second apart already differ by 2.5 m in median: that is the noise of the source.
EVENT_SIGMA = 0.8
FRAME_SIGMA = 1.5
PRIOR_SIGMA = 22.0  # one weak hint per second: it only speaks when nobody has seen the player
GATE = 16.0  # squared Mahalanobis distance
ROBUST_ROUNDS = 3
MAX_SPEED = 9.0  # m/s: 32 km/h, a very fast sprint
REPAIR_ROUNDS = 12

# Average spot of each StatsBomb position, attacking towards x = 120.
TEMPLATE = {
    1: (6, 40), 2: (38, 70), 3: (30, 53), 4: (28, 40), 5: (30, 27), 6: (38, 10),
    7: (48, 73), 8: (48, 7), 9: (48, 50), 10: (46, 40), 11: (48, 30), 12: (62, 68),
    13: (58, 53), 14: (57, 40), 15: (58, 27), 16: (62, 12), 17: (80, 68), 18: (74, 54),
    19: (75, 40), 20: (74, 26), 21: (80, 12), 22: (88, 48), 23: (90, 40), 24: (88, 32),
    25: (82, 40),
}  # fmt: skip

# Not where the player stands: a pressure or an own goal "against" is fine, these are not.
NO_POSITION = {"Starting XI", "Half Start", "Half End", "Tactical Shift", "Substitution"}


@dataclass
class Tracks:
    t: np.ndarray  # (T,)
    pos: np.ndarray  # (T, N, 2)
    vel: np.ndarray  # (T, N, 2)

    def at(self, player: int, t: float) -> np.ndarray:
        return self._interp(self.pos, player, t)

    def velocity(self, player: int, t: float) -> np.ndarray:
        return self._interp(self.vel, player, t)

    def _interp(self, a: np.ndarray, player: int, t: float) -> np.ndarray:
        k = min(max(t / DT, 0.0), len(self.t) - 1.001)
        i = int(k)
        return a[i, player] * (1 - (k - i)) + a[i + 1, player] * (k - i)


class Context:
    """Ce que tout le monde regarde : ballon, possession, période, sur la grille de temps."""

    def __init__(self, match: Match):
        self.t = np.arange(0.0, match.duration + DT, DT)
        n = len(self.t)
        self.period = np.zeros(n, dtype=int)
        self.live = np.zeros(n, dtype=bool)
        for p, start in match.period_start.items():
            # the break belongs to the period that follows
            self.period[self.t >= start - (BREAK if p > 1 else 0)] = p
            self.live |= (self.t >= start) & (self.t <= match.period_end[p])

        times, spots, teams = [], [], []
        for e in match.events:
            if e.pos is None or e.type in NO_POSITION or e.type == "Pressure":
                continue
            times.append(e.t)
            spots.append(e.pos)
            teams.append(e.team)
            if e.end is not None:
                times.append(e.t + max(e.duration, 0.05))
                spots.append(e.end[:2])
                teams.append(e.team)
        order = np.argsort(times, kind="stable")
        times, spots = np.array(times)[order], np.array(spots)[order]
        ball = np.stack([np.interp(self.t, times, spots[:, i]) for i in (0, 1)], axis=1)
        # players react to where the ball has been for a second or so, not to each touch
        width = int(1.6 / DT)
        kernel = np.hanning(2 * width + 1)
        kernel /= kernel.sum()
        padded = np.pad(ball, ((width, width), (0, 0)), mode="edge")
        self.ball = np.stack([np.convolve(padded[:, i], kernel, "valid") for i in (0, 1)], axis=1)

        poss_t = np.array([e.t for e in match.events])
        poss = np.array(
            [
                0.0 if e.raw["possession_team"]["name"] == match.teams[0] else 1.0
                for e in match.events
            ]
        )
        poss_t = np.maximum.accumulate(poss_t)
        k = np.clip(np.searchsorted(poss_t, self.t, side="right") - 1, 0, len(poss) - 1)
        self.possession = poss[k]
        width = int(2.4 / DT)
        kernel = np.hanning(2 * width + 1)
        kernel /= kernel.sum()
        self.possession = np.convolve(np.pad(self.possession, width, mode="edge"), kernel, "valid")


def _features(match: Match, ctx: Context, team: int) -> tuple[np.ndarray, np.ndarray]:
    """Ballon vu par l'équipe (elle attaque toujours vers +x) et possession."""
    side = np.array([match.side(team, max(int(p), 1)) for p in ctx.period], dtype=float)
    ball = ctx.ball * side[:, None]
    own = ctx.possession if team == 1 else 1 - ctx.possession
    bx, by = ball[:, 0] / 50, ball[:, 1] / 30
    x = np.stack([np.ones_like(bx), bx, by, own - 0.5, (own - 0.5) * bx, bx * bx, by * by], axis=1)
    return x, side


def _template_weights(position: int) -> np.ndarray:
    """Placement de départ, avant d'avoir appris quoi que ce soit : (7 features, 2 axes)."""
    tx, ty = TEMPLATE[position]
    base = np.array([(tx / 120 - 0.5) * LENGTH, (0.5 - ty / 80) * WIDTH])
    w = np.zeros((7, 2))
    w[0] = base * (0.72, 0.85)
    if position == 1:
        w[1, 0], w[2, 1] = 4.0, 3.0
    else:
        w[1, 0], w[2, 1], w[3, 0] = 25.0, 11.0, 5.0
    return w


def learn_placement(
    match: Match,
    ctx: Context,
    seen: list[list[tuple[float, np.ndarray]]] | None,
    ridge: float = 25.0,
) -> np.ndarray:
    """Placement attendu (T, N, 2) : une régression ridge par joueur, tirée vers le gabarit."""
    out = np.zeros((len(ctx.t), len(match.players), 2))
    for team in (0, 1):
        x, side = _features(match, ctx, team)
        for p in (p for p in match.players if p.team == team):
            w0 = _template_weights(p.position)
            w = w0
            if seen and len(seen[p.idx]) > 30:
                k = np.array([min(int(round(t / DT)), len(ctx.t) - 1) for t, _ in seen[p.idx]])
                y = np.array([xy for _, xy in seen[p.idx]]) * side[k][:, None]
                xk = x[k]
                w = w0 + np.linalg.solve(xk.T @ xk + ridge * np.eye(7), xk.T @ (y - xk @ w0))
            out[:, p.idx] = (x @ w) * side[:, None]
    out[..., 0] = np.clip(out[..., 0], -LENGTH / 2 - 1, LENGTH / 2 + 1)
    out[..., 1] = np.clip(out[..., 1], -WIDTH / 2, WIDTH / 2)
    return out


def _own_events(match: Match) -> list[tuple[float, int, np.ndarray]]:
    """Positions certaines : le joueur a touché le ballon ici, à cet instant."""
    out = []
    for e in match.events:
        if e.player is None or e.pos is None or e.type in NO_POSITION or e.period == SHOOTOUT:
            continue
        out.append((e.t, e.player, e.pos))
        if e.type == "Carry" and e.end is not None:
            out.append((e.t + e.duration, e.player, e.end[:2]))
        if e.type == "Pass" and "outcome" not in e.raw["pass"] and "recipient" in e.raw["pass"]:
            target = match.by_id.get(e.raw["pass"]["recipient"]["id"])
            if target is not None:
                out.append((e.t + e.duration, target, e.end[:2]))
        for p in e.raw.get("shot", {}).get("freeze_frame", []):
            idx = match.by_id.get(p["player"]["id"])
            if idx is not None:
                side = match.side(e.team, e.period)
                xy = np.array(p["location"])
                spot = np.array([(xy[0] / 120 - 0.5) * LENGTH, (0.5 - xy[1] / 80) * WIDTH]) * side
                out.append((e.t, idx, spot))
    return out


def _shootout(match: Match) -> list[tuple[float, int, np.ndarray, float]]:
    """La séance de tirs au but : les 360 n'y servent à rien, le règlement suffit.

    Tout le monde attend dans le rond central, sauf le tireur et les deux gardiens.
    """
    if SHOOTOUT not in match.period_start:
        return []
    out = []
    start, stop = match.period_start[SHOOTOUT], match.period_end[SHOOTOUT]
    kicks = [e for e in match.events if e.period == SHOOTOUT and e.type == "Shot"]
    goal = np.sign(kicks[0].end[0])
    busy: dict[int, list[tuple[float, float]]] = {}
    for e in kicks:
        spot = e.pos if abs(e.pos[0] - goal * 41.5) < 3 else np.array([goal * 41.5, 0.0])
        out += [
            (e.t - 5.0, e.player, spot + [-goal * 4.0, 1.4], 0.3),
            (e.t - 1.6, e.player, spot + [-goal * 3.6, 1.2], 0.3),
            (e.t, e.player, spot + [-goal * 0.4, 0.1], 0.2),
            (e.t + 2.5, e.player, spot + [goal * 1.0, 1.0], 0.8),
        ]
        busy.setdefault(e.player, []).append((e.t - 22.0, e.t + 24.0))
    active = [p for p in match.players if p.off > start]
    last = kicks[-1]
    wins = [
        sum(e.team == k and e.raw["shot"]["outcome"]["name"] == "Goal" for e in kicks)
        for k in (0, 1)
    ]
    winner = int(wins[1] > wins[0])
    hero = last.pos + np.array([-goal * 6.0, 9.0])
    out.append((stop - 7.0, last.player, hero, 1.0))
    for i, p in enumerate(q for q in active if q.team == winner and q.idx != last.player):
        # everybody runs to the last scorer and forms a loose circle around him
        a = i * 2.4
        around = hero + (2.2 + 0.35 * i) * np.array([np.cos(a), np.sin(a)])
        out.append((stop - 6.0, p.idx, around, 1.0))
        out.append((stop, p.idx, around, 1.0))
    for team in (0, 1):
        field_players = [p for p in active if p.team == team and p.position != 1]
        for i, p in enumerate(field_players):
            # one line per team, arms around shoulders, each on its side of the circle
            home = np.array([goal * 1.5, (3.0 + 1.1 * i) * (1 if team == 0 else -1) * 0.8])
            for t in np.arange(start, last.t + 1.0, 2.0):
                if not any(a < t < b for a, b in busy.get(p.idx, [])):
                    out.append((t, p.idx, home, 0.5))
        for p in (p for p in active if p.team == team and p.position == 1):
            for e in kicks:
                on_line = np.array([goal * 52.3, 0.0])
                aside = np.array([goal * 47.0, 19.0])
                where = aside if e.team == team else on_line
                for shift in (-6.0, -3.0, 0.0, 2.0):
                    out.append((e.t + shift, p.idx, where, 0.4))
    return out


def _moments(match: Match) -> list[tuple[float, int, np.ndarray, float]]:
    """Entrées, sorties et changements de côté : personne ne se téléporte."""
    out = _shootout(match)
    for p in match.players:
        bench = np.array([np.sign(0.5 - p.team) * 8.0, -WIDTH / 2 - 2.5])
        if not p.starter:
            out.append((p.on, p.idx, bench, 0.4))
        if p.off < match.duration - 1:
            out.append((p.off + 14.0, p.idx, bench, 0.4))
    for period, start in match.period_start.items():
        if period == SHOOTOUT:
            continue
        for p in match.players:
            if not (p.on <= start < p.off):
                continue
            x, y = TEMPLATE[p.position]
            spot = np.array([(x / 120 - 0.5) * LENGTH, (0.5 - y / 80) * WIDTH])
            spot[0] = -49.0 if p.position == 1 else min(spot[0] * 0.55 - 14.0, -1.0)
            for shift, sigma in ((-4.0, 2.5), (-1.0, 1.5)):
                if start + shift >= 0 or period == 1:
                    t = max(start + shift, 0.0)
                    out.append((t, p.idx, spot * match.side(p.team, period), sigma))
    return out


def _match_team(points: np.ndarray, mean: np.ndarray, var: np.ndarray) -> list[tuple[int, int]]:
    """Appariement hongrois sur la vraisemblance : un joueur perdu de vue depuis longtemps
    est attendu dans une zone large, un joueur vu il y a une demi-seconde, non."""
    d2 = ((points[:, None] - mean[None]) ** 2).sum(axis=2)
    spread = var[None] + FRAME_SIGMA**2
    cost = d2 / spread + 2 * np.log(spread)
    # a cap keeps one impossible silhouette from dragging the whole assignment
    rows, cols = linear_sum_assignment(np.minimum(cost, 60.0))
    return [(r, c) for r, c in zip(rows, cols, strict=True) if d2[r, c] < GATE * spread[0, c]]


def associate(match: Match, ctx: Context, placement, prior_w, known, frames, accel, tau=6.0):
    """Suivi multi-cibles : un filtre de Kalman avance dans le temps, et chaque image 360
    est attribuée à partir de ce que le filtre sait à cet instant."""
    n = len(match.players)
    steps = len(ctx.t)
    at: dict[int, list] = {}
    for f in frames:
        at.setdefault(min(int(round(f.t / DT)), steps - 1), []).append(f)
    decay, q = np.exp(-DT / tau), accel**2 * DT
    q11, q12, q22 = q * DT * DT / 3, q * DT / 2, q
    x, v = placement[0].copy(), np.zeros((n, 2))
    c11, c12, c22 = np.full(n, 100.0), np.zeros(n), np.full(n, 9.0)
    total, info = known
    found: list[tuple[float, int, np.ndarray]] = []
    position = np.array([p.position for p in match.players])
    team_of = np.array([p.team for p in match.players])
    on = np.array([p.on for p in match.players])
    off = np.array([p.off for p in match.players])

    def update(w: np.ndarray, z: np.ndarray) -> None:
        nonlocal x, v, c11, c12, c22
        s = w / (1.0 + w * c11)
        r = z - x
        g1, g2 = c11 * s, c12 * s
        x, v = x + g1[:, None] * r, v + g2[:, None] * r
        c11, c12, c22 = c11 - g1 * c11, c12 - g1 * c12, c22 - g2 * c12

    for k in range(steps):
        if k:
            x, v = x + DT * v, decay * v
            c11, c12, c22 = (
                c11 + 2 * DT * c12 + DT * DT * c22 + q11,
                decay * (c12 + DT * c22) + q12,
                decay * decay * c22 + q22,
            )
        w = info[k] + prior_w[k]
        if w.any():
            z = (total[k] + placement[k] * prior_w[k][:, None]) / np.maximum(w, 1e-12)[:, None]
            update(w, z)
        for f in at.get(k, ()):
            w, z = np.zeros(n), np.zeros((n, 2))
            pairs = []
            if f.actor is not None and f.actor_point is not None:
                pairs.append((f.actor, f.actor_point))
            present = (on <= f.t) & (f.t < off)
            if f.actor is not None:
                present[f.actor] = False
            for team in (0, 1):
                points = f.points[team]
                keep = np.ones(len(points), dtype=bool)
                mine = present & (team_of == team)
                goalie = np.flatnonzero(mine & (position == 1))
                if f.keeper[team] is not None and len(goalie):
                    pairs.append((int(goalie[0]), points[f.keeper[team]]))
                    keep[f.keeper[team]] = False
                ids = np.flatnonzero(mine & (position != 1))
                points = points[keep]
                if len(points) and len(ids):
                    for r, c in _match_team(points, x[ids], c11[ids]):
                        pairs.append((int(ids[c]), points[r]))
            for idx, xy in pairs:
                w[idx], z[idx] = 1 / FRAME_SIGMA**2, xy
                found.append((f.t, idx, xy))
            update(w, z)
    return found


def solve(match: Match, frames=None, accel: float = 2.0, turns: int = 2, verbose=False) -> Tracks:
    frames = match.frames if frames is None else frames
    ctx = Context(match)
    steps, n = len(ctx.t), len(match.players)
    certain = [(t, i, xy, EVENT_SIGMA) for t, i, xy in _own_events(match)] + _moments(match)

    active = np.zeros((steps, n), dtype=bool)
    for p in match.players:
        active[:, p.idx] = (ctx.t >= p.on) & (ctx.t <= p.off)
    use_prior = active & ctx.live[:, None] & (ctx.period != SHOOTOUT)[:, None]
    use_prior[np.arange(steps) % int(round(1.0 / DT)) != 0] = False
    prior_w = use_prior / PRIOR_SIGMA**2

    def grid(observations, tracks: Tracks | None, robust: bool):
        total, info = np.zeros((steps, n, 2)), np.zeros((steps, n))
        for t, idx, xy, sigma in observations:
            k = min(max(int(round(t / DT)), 0), steps - 1)
            w = 1 / sigma**2
            if tracks is not None:
                # the grid is 0.2 s: move the observation to the grid instant
                v = tracks.vel[k, idx]
                v = v * min(1.0, 9.0 / (np.hypot(*v) + 1e-9))
                xy = xy + v * (k * DT - t)
                if robust:
                    # Cauchy weight: an observation far from the consensus loses its vote
                    gap = np.hypot(*(xy - tracks.pos[k, idx])) / (1.6 * sigma)
                    w /= (1 + gap * gap) ** 1.5
            total[k, idx] += xy * w
            info[k, idx] += w
        return total, info

    def fuse(total, info, placement) -> Tracks:
        w = info + prior_w
        z = (total + placement * prior_w[..., None]) / np.maximum(w, 1e-12)[..., None]
        return Tracks(ctx.t, *smooth(z, w, DT, accel=accel))

    seen: list[list[tuple[float, np.ndarray]]] | None = None
    tracks: Tracks | None = None
    for turn in range(turns):
        placement = learn_placement(match, ctx, seen)
        known = grid(certain, tracks, robust=tracks is not None)
        found = associate(match, ctx, placement, prior_w, known, frames, accel)
        seen = [[] for _ in range(n)]
        for t, idx, xy in found:
            seen[idx].append((t, xy))
        everything = certain + [(t, i, xy, FRAME_SIGMA) for t, i, xy in found]
        tracks = fuse(*grid(everything, None, robust=False), placement)
        for _ in range(ROBUST_ROUNDS if turn == turns - 1 else 1):
            tracks = fuse(*grid(everything, tracks, robust=True), placement)
        if verbose:
            visible = sum(len(f.points[0]) + len(f.points[1]) + 1 for f in frames)
            print(f"  tour {turn + 1} : {len(found)} positions attribuées sur {visible}")

    # An impossible sprint means two observations that contradict each other: around it,
    # and only there, trust them less until a human could run the path.
    total, info = grid(everything, tracks, robust=True)
    trust = np.ones((steps, n))
    reach = int(1.6 / DT)
    for _ in range(REPAIR_ROUNDS):
        fast = np.hypot(tracks.vel[..., 0], tracks.vel[..., 1]) > MAX_SPEED
        if not fast.any():
            break
        for k, idx in zip(*np.nonzero(fast), strict=True):
            trust[max(k - reach, 0) : k + reach + 1, idx] = np.minimum(
                trust[max(k - reach, 0) : k + reach + 1, idx], trust[k, idx] * 0.35
            )
        tracks = fuse(total * trust[..., None], info * trust, placement)
    return tracks
