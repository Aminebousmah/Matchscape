import * as THREE from 'three';

export type View = 'tv' | 'tactic' | 'close';

/** Ressort à amortissement critique : rejoint sa cible sans dépasser ni trembler. */
class Spring {
  value = 0;
  private velocity = 0;
  snap(v: number): void {
    this.value = v;
    this.velocity = 0;
  }
  step(target: number, time: number, dt: number): number {
    const w = 2 / time;
    const x = w * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const gap = this.value - target;
    const k = (this.velocity + w * gap) * dt;
    this.velocity = (this.velocity - w * k) * decay;
    this.value = target + (gap + k) * decay;
    return this.value;
  }
}

const SETUP = {
  tv: { height: 21, back: 56, follow: 0.62, fov: 29, time: 0.75, aim: 0 },
  tactic: { height: 88, back: 30, follow: 0.12, fov: 46, time: 1.2, aim: 0 },
  close: { height: 6.5, back: 19, follow: 1, fov: 34, time: 0.5, aim: -0.9 },
};

export class Director {
  readonly camera = new THREE.PerspectiveCamera(29, 1, 1, 420);
  view: View = 'tv';
  private readonly s = Array.from({ length: 7 }, () => new Spring());
  private fresh = true;

  snap(): void {
    this.fresh = true;
  }

  update(dt: number, ball: { x: number; y: number }, ahead: { x: number; y: number }): void {
    const v = SETUP[this.view];
    const portrait = this.camera.aspect < 1;
    // look slightly where the ball is going, never outside the pitch
    const x = THREE.MathUtils.clamp(ball.x * 0.6 + ahead.x * 0.4, -46, 46);
    const z = THREE.MathUtils.clamp(-(ball.y * 0.6 + ahead.y * 0.4), -30, 30);
    const fov = v.fov * (portrait ? 1.55 : this.camera.aspect < 1.5 ? 1.15 : 1);
    const depth = this.view === 'tactic' ? 0 : this.view === 'close' ? z : z * 0.35;
    const aimZ = this.view === 'tactic' ? z * 0.1 : z * 0.8;
    const aimX = this.view === 'tactic' ? x * 0.12 : x;
    const targets = [x * v.follow, v.height, v.back + depth, aimX, v.aim, aimZ, fov];
    if (this.fresh) targets.forEach((t, i) => this.s[i].snap(t));
    this.fresh = false;
    const [px, py, pz, ax, ay, az, f] = targets.map((t, i) => this.s[i].step(t, v.time, dt));
    this.camera.position.set(px, py, pz);
    this.camera.lookAt(ax, ay, az);
    if (Math.abs(this.camera.fov - f) > 0.01) {
      this.camera.fov = f;
      this.camera.updateProjectionMatrix();
    }
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.snap();
  }
}
