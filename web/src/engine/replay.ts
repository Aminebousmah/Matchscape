import type { MatchDoc } from './types';

/** Position et vitesse sur le terrain : x vers la droite, y vers le fond, en mètres. */
export interface Motion {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface BallState {
  x: number;
  y: number;
  z: number;
  /** joueur qui conduit ou vient de jouer le ballon, -1 sinon */
  player: number;
}

export const enum Kind {
  Ground = 0,
  Air = 1,
  Carry = 2,
  Dead = 3,
}

const KEY = 7; // t, x, y, z, kind, apex, player

/**
 * Le match entier, comme une fonction du temps.
 *
 * Rien n'est découpé en séquences : on demande « où est tout le monde à t ? », pour
 * n'importe quel t. Il n'y a donc aucun raccord où le mouvement pourrait sauter.
 */
export class Replay {
  readonly doc: MatchDoc;
  private readonly xs: Float32Array[] = [];
  private readonly ys: Float32Array[] = [];
  private readonly keys: Float32Array;
  private cursor = 0;
  private readonly a: Motion = { x: 0, y: 0, vx: 0, vy: 0 };

  constructor(doc: MatchDoc, buffer: ArrayBuffer) {
    this.doc = doc;
    const motion = new Int16Array(buffer, 0, doc.layout.motion_bytes / 2);
    for (const p of doc.players) {
      this.xs.push(integrate(motion, p.offset, p.count, doc.unit));
      this.ys.push(integrate(motion, p.offset + p.count, p.count, doc.unit));
    }
    this.keys = new Float32Array(buffer, doc.layout.motion_bytes, doc.layout.ball_keys * KEY);
  }

  /** Le joueur est-il sur la pelouse, sortie comprise ? */
  present(i: number, t: number): boolean {
    const p = this.doc.players[i];
    return t >= p.on && t <= p.off + (p.off < this.doc.duration - 1 ? 12 : 1e6);
  }

  /** Interpolation cubique : position ET vitesse continues entre deux échantillons. */
  player(i: number, t: number, out: Motion): Motion {
    const { step } = this.doc;
    const xs = this.xs[i];
    const ys = this.ys[i];
    const last = xs.length - 1;
    const k = Math.min(Math.max(t / step - this.doc.players[i].first, 0), last - 1e-4);
    const j = Math.floor(k);
    const u = k - j;
    const b = j + 1;
    // past either end, carry on in a straight line: repeating the last point would halve
    // the speed for one sample, which shows as a jerk when a substitute comes on
    const xa = j > 0 ? xs[j - 1] : 2 * xs[0] - xs[1];
    const ya = j > 0 ? ys[j - 1] : 2 * ys[0] - ys[1];
    const xc = b < last ? xs[b + 1] : 2 * xs[b] - xs[j];
    const yc = b < last ? ys[b + 1] : 2 * ys[b] - ys[j];
    out.x = cubic(xa, xs[j], xs[b], xc, u);
    out.y = cubic(ya, ys[j], ys[b], yc, u);
    out.vx = slope(xa, xs[j], xs[b], xc, u) / step;
    out.vy = slope(ya, ys[j], ys[b], yc, u) / step;
    return out;
  }

  ball(t: number, out: BallState): BallState {
    const K = this.keys;
    const n = K.length / KEY;
    let i = this.cursor;
    if (K[i * KEY] > t || (i + 8 < n && K[(i + 8) * KEY] < t)) i = this.search(t);
    while (i < n - 2 && K[(i + 1) * KEY] <= t) i++;
    this.cursor = i;

    const a = i * KEY;
    const b = a + KEY;
    const span = K[b] - K[a];
    const u = span > 0 ? Math.min(Math.max((t - K[a]) / span, 0), 1) : 0;
    const kind = K[a + 4] as Kind;
    out.player = K[a + 6];

    // a rolling ball slows down on grass, a flying one a little too
    const drag = kind === Kind.Ground ? 0.3 : kind === Kind.Air ? 0.12 : 0;
    const w = kind === Kind.Dead ? u * u * (3 - 2 * u) : u * (1 + drag * (1 - u));
    out.x = K[a + 1] + (K[b + 1] - K[a + 1]) * w;
    out.y = K[a + 2] + (K[b + 2] - K[a + 2]) * w;
    out.z = K[a + 3] + (K[b + 3] - K[a + 3]) * u;
    if (kind === Kind.Air) out.z += 4 * K[a + 5] * u * (1 - u);

    if (kind === Kind.Carry) {
      // at the feet of the carrier, plus what is needed to meet both ends exactly
      const p = out.player;
      const s = this.feet(p, K[a]);
      const rx0 = K[a + 1] - s.x;
      const ry0 = K[a + 2] - s.y;
      const e = this.feet(p, K[b]);
      const rx1 = K[b + 1] - e.x;
      const ry1 = K[b + 2] - e.y;
      const now = this.feet(p, t);
      // each touch pushes the ball a bit further ahead
      const speed = Math.hypot(now.vx, now.vy);
      const touch = Math.sin(t * 8.5) ** 2 * 0.055 * Math.min(speed, 6) * Math.sin(Math.PI * u);
      const nx = speed > 0.01 ? now.vx / speed : 0;
      const ny = speed > 0.01 ? now.vy / speed : 0;
      out.x = now.x + rx0 * (1 - u) + rx1 * u + nx * touch;
      out.y = now.y + ry0 * (1 - u) + ry1 * u + ny * touch;
    }
    return out;
  }

  /** Même formule que `at_feet` dans pipeline/matchscape/ball.py. */
  private feet(i: number, t: number): Motion {
    const m = this.player(i, t, this.a);
    const speed = Math.hypot(m.vx, m.vy);
    if (speed > 1e-6) {
      const ahead = (0.55 * Math.min(1, speed / 3)) / speed;
      m.x += m.vx * ahead;
      m.y += m.vy * ahead;
    }
    return m;
  }

  private search(t: number): number {
    let lo = 0;
    let hi = this.keys.length / KEY - 2;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.keys[mid * KEY] <= t) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }
}

/** Double intégration : le fichier ne contient que des variations de variations. */
function integrate(src: Int16Array, offset: number, count: number, unit: number): Float32Array {
  const out = new Float32Array(count);
  let d = 0;
  let q = 0;
  for (let k = 0; k < count; k++) {
    d += src[offset + k];
    q += d;
    out[k] = q * unit;
  }
  return out;
}

function cubic(a: number, b: number, c: number, d: number, u: number): number {
  return b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)));
}

function slope(a: number, b: number, c: number, d: number, u: number): number {
  return 0.5 * (c - a + u * (2 * (2 * a - 5 * b + 4 * c - d) + u * 3 * (3 * (b - c) + d - a)));
}

export async function gunzip(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`${url} : ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  // some servers already decompress .gz files on the way
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes.buffer;
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}
