export interface Team {
  name: string;
  short: string;
  shirt: string;
  stripe: string;
  shorts: string;
  socks: string;
  keeper: string;
  ui: string;
}

export interface PlayerInfo {
  name: string;
  number: number;
  team: 0 | 1;
  keeper: boolean;
  on: number;
  off: number;
  first: number;
  count: number;
  offset: number;
}

export interface StoryItem {
  type: 'goal' | 'shot' | 'miss' | 'sub' | 'card';
  t: number;
  period: number;
  minute: number;
  team: 0 | 1;
  player: number;
  score?: [number, number];
  shootout?: [number, number];
  kind?: string;
  xg?: number;
  outcome?: string;
  card?: string;
  replacement?: number;
}

/** [instant, joueur, geste, dx, dy, destinataire] */
export type RawAction = [number, number, number, number, number, number];

export interface MatchDoc {
  id: number;
  title: string;
  source: string;
  duration: number;
  step: number;
  unit: number;
  layout: { motion_bytes: number; ball_keys: number };
  teams: [Team, Team];
  players: PlayerInfo[];
  periods: { id: number; start: number; end: number }[];
  dead: [number, number][];
  possession: [number, 0 | 1][];
  story: StoryItem[];
  actionNames: string[];
  actions: RawAction[];
}
