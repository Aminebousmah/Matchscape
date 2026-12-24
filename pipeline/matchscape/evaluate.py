"""À quel point le résultat ressemble-t-il au vrai match ?

On cache des images 360 au moteur, puis on compare ses positions à celles, réelles, des
images cachées. Les silhouettes sont anonymes : l'erreur est mesurée après le meilleur
appariement équipe par équipe, ce qui la rend un peu optimiste. Le biais est le même pour
toutes les méthodes comparées.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

from .source import Match, load
from .tracks import DT, Context, learn_placement, solve


def split(match: Match, block: float, share: float, seed: int = 7):
    """Cache des blocs de `block` secondes, pas des images isolées : sinon la voisine,
    une seconde plus tard, donne presque la réponse."""
    rng = np.random.default_rng(seed)
    blocks = np.array([int(f.t // block) for f in match.frames])
    hidden = rng.random(blocks.max() + 1) < share
    kept = [f for f, b in zip(match.frames, blocks, strict=True) if not hidden[b]]
    held = [f for f, b in zip(match.frames, blocks, strict=True) if hidden[b]]
    return kept, held


def errors(match: Match, frames, positions: np.ndarray) -> np.ndarray:
    out = []
    for f in frames:
        k = min(int(round(f.t / DT)), len(positions) - 1)
        for team in (0, 1):
            ids = [
                p.idx
                for p in match.players
                if p.team == team and p.on <= f.t < p.off and p.idx != f.actor
            ]
            points = f.points[team]
            if not len(points):
                continue
            d = np.linalg.norm(points[:, None] - positions[k, ids][None], axis=2)
            out.extend(d[linear_sum_assignment(d)])
    return np.array(out)


def evaluate(match: Match, block: float, share: float = 0.15) -> dict:
    kept, held = split(match, block, share)
    placement = learn_placement(match, Context(match), None)
    tracks = solve(match, frames=kept)
    result = {"block_s": block, "hidden_frames": len(held)}
    for name, positions in (("gabarit", placement), ("matchscape", tracks.pos)):
        e = errors(match, held, positions)
        result[name] = {
            "median_m": round(float(np.median(e)), 2),
            "p90_m": round(float(np.percentile(e, 90)), 2),
        }
    result["positions"] = len(e)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--match", type=int, default=3869685)
    parser.add_argument("--cache", type=Path, default=Path("cache"))
    parser.add_argument("--block", type=float, default=10.0)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    result = evaluate(load(args.match, args.cache), args.block)
    print(json.dumps(result, ensure_ascii=False))
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    main()
