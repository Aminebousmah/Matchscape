import type { MatchDoc } from './types';

const SKIP_RATE = 10;
const LEAD_IN = 2.5; // seconds of stoppage shown before speeding up
const LEAD_OUT = 2.2; // and before play resumes
const AFTER_GOAL = 9;

/**
 * Le temps du match. Il avance toujours, sans jamais sauter : les arrêts de jeu sont
 * accélérés en douceur plutôt que coupés.
 */
export class Clock {
  t = 0;
  rate = 1;
  playing = true;
  skipDead = true;
  /** vitesse réellement appliquée, qui rejoint sa cible progressivement */
  current = 0;
  private readonly quiet: [number, number][];
  private smoothDt = 1 / 60;

  constructor(private readonly doc: MatchDoc) {
    const goals = doc.story.filter((s) => s.type === 'goal').map((s) => s.t);
    this.quiet = doc.dead
      .map(([a, b]): [number, number] => {
        const goal = goals.find((g) => g > a - 3 && g < b);
        return [goal === undefined ? a + LEAD_IN : Math.max(a + LEAD_IN, goal + AFTER_GOAL), b - LEAD_OUT];
      })
      .filter(([a, b]) => b - a > 2);
  }

  isQuiet(t: number): boolean {
    let lo = 0;
    let hi = this.quiet.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [a, b] = this.quiet[mid];
      if (t < a) hi = mid - 1;
      else if (t > b) lo = mid + 1;
      else return true;
    }
    return false;
  }

  /** Renvoie la durée réelle à utiliser pour les amortis (caméra, orientation). */
  tick(rawDt: number): number {
    // Browsers report frame times with a jitter of a few ms. Following them to the letter
    // makes a regular motion tremble: follow their average instead.
    // The first timestamp can even predate the start of the loop: time never runs backwards.
    const raw = Math.min(Math.max(rawDt, 0), 0.1);
    this.smoothDt += (raw - this.smoothDt) * (Math.abs(raw - this.smoothDt) > 0.012 ? 0.5 : 0.08);
    const dt = this.smoothDt;
    const boost = this.skipDead && this.rate <= 4 && this.isQuiet(this.t) ? SKIP_RATE / this.rate : 1;
    const target = this.playing ? this.rate * boost : 0;
    // slow down faster than we speed up: play must not resume at full speed
    this.current += (target - this.current) * (1 - Math.exp(-(target < this.current ? 7 : 3) * dt));
    if (Math.abs(target - this.current) < 1e-3) this.current = target;
    this.t = Math.min(this.t + this.current * dt, this.doc.duration);
    return dt;
  }

  seek(t: number): void {
    this.t = Math.min(Math.max(t, 0), this.doc.duration);
  }
}
