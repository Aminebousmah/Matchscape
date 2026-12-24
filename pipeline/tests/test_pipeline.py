"""Tests sans réseau : des données fabriquées, dont on connaît la bonne réponse."""

import gzip
import json

import numpy as np
import pytest

from matchscape.ball import MAX_SPEED, Key, _limit_speed
from matchscape.export import UNIT, pack
from matchscape.smoother import smooth
from matchscape.source import EPILOGUE, Match, Player, frame_viewpoint, parse, to_metres
from matchscape.tracks import DT, Tracks, _match_team


def person(x, y, teammate=True, actor=False, keeper=False):
    return {"location": [x, y], "teammate": teammate, "actor": actor, "keeper": keeper}


def test_metres_are_centred_and_flip_with_the_side():
    assert to_metres([60, 40], 1) == pytest.approx([0, 0])
    assert to_metres([120, 0], 1) == pytest.approx([52.5, 34])
    assert to_metres([120, 0], -1) == pytest.approx([-52.5, -34])


def test_normal_frame_is_left_alone():
    frame = [person(100, 30, actor=True), person(5, 40, keeper=True)]
    assert frame_viewpoint(frame, [100, 30], "Pass") == (False, False)


def test_frame_recorded_by_the_opponent_is_detected():
    # the actor shows up at the point opposite to the event, his keeper in the wrong goal
    frame = [person(20, 50, actor=True), person(5, 40, keeper=True, teammate=False)]
    mirrored, swapped = frame_viewpoint(frame, [100, 30], "Pass")
    assert mirrored
    assert not swapped
    frame = [person(20, 50, actor=True), person(5, 40, keeper=True, teammate=True)]
    assert frame_viewpoint(frame, [20, 50], "Foul Won") == (False, False)
    frame = [person(20, 50, actor=True), person(115, 40, keeper=True, teammate=True)]
    assert frame_viewpoint(frame, [20, 50], "Foul Won") == (False, True)


def runner(noise: float, every: int):
    """Un joueur qui court en courbe, vu de temps en temps seulement."""
    t = np.arange(0, 60, DT)
    truth = np.stack([20 * np.sin(t / 8), 12 * np.cos(t / 11)], axis=1)[:, None, :]
    rng = np.random.default_rng(3)
    obs = truth + rng.normal(0, noise, truth.shape)
    info = np.zeros((len(t), 1))
    info[::every] = 1 / max(noise, 0.1) ** 2
    return truth, obs, info


def test_smoother_beats_its_own_observations():
    truth, obs, info = runner(noise=1.0, every=5)
    pos, _ = smooth(obs, info, DT)
    seen = info[:, 0] > 0
    raw = np.linalg.norm(obs - truth, axis=2)[seen].mean()
    assert np.linalg.norm(pos - truth, axis=2).mean() < 0.75 * raw


def test_smoother_moves_like_a_body_with_inertia():
    _, obs, info = runner(noise=1.0, every=20)
    pos, vel = smooth(obs, info, DT)
    # speed is the slope of the position, and never jumps
    slope = np.diff(pos, axis=0) / DT
    assert np.abs(slope - (vel[1:] + vel[:-1]) / 2).max() < 0.15
    assert np.linalg.norm(np.diff(vel, axis=0), axis=2).max() < 1.0


def test_each_silhouette_goes_to_a_different_player():
    points = np.array([[0.0, 0.0], [1.0, 0.0]])
    mean = np.array([[0.4, 0.0], [0.9, 0.0], [30.0, 0.0]])
    pairs = _match_team(points, mean, np.ones(3))
    assert sorted(tuple(int(i) for i in p) for p in pairs) == [(0, 0), (1, 1)]


def test_ball_is_never_faster_than_a_real_one():
    keys = [
        Key(0.0, np.zeros(3)),
        Key(0.1, np.array([30.0, 0, 0])),
        Key(2.0, np.array([30.0, 0, 0])),
    ]
    _limit_speed(keys)
    speed = [
        np.hypot(*(b.pos - a.pos)[:2]) / (b.t - a.t) for a, b in zip(keys, keys[1:], strict=False)
    ]
    assert max(speed) <= MAX_SPEED + 1e-9
    assert keys[2].pos[0] == 30.0  # caught up


def test_what_is_packed_can_be_read_back():
    t = np.arange(0, 40 + DT / 2, DT)
    pos = np.stack([30 * np.sin(t / 5), 20 * np.cos(t / 7)], axis=1)[:, None, :]
    player = Player(0, 10, "A", 9, 0, 23, 0.0, 40.0, True)
    match = Match(1, ["A", "B"], "A - B", [player], [], [], {1: 0.0}, {1: 40.0})
    blob, (layout, index) = pack(match, Tracks(t, pos, np.zeros_like(pos)), [Key(0.0, np.zeros(3))])
    q = np.frombuffer(blob, "<i2", layout["motion_bytes"] // 2)
    n = index["count"]
    for axis in (0, 1):
        got = np.cumsum(np.cumsum(q[axis * n : (axis + 1) * n].astype(int))) * UNIT
        assert np.abs(got - pos[::2, 0, axis][:n]).max() <= UNIT / 2 + 1e-9


def test_periods_are_joined_into_a_single_clock():
    def event(i, period, ts, kind="Pass", team=0, **more):
        base = {"id": f"e{i}", "index": i, "period": period, "timestamp": ts, "minute": 0}
        names = {"type": {"name": kind}, "team": {"id": team, "name": f"T{team}"}}
        return {**base, **names, **more}

    def eleven(i, team, pid):
        lineup = [{"player": {"id": pid}, "position": {"id": 1}}]
        return event(i, 1, "00:00:00.000", "Starting XI", team, tactics={"lineup": lineup})

    names = [{"player_id": p, "player_name": f"P{p}", "jersey_number": p} for p in (1, 2)]
    shot = {"player": {"id": 1}, "location": [110, 40]}
    raw = {
        "events": [
            eleven(1, 0, 1), eleven(2, 1, 2),
            event(3, 1, "00:45:10.000", **shot), event(4, 2, "00:00:05.000", **shot),
        ],
        "lineups": [{"team_id": 0, "lineup": names[:1]}, {"team_id": 1, "lineup": names[1:]}],
        "three-sixty": [],
    }  # fmt: skip
    match = parse(1, raw)
    first, second = match.events[2:]
    assert second.t > first.t
    assert first.pos == pytest.approx(-second.pos)  # teams change ends
    assert match.duration == pytest.approx(match.period_start[2] + 5 + EPILOGUE)


def test_published_match_is_consistent():
    """Les fichiers servis au navigateur correspondent bien l'un à l'autre."""
    from pathlib import Path

    folder = Path(__file__).parents[2] / "web" / "public" / "match"
    doc = json.loads((folder / "match.json").read_text(encoding="utf-8"))
    blob = gzip.decompress((folder / "motion.bin.gz").read_bytes())
    assert len(blob) == doc["layout"]["motion_bytes"] + doc["layout"]["ball_keys"] * 7 * 4
    last = doc["players"][-1]
    assert (last["offset"] + 2 * last["count"]) * 2 <= doc["layout"]["motion_bytes"]
