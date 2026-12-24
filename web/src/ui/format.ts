import type { MatchDoc, StoryItem } from '../engine/types';

const PERIOD: Record<number, { first: number; length: number; name: string }> = {
  1: { first: 0, length: 45, name: '1re mi-temps' },
  2: { first: 45, length: 45, name: '2e mi-temps' },
  3: { first: 90, length: 15, name: 'Prolongation' },
  4: { first: 105, length: 15, name: 'Prolongation' },
  5: { first: 120, length: 0, name: 'Tirs au but' },
};

/** Affichage du temps comme à la télévision : 45:00, puis +2:13. */
export function matchTime(doc: MatchDoc, t: number): { clock: string; extra: string; label: string } {
  const period = [...doc.periods].reverse().find((p) => t >= p.start) ?? doc.periods[0];
  const { first, length, name } = PERIOD[period.id];
  const over = t > period.end;
  if (period.id === 5) return { clock: 'TAB', extra: '', label: over ? 'Terminé' : name };
  const seconds = Math.min(t, period.end) - period.start;
  const added = seconds - length * 60;
  const shown = Math.min(seconds, length * 60) + first * 60;
  return {
    clock: mmss(shown),
    extra: added > 0 ? `+${mmss(added)}` : '',
    label: over ? 'Pause' : name,
  };
}

export function mmss(s: number): string {
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

export interface Board {
  score: [number, number];
  shootout: [number, number] | null;
  xg: [number, number];
  shots: [number, number];
  possession: number;
}

export function board(doc: MatchDoc, t: number): Board {
  const out: Board = { score: [0, 0], shootout: null, xg: [0, 0], shots: [0, 0], possession: 0.5 };
  for (const s of doc.story) {
    if (s.t > t) break;
    if (s.type === 'goal') {
      out.score = s.score!;
      if (s.period === 5) out.shootout = s.shootout!;
    } else if (s.type === 'shot') {
      out.xg[s.team] += s.xg!;
      out.shots[s.team]++;
    }
  }
  const held = [0, 0];
  for (let i = 0; i < doc.possession.length; i++) {
    const [start, team] = doc.possession[i];
    if (start > t) break;
    held[team] += Math.min(doc.possession[i + 1]?.[0] ?? doc.duration, t) - start;
  }
  if (held[0] + held[1] > 0) out.possession = held[0] / (held[0] + held[1]);
  return out;
}

export function describe(doc: MatchDoc, s: StoryItem): string {
  const name = doc.players[s.player]?.name ?? '';
  if (s.type === 'goal') return s.kind === 'Penalty' && s.period !== 5 ? `${name} (pen.)` : name;
  if (s.type === 'sub') return `${doc.players[s.replacement!].name} remplace ${name}`;
  if (s.type === 'card') return `${name}, carton ${s.card === 'Yellow Card' ? 'jaune' : 'rouge'}`;
  if (s.type === 'miss') return `${name}, tir au but manqué`;
  return `${name}, tir (${Math.round(s.xg! * 100)} % de chances)`;
}
