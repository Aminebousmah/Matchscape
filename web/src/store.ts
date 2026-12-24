import { create } from 'zustand';
import type { View } from './engine/camera';
import type { Engine } from './engine/engine';

interface State {
  engine: Engine | null;
  /** le chauffage est fini, le match se joue */
  ready: boolean;
  error: string | null;
  t: number;
  quiet: boolean;
  carrier: number;
  fps: number;
  playing: boolean;
  rate: number;
  skipDead: boolean;
  view: View;
  toggle: () => void;
  setRate: (rate: number) => void;
  setSkip: (on: boolean) => void;
  setView: (view: View) => void;
  seek: (t: number) => void;
}

export const useMatch = create<State>((set, get) => ({
  engine: null,
  ready: false,
  error: null,
  t: 0,
  quiet: false,
  carrier: -1,
  fps: 60,
  playing: true,
  rate: 1,
  skipDead: true,
  view: 'tv',
  toggle: () => {
    const { engine, playing } = get();
    if (!engine) return;
    if (!playing && engine.clock.t >= engine.replay.doc.duration - 0.5) engine.seek(0);
    engine.clock.playing = !playing;
    set({ playing: !playing });
  },
  setRate: (rate) => {
    const { engine } = get();
    if (engine) engine.clock.rate = rate;
    set({ rate });
  },
  setSkip: (skipDead) => {
    const { engine } = get();
    if (engine) engine.clock.skipDead = skipDead;
    set({ skipDead });
  },
  setView: (view) => {
    get().engine?.setView(view);
    set({ view });
  },
  seek: (t) => {
    get().engine?.seek(t);
    set({ t });
  },
}));
