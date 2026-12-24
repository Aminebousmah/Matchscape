import type { Motion } from './replay';
import type { RawAction } from './types';

export interface Clip {
  first: number;
  count: number;
  duration: number;
  loop: boolean;
  contact: number;
  speed: number;
  phase: number;
}

export interface Poses {
  fps: number;
  bones: number;
  clips: Record<string, Clip>;
  /** (pose, os, 12) : trois lignes de matrice par os */
  data: Float32Array;
}

export const FLOATS = 12;
const FADE_IN = 0.14;
const FADE_OUT = 0.24;

/** Vitesses (m/s) où chaque allure est jouée pure ; entre deux, on mélange. */
const GAITS: [string, number][] = [
  ['idle', 0.15],
  ['walk', 1.5],
  ['run', 3.4],
  ['sprint', 6.6],
];

const TAU = Math.PI * 2;
export const wrap = (a: number): number => a - TAU * Math.round(a / TAU);
const ease = (u: number): number => {
  const c = Math.min(Math.max(u, 0), 1);
  return c * c * (3 - 2 * c);
};

/**
 * Anime un joueur. Il n'y a pas d'états « marche » puis « course » avec des transitions :
 * les allures sont dosées en continu selon la vitesse, sur une foulée commune. C'est ce
 * qui supprime les à-coups quand un joueur accélère.
 */
export class Animator {
  heading = 0;
  private phase: number;
  private readonly idleOffset: number;
  private readonly actions: RawAction[];
  private readonly names: string[];
  private speed = 0;
  private fresh = true;

  constructor(
    private readonly poses: Poses,
    index: number,
    actions: RawAction[],
    names: string[],
    private readonly keeper: boolean,
  ) {
    this.actions = actions.filter((a) => a[1] === index);
    this.names = names;
    // golden ratio: neighbours never move in step
    this.phase = (index * 0.618) % 1;
    this.idleOffset = index * 1.37;
  }

  /** Après un saut dans le temps : prendre la bonne pose tout de suite. */
  reset(): void {
    this.fresh = true;
  }

  update(t: number, dt: number, simDt: number, m: Motion, ball: { x: number; y: number }, out: Float32Array, at: number): void {
    const speed = Math.hypot(m.vx, m.vy);
    this.speed = this.fresh ? speed : this.speed + (speed - this.speed) * (1 - Math.exp(-10 * dt));
    const s = this.speed;

    const action = this.currentAction(t);
    this.turn(dt, m, speed, ball, action);

    out.fill(0, at, at + this.poses.bones * FLOATS);
    const wa = action ? action.weight : 0;
    if (wa < 1) this.locomotion(t, simDt, m, s, 1 - wa, out, at);
    if (action && wa > 0) this.add(action.clip, action.time, wa, out, at);
    this.fresh = false;
  }

  /** Geste en cours. C'est une fonction du temps, pas un déclencheur : on peut revenir en arrière. */
  private currentAction(t: number) {
    const list = this.actions;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid][0] <= t + 1) lo = mid + 1;
      else hi = mid;
    }
    // from the latest candidate backwards: a new gesture replaces the previous one
    for (let i = lo - 1; i >= 0 && i >= lo - 4; i--) {
      const a = list[i];
      const clip = this.poses.clips[this.names[a[2]]];
      const time = t - (a[0] - clip.contact);
      if (time < 0 || time > clip.duration) continue;
      const weight = ease(Math.min(time / FADE_IN, (clip.duration - time) / FADE_OUT));
      return { clip, time, weight, dx: a[3], dy: a[4], name: this.names[a[2]] };
    }
    return null;
  }

  private turn(
    dt: number,
    m: Motion,
    speed: number,
    ball: { x: number; y: number },
    action: { dx: number; dy: number; weight: number; name: string } | null,
  ): void {
    const toBall = Math.atan2(ball.x - m.x, -(ball.y - m.y));
    const toRun = Math.atan2(m.vx, -m.vy);
    // walking players watch the ball, running players look where they go
    const k = ease((speed - 1.2) / 2.6);
    let target = speed > 0.05 ? toBall + wrap(toRun - toBall) * k : toBall;
    if (action && (action.dx || action.dy) && action.name !== 'dive') {
      const toTarget = Math.atan2(action.dx, -action.dy);
      target += wrap(toTarget - target) * 0.75 * action.weight;
    }
    if (this.fresh) this.heading = target;
    const turn = wrap(target - this.heading) * (1 - Math.exp(-7 * dt));
    const limit = 9 * dt;
    this.heading = wrap(this.heading + Math.min(Math.max(turn, -limit), limit));
  }

  private locomotion(t: number, simDt: number, m: Motion, s: number, scale: number, out: Float32Array, at: number): void {
    const { clips } = this.poses;
    let i = 0;
    while (i < GAITS.length - 2 && s > GAITS[i + 1][1]) i++;
    const u = ease((s - GAITS[i][1]) / (GAITS[i + 1][1] - GAITS[i][1]));

    // sideways or backwards: only at low speed, when the body faces the ball
    const relative = wrap(Math.atan2(m.vx, -m.vy) - this.heading);
    const forward = Math.max(Math.cos(relative), 0) ** 2;
    const back = Math.max(-Math.cos(relative), 0) ** 2;
    const side = Math.sin(relative) ** 2;
    const lateral = relative > 0 ? 'left' : 'right';

    let stride = 0;
    let moving = 0;
    const mix: [Clip, number][] = [];
    const put = (name: string, w: number) => {
      if (w < 0.004) return;
      const clip = clips[name];
      mix.push([clip, w]);
      stride += clip.speed * clip.duration * w;
      moving += w;
    };
    for (const [name, w] of [[GAITS[i][0], 1 - u], [GAITS[i + 1][0], u]] as [string, number][]) {
      if (name === 'idle') {
        const idle = clips[this.keeper ? 'gkIdle' : 'idle'];
        if (w > 0.004) this.add(idle, (t + this.idleOffset) % idle.duration, w * scale, out, at);
      } else {
        put(name, w * forward);
        put('back', w * back);
        put(lateral, w * side);
      }
    }
    if (!moving) return;
    // cadence follows ground speed: feet do not slide
    const cadence = Math.min(s / Math.max(stride / moving, 0.3), 2.1);
    this.phase = (this.phase + cadence * simDt) % 1;
    for (const [clip, w] of mix) {
      this.add(clip, ((this.phase + clip.phase) % 1) * clip.duration, w * scale, out, at);
    }
  }

  private add(clip: Clip, time: number, w: number, out: Float32Array, at: number): void {
    const { data, bones } = this.poses;
    const size = bones * FLOATS;
    const f = clip.loop
      ? (time / clip.duration) * clip.count
      : (Math.min(time / clip.duration, 1) * (clip.count - 1));
    const i = Math.floor(f);
    const u = f - i;
    const a = (clip.first + (clip.loop ? i % clip.count : Math.min(i, clip.count - 1))) * size;
    const b = (clip.first + (clip.loop ? (i + 1) % clip.count : Math.min(i + 1, clip.count - 1))) * size;
    const wa = w * (1 - u);
    const wb = w * u;
    for (let k = 0; k < size; k++) out[at + k] += data[a + k] * wa + data[b + k] * wb;
  }
}
