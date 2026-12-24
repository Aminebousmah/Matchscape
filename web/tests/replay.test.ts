import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Clock } from '../src/engine/clock';
import { Kind, Replay, type BallState, type Motion } from '../src/engine/replay';
import type { MatchDoc } from '../src/engine/types';

const doc = JSON.parse(readFileSync('public/match/match.json', 'utf8')) as MatchDoc;
const raw = gunzipSync(readFileSync('public/match/motion.bin.gz'));
const buffer = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;
const replay = new Replay(doc, buffer);
const FRAME = 1 / 60;

describe('fluidité, image par image, sur tout le match', () => {
  it('aucun joueur ne saute ni ne change brutalement de vitesse', () => {
    let fastest = 0;
    let jolt = 0;
    const now: Motion = { x: 0, y: 0, vx: 0, vy: 0 };
    doc.players.forEach((p, i) => {
      const end = Math.min(p.off, doc.duration - 1);
      let before: Motion | null = null;
      for (let t = p.on; t < end; t += FRAME) {
        replay.player(i, t, now);
        if (before) {
          fastest = Math.max(fastest, Math.hypot(now.x - before.x, now.y - before.y) / FRAME);
          jolt = Math.max(jolt, Math.hypot(now.vx - before.vx, now.vy - before.vy));
        }
        before = { ...now };
      }
    });
    expect(fastest).toBeLessThan(11); // m/s, le record du monde du 100 m est à 12,4
    expect(jolt).toBeLessThan(0.35); // m/s d'écart entre deux images
  });

  it('le ballon ne se téléporte jamais', () => {
    const now: BallState = { x: 0, y: 0, z: 0, player: -1 };
    let before: BallState | null = null;
    let fastest = 0;
    let lowest = 1;
    for (let t = 0; t < doc.duration; t += FRAME) {
      replay.ball(t, now);
      if (before) {
        fastest = Math.max(fastest, Math.hypot(now.x - before.x, now.y - before.y) / FRAME);
      }
      lowest = Math.min(lowest, now.z);
      before = { ...now };
    }
    expect(lowest).toBeGreaterThan(0);
    expect(fastest).toBeLessThan(50); // 36 m/s de moyenne au plus, davantage au départ de la frappe
  });
});

describe('fidélité au match réel', () => {
  it('le score est celui de la finale 2022', () => {
    const goals = doc.story.filter((s) => s.type === 'goal');
    const last = goals[goals.length - 1];
    expect(last.score).toEqual([3, 3]);
    expect(last.shootout).toEqual([4, 2]);
    expect(goals.slice(0, 6).map((g) => doc.players[g.player].name.split(' ').pop())).toEqual([
      'Messi', 'María', 'Mbappé', 'Mbappé', 'Messi', 'Mbappé',
    ]);
  });

  it('à chaque but, le ballon est bien dans la cage', () => {
    const b: BallState = { x: 0, y: 0, z: 0, player: -1 };
    for (const g of doc.story.filter((s) => s.type === 'goal')) {
      replay.ball(g.t + 0.05, b);
      expect(Math.abs(b.x)).toBeGreaterThan(52);
      expect(Math.abs(b.y)).toBeLessThan(3.9);
      expect(b.z).toBeLessThan(2.6);
    }
  });

  it('onze joueurs par équipe à tout moment', () => {
    for (let t = 5; t < doc.duration; t += 30) {
      for (const team of [0, 1]) {
        const n = doc.players.filter((p) => p.team === team && t >= p.on && t < p.off).length;
        expect(n).toBeGreaterThanOrEqual(10);
        expect(n).toBeLessThanOrEqual(11);
      }
    }
  });
});

describe('horloge', () => {
  it('accélère les arrêts sans jamais sauter', () => {
    const clock = new Clock(doc);
    let previous = 0;
    let largest = 0;
    let backwards = false;
    for (let i = 0; i < 60 * 240; i++) {
      clock.tick(FRAME);
      largest = Math.max(largest, clock.t - previous);
      backwards ||= clock.t < previous;
      previous = clock.t;
    }
    expect(backwards).toBe(false);
    expect(largest).toBeLessThan(10.01 * FRAME);
    expect(clock.t).toBeGreaterThan(300); // quatre minutes de spectacle, plus de cinq de match
  });

  it('ne recule jamais, même si le navigateur donne un temps antérieur', () => {
    const clock = new Clock(doc);
    clock.seek(2121);
    for (const dt of [-2, -0.5, FRAME, FRAME, 3, FRAME]) {
      const before = clock.t;
      expect(clock.tick(dt)).toBeGreaterThanOrEqual(0);
      expect(clock.t).toBeGreaterThanOrEqual(before);
    }
  });

  it('absorbe les images en retard au lieu de les suivre', () => {
    const clock = new Clock(doc);
    clock.skipDead = false;
    for (let i = 0; i < 120; i++) clock.tick(FRAME);
    const steps: number[] = [];
    for (let i = 0; i < 60; i++) {
      const before = clock.t;
      clock.tick(FRAME + (i % 2 ? 0.003 : -0.003));
      steps.push(clock.t - before);
    }
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.001);
  });
});

it('les constantes de tronçon sont celles du pipeline', () => {
  expect([Kind.Ground, Kind.Air, Kind.Carry, Kind.Dead]).toEqual([0, 1, 2, 3]);
});
