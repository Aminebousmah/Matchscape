"""Filtre de Kalman et lissage de Rauch-Tung-Striebel, vectorisés sur tous les joueurs.

C'est ce qui rend le mouvement fluide : au lieu de relier des points, on cherche la
trajectoire la plus probable d'un corps qui a de l'inertie, en tenant compte des
observations passées ET futures. Position et vitesse sont continues par construction,
du coup d'envoi au coup de sifflet final.

Modèle par axe : vitesse à retour vers zéro (Ornstein-Uhlenbeck), poussée par une
accélération aléatoire. Le retour vers zéro évite les courses folles entre deux
observations lointaines.
"""

from __future__ import annotations

import numpy as np


def smooth(
    obs: np.ndarray,
    info: np.ndarray,
    dt: float,
    accel: float = 2.0,
    tau: float = 6.0,
) -> tuple[np.ndarray, np.ndarray]:
    """obs (T, N, 2) : moyenne des observations ; info (T, N) : leur poids 1/sigma².

    Un poids nul signifie « rien vu à cet instant ». Renvoie positions et vitesses.
    """
    steps, n, _ = obs.shape
    decay = np.exp(-dt / tau)
    q = accel**2 * dt
    q11, q12, q22 = q * dt * dt / 3, q * dt / 2, q

    x = np.zeros((steps, n, 2))
    v = np.zeros((steps, n, 2))
    p = np.zeros((steps, n, 3))  # p11, p12, p22
    xp, vp, pp = np.zeros_like(x), np.zeros_like(v), np.zeros_like(p)

    cx, cv = np.zeros((n, 2)), np.zeros((n, 2))
    c11, c12, c22 = np.full(n, 1e4), np.zeros(n), np.full(n, 9.0)
    for k in range(steps):
        if k:
            cx = cx + dt * cv
            cv = decay * cv
            c11 = c11 + 2 * dt * c12 + dt * dt * c22 + q11
            c12 = decay * (c12 + dt * c22) + q12
            c22 = decay * decay * c22 + q22
        xp[k], vp[k] = cx, cv
        pp[k, :, 0], pp[k, :, 1], pp[k, :, 2] = c11, c12, c22
        w = info[k]
        if w.any():
            # gain in information form: no division by zero when w = 0
            s = w / (1.0 + w * c11)
            innovation = obs[k] - cx
            g1, g2 = c11 * s, c12 * s
            cx = cx + g1[:, None] * innovation
            cv = cv + g2[:, None] * innovation
            c22 = c22 - g2 * c12
            c12 = c12 - g1 * c12
            c11 = c11 - g1 * c11
        x[k], v[k] = cx, cv
        p[k, :, 0], p[k, :, 1], p[k, :, 2] = c11, c12, c22

    for k in range(steps - 2, -1, -1):
        a11, a12, a22 = p[k].T
        b11, b12, b22 = pp[k + 1].T
        det = b11 * b22 - b12 * b12
        # C = P_k F' P_{k+1|k}^-1
        m11, m12 = a11 + dt * a12, decay * a12
        m21, m22 = a12 + dt * a22, decay * a22
        g11 = (m11 * b22 - m12 * b12) / det
        g12 = (m12 * b11 - m11 * b12) / det
        g21 = (m21 * b22 - m22 * b12) / det
        g22 = (m22 * b11 - m21 * b12) / det
        dx, dv = x[k + 1] - xp[k + 1], v[k + 1] - vp[k + 1]
        x[k] += g11[:, None] * dx + g12[:, None] * dv
        v[k] += g21[:, None] * dx + g22[:, None] * dv
    return x, v
