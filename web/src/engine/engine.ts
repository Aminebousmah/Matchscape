import * as THREE from 'three';
import { Director, type View } from './camera';
import { Clock } from './clock';
import { NameTag } from './nametag';
import { Kind, Replay, gunzip, type BallState } from './replay';
import { Squad } from './squad';
import { buildStadium } from './stadium';
import type { MatchDoc } from './types';

const WARM_UP = 20; // regular frames in a row before kick-off
const BALL_SIZE = 0.17; // a bit bigger than life, to stay visible from the stands

export interface Snapshot {
  t: number;
  quiet: boolean;
  carrier: number;
  fps: number;
}

/** Mesures brutes d'une session, lues par tools/bench.py. */
export interface Meter {
  frames: number[];
  steps: number[];
}

/**
 * La boucle de rendu. Elle ne passe jamais par React : l'interface reçoit un résumé
 * quatre fois par seconde, et c'est tout.
 */
export class Engine {
  readonly clock: Clock;
  readonly meter: Meter = { frames: [], steps: [] };
  onSnapshot: (s: Snapshot) => void = () => {};
  radar: HTMLCanvasElement | null = null;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly director = new Director();
  private readonly squad: Squad;
  private readonly ballMesh: THREE.Mesh;
  private readonly ballShadow: THREE.Mesh;
  private readonly ring: THREE.Mesh;
  private readonly tag: NameTag;
  private readonly ball: BallState = { x: 0, y: 0, z: 0, player: -1 };
  private readonly next: BallState = { x: 0, y: 0, z: 0, player: -1 };
  private readonly last = new THREE.Vector3();
  private readonly axis = new THREE.Vector3();
  private readonly observer: ResizeObserver;
  private frame = 0;
  private then = 0;
  private sinceSnapshot = 1;
  private sinceRadar = 1;
  private carrier = -1;
  private average = 16;
  private slowFor = 0;
  private quality: number;
  private width = 1;
  private height = 1;

  static async load(host: HTMLElement): Promise<Engine> {
    const [doc, motion, player] = await Promise.all([
      fetch('match/match.json').then((r) => r.json() as Promise<MatchDoc>),
      gunzip('match/motion.bin.gz'),
      gunzip('player.bin.gz'),
      // names are drawn once, so their font has to be there first
      document.fonts.load('500 34px "Barlow Condensed"', 'Aéñ1').catch(() => []),
    ]);
    return new Engine(host, new Replay(doc, motion), player);
  }

  constructor(
    private readonly host: HTMLElement,
    readonly replay: Replay,
    player: ArrayBuffer,
  ) {
    const { doc } = replay;
    this.clock = new Clock(doc);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, powerPreference: 'high-performance' });
    this.quality = Math.min(window.devicePixelRatio || 1, 1.75);
    host.append(this.renderer.domElement);

    this.scene.background = new THREE.Color('#0a1120');
    this.scene.fog = new THREE.Fog('#0a1120', 130, 330);
    this.scene.add(new THREE.HemisphereLight('#dfe9ff', '#33513a', 1.9));
    const lamp = new THREE.DirectionalLight('#fff6e6', 2.1);
    lamp.position.set(42, 100, 30);
    this.scene.add(lamp);
    this.scene.add(buildStadium(doc.teams, Math.min(this.renderer.capabilities.maxTextureSize, 4096)));

    this.squad = new Squad(replay, player);
    this.scene.add(this.squad.group);

    this.ballMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(BALL_SIZE, 3),
      new THREE.MeshLambertMaterial({ map: ballTexture(), emissive: '#555555' }),
    );
    this.ballShadow = new THREE.Mesh(
      new THREE.CircleGeometry(BALL_SIZE * 1.15, 16),
      new THREE.MeshBasicMaterial({ color: '#04120a', transparent: true, opacity: 0.45, depthWrite: false }),
    );
    this.ballShadow.rotation.x = -Math.PI / 2;
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.5, 0.62, 32),
      new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.7, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.tag = new NameTag(doc.players);
    this.scene.add(this.ballMesh, this.ballShadow, this.ring, this.tag.mesh);

    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.resize();
    // compile the shaders before the first frame, not during it
    this.step(0);
    this.renderer.compile(this.scene, this.director.camera);
  }

  /**
   * Les premières images sont lentes : la carte graphique reçoit les textures et compile.
   * On les dessine horloge arrêtée, et le coup d'envoi attend une cadence régulière.
   */
  start(onReady: () => void): void {
    this.then = performance.now();
    const begun = this.then;
    let steady = 0;
    const gl = this.renderer.getContext();
    const pixel = new Uint8Array(4);
    this.clock.playing = false;
    const loop = (now: number) => {
      this.frame = requestAnimationFrame(loop);
      const ms = now - this.then;
      this.then = now;
      if (steady < WARM_UP) {
        steady = ms < 40 ? steady + 1 : 0;
        if (now - begun > 6000) steady = WARM_UP; // slow machine: play anyway
        this.step(0);
        // everything that will ever be drawn is drawn now, and the card must really do it
        this.ring.visible = true;
        this.tag.show(0, 0, 1, 0, this.width, this.height);
        this.renderer.render(this.scene, this.director.camera);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        if (steady < WARM_UP) return;
        this.clock.playing = true;
        onReady();
        return;
      }
      this.adapt(ms);
      const begin = performance.now();
      this.step(ms / 1000);
      if (this.meter.frames.length < 20000) {
        this.meter.frames.push(ms);
        this.meter.steps.push(performance.now() - begin);
      }
    };
    this.frame = requestAnimationFrame(loop);
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  seek(t: number): void {
    this.clock.seek(t);
    this.squad.reset();
    this.director.snap();
    this.sinceSnapshot = 1;
  }

  setView(view: View): void {
    this.director.view = view;
  }

  get stats() {
    return {
      triangles: this.renderer.info.render.triangles,
      calls: this.renderer.info.render.calls,
      playerTriangles: this.squad.triangles,
      pixelRatio: this.quality,
    };
  }

  private step(raw: number): void {
    const { clock, ball } = this;
    const before = clock.t;
    const dt = clock.tick(raw);
    const { t } = clock;
    const simDt = t - before;

    this.replay.ball(t, ball);
    this.replay.ball(Math.min(t + 0.7, this.replay.doc.duration), this.next);
    this.squad.update(t, dt, simDt, ball);
    this.moveBall();
    this.director.update(dt, ball, this.next);
    this.follow();

    this.renderer.render(this.scene, this.director.camera);

    this.sinceSnapshot += dt;
    if (this.sinceSnapshot > 0.25) {
      this.sinceSnapshot = 0;
      this.onSnapshot({
        t,
        quiet: clock.skipDead && clock.rate <= 4 && clock.isQuiet(t),
        carrier: this.carrier,
        fps: 1000 / this.average,
      });
    }
    this.sinceRadar += dt;
    if (this.sinceRadar > 1 / 15) {
      this.sinceRadar = 0;
      this.drawRadar(t);
    }
  }

  private moveBall(): void {
    const { ball, ballMesh, last, axis } = this;
    const lift = BALL_SIZE - 0.11;
    ballMesh.position.set(ball.x, ball.z + lift, -ball.y);
    const dx = ballMesh.position.x - last.x;
    const dz = ballMesh.position.z - last.z;
    const d = Math.hypot(dx, dz);
    if (d > 1e-4 && d < 3) ballMesh.rotateOnWorldAxis(axis.set(dz / d, 0, -dx / d), Math.min(d / BALL_SIZE, 0.9));
    last.copy(ballMesh.position);
    this.ballShadow.position.set(ball.x - ball.z * 0.42, 0.02, -ball.y - ball.z * 0.3);
  }

  /** Anneau et nom sous le joueur qui a le ballon. */
  private follow(): void {
    const { ball, squad } = this;
    // nearest player to the ball; the current one keeps it a bit longer, to avoid flicker
    let best = 1.9;
    let carrier = -1;
    if (ball.z < 2.2) {
      squad.motions.forEach((m, i) => {
        if (!this.replay.present(i, this.clock.t)) return;
        const d = Math.hypot(m.x - ball.x, m.y - ball.y) - (i === this.carrier ? 0.7 : 0);
        if (d < best) [best, carrier] = [d, i];
      });
    }
    this.carrier = carrier;
    const m = carrier >= 0 ? squad.motions[carrier] : null;
    this.ring.visible = Boolean(m);
    if (m) this.ring.position.set(m.x, 0.03, -m.y);
    if (m) this.tag.show(carrier, m.x, 2.1, -m.y, this.width, this.height);
    else this.tag.hide();
  }

  private drawRadar(t: number): void {
    const g = this.radar?.getContext('2d');
    if (!g || !this.radar) return;
    const { width: w, height: h } = this.radar;
    const k = (w - 8) / 109;
    g.clearRect(0, 0, w, h);
    g.strokeStyle = 'rgba(255,255,255,.35)';
    g.lineWidth = 1.5;
    g.strokeRect(w / 2 - 52.5 * k, h / 2 - 34 * k, 105 * k, 68 * k);
    g.beginPath();
    g.moveTo(w / 2, h / 2 - 34 * k);
    g.lineTo(w / 2, h / 2 + 34 * k);
    g.arc(w / 2, h / 2, 9.15 * k, Math.PI / 2, Math.PI * 2.5);
    g.stroke();
    const { players, teams } = this.replay.doc;
    players.forEach((p, i) => {
      if (!this.replay.present(i, t)) return;
      const m = this.squad.motions[i];
      g.fillStyle = p.keeper ? teams[p.team].keeper : p.team ? '#5b7cff' : teams[0].ui;
      g.beginPath();
      g.arc(w / 2 + m.x * k, h / 2 - m.y * k, 3.6, 0, 7);
      g.fill();
    });
    g.fillStyle = '#fff';
    g.beginPath();
    g.arc(w / 2 + this.ball.x * k, h / 2 - this.ball.y * k, 3, 0, 7);
    g.fill();
  }

  /** Machine trop lente : on réduit la définition, jamais la fluidité. */
  private adapt(ms: number): void {
    if (ms > 250) return; // the tab was in the background
    this.average += (ms - this.average) * 0.05;
    this.slowFor = this.average > 19.5 ? this.slowFor + ms : 0;
    if (this.slowFor > 900 && this.quality > 0.6) {
      this.quality = Math.max(this.quality * 0.85, 0.6);
      this.slowFor = 0;
      this.resize(false);
    }
  }

  private resize(snap = true): void {
    this.width = this.host.clientWidth || 1;
    this.height = this.host.clientHeight || 1;
    this.renderer.setPixelRatio(this.quality);
    this.renderer.setSize(this.width, this.height);
    if (snap) this.director.resize(this.width / this.height);
  }
}

function ballTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fbfbf7';
  g.fillRect(0, 0, 128, 64);
  g.fillStyle = '#2a2f3a';
  for (let i = 0; i < 12; i++) {
    g.beginPath();
    g.arc((i % 4) * 32 + (Math.floor(i / 4) % 2) * 16 + 8, Math.floor(i / 4) * 22 + 10, 5.5, 0, 7);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export { Kind };
