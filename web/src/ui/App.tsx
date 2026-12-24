import { useEffect, useMemo, useRef, useState } from 'react';
import { Engine } from '../engine/engine';
import type { MatchDoc, StoryItem } from '../engine/types';
import { useMatch } from '../store';
import { board, describe, matchTime } from './format';

declare global {
  interface Window {
    matchscape?: Engine;
  }
}

export function App() {
  const host = useRef<HTMLDivElement>(null);
  const engine = useMatch((s) => s.engine);
  const ready = useMatch((s) => s.ready);
  const error = useMatch((s) => s.error);

  useEffect(() => {
    let alive = true;
    let current: Engine | null = null;
    Engine.load(host.current!)
      .then((e) => {
        if (!alive) return e.dispose();
        current = e;
        e.onSnapshot = (s) => useMatch.setState(s);
        const start = Number(new URLSearchParams(location.search).get('t'));
        if (start) e.seek(start);
        // the interface is laid out during the warm-up too, under the loading screen
        useMatch.setState({ engine: e });
        e.start(() => {
          window.matchscape = e;
          useMatch.setState({ ready: true });
        });
      })
      .catch((cause: unknown) => {
        console.error(cause);
        if (alive) useMatch.setState({ error: 'Le match n’a pas pu être chargé. Vérifie que WebGL 2 est activé, puis recharge la page.' });
      });
    return () => {
      alive = false;
      current?.dispose();
      useMatch.setState({ engine: null, ready: false });
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { toggle, seek, t } = useMatch.getState();
      if (e.target instanceof HTMLInputElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!(e.target instanceof HTMLButtonElement)) toggle();
      }
      if (e.code === 'ArrowRight') seek(t + 10);
      if (e.code === 'ArrowLeft') seek(t - 10);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <div className="stage" ref={host} />
      {engine && <Hud doc={engine.replay.doc} />}
      <div className="loading" data-ready={ready} role="status">
        {ready ? '' : (error ?? 'Les équipes entrent sur la pelouse…')}
      </div>
    </div>
  );
}

function Hud({ doc }: { doc: MatchDoc }) {
  const t = useMatch((s) => s.t);
  const quiet = useMatch((s) => s.quiet);
  const now = matchTime(doc, t);
  const state = useMemo(() => board(doc, t), [doc, t]);
  const recent = [...doc.story].reverse().find((s) => s.t <= t && t - s.t < (s.type === 'goal' ? 9 : 5));

  return (
    <>
      <header className="score">
        <span className="team" style={{ '--c': doc.teams[0].ui } as React.CSSProperties}>{doc.teams[0].short}</span>
        <span className="digits">
          {state.score[0]}<i>–</i>{state.score[1]}
        </span>
        <span className="team away" style={{ '--c': doc.teams[1].ui } as React.CSSProperties}>{doc.teams[1].short}</span>
        <span className="clock">
          {state.shootout ? `${state.shootout[0]}–${state.shootout[1]} t.a.b.` : now.clock}
          {now.extra && <em>{now.extra}</em>}
        </span>
      </header>
      <Numbers doc={doc} state={state} />
      {recent && <Banner key={recent.t} doc={doc} item={recent} />}
      {quiet && <div className="skipping">Arrêt de jeu, accéléré</div>}
      <Radar />
      <Controls doc={doc} label={now.label} />
    </>
  );
}

function Numbers({ doc, state }: { doc: MatchDoc; state: ReturnType<typeof board> }) {
  const share = Math.round(state.possession * 100);
  const rows: [string, string, string][] = [
    [`${share} %`, 'Possession', `${100 - share} %`],
    [String(state.shots[0]), 'Tirs', String(state.shots[1])],
    [state.xg[0].toFixed(2), 'Buts attendus', state.xg[1].toFixed(2)],
  ];
  return (
    <table className="numbers">
      <caption className="sr">Statistiques {doc.teams[0].name} et {doc.teams[1].name}</caption>
      <tbody>
        {rows.map(([a, name, b]) => (
          <tr key={name}>
            <td>{a}</td>
            <th scope="row">{name}</th>
            <td>{b}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Banner({ doc, item }: { doc: MatchDoc; item: StoryItem }) {
  return (
    <div className={`banner ${item.type}`} style={{ '--c': doc.teams[item.team].ui } as React.CSSProperties}>
      {item.type === 'goal' && <strong>But</strong>}
      <span>{describe(doc, item)}</span>
      <small>{item.period === 5 ? 'Tirs au but' : `${item.minute}e`}</small>
    </div>
  );
}

function Radar() {
  const ref = useRef<HTMLCanvasElement>(null);
  const engine = useMatch((s) => s.engine);
  useEffect(() => {
    if (engine) engine.radar = ref.current;
    return () => {
      if (engine) engine.radar = null;
    };
  }, [engine]);
  return <canvas className="radar" ref={ref} width={330} height={218} aria-label="Vue radar du terrain" />;
}

const VIEWS = [
  ['tv', 'Tribune'],
  ['close', 'Pelouse'],
  ['tactic', 'Tactique'],
] as const;

function Controls({ doc, label }: { doc: MatchDoc; label: string }) {
  const { t, playing, rate, skipDead, view, toggle, setRate, setSkip, setView, seek } = useMatch();
  const [open, setOpen] = useState(false);
  const goals = doc.story.filter((s) => s.type === 'goal' && s.period !== 5);
  const shootout = doc.periods.find((p) => p.id === 5);
  const percent = (x: number) => `${(100 * x) / doc.duration}%`;
  const next = rate >= 4 ? 0.5 : rate * 2;

  return (
    <footer className="controls">
      <div className="track">
        {doc.periods.slice(1).map((p) => (
          <span key={p.id} className="period" style={{ left: percent(p.start) }} />
        ))}
        {doc.story
          .filter((s) => s.type === 'goal' || s.type === 'miss')
          .map((s) => (
            <span
              key={s.t}
              className={`mark ${s.type}`}
              style={{ left: percent(s.t), background: doc.teams[s.team].ui }}
            />
          ))}
        <input
          type="range"
          min={0}
          max={doc.duration}
          step={1}
          value={t}
          aria-label="Position dans le match"
          aria-valuetext={`${matchTime(doc, t).clock}, ${label}`}
          onChange={(e) => seek(Number(e.target.value))}
          style={{ '--p': percent(t) } as React.CSSProperties}
        />
      </div>
      <div className="row">
        <button className="play" onClick={toggle} aria-label={playing ? 'Pause' : 'Lecture'}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d={playing ? 'M7 5h3.6v14H7zM13.4 5H17v14h-3.6z' : 'M8 5l11 7-11 7z'} />
          </svg>
        </button>
        <button onClick={() => setRate(next)} aria-label={`Vitesse ×${rate}, passer à ×${next}`}>
          ×{String(rate).replace('.', ',')}
        </button>
        <button aria-pressed={skipDead} onClick={() => setSkip(!skipDead)} title="Accélérer les arrêts de jeu au lieu de les couper">
          Arrêts accélérés
        </button>
        <div className="views" role="group" aria-label="Caméra">
          {VIEWS.map(([id, name]) => (
            <button key={id} aria-pressed={view === id} onClick={() => setView(id)}>
              {name}
            </button>
          ))}
        </div>
        <div className="moments">
          <button aria-expanded={open} onClick={() => setOpen(!open)}>
            Buts
          </button>
          {open && (
            <ul>
              {goals.map((g) => (
                <li key={g.t}>
                  <button
                    onClick={() => {
                      seek(g.t - 14);
                      setOpen(false);
                    }}
                  >
                    <b>{g.minute}e</b> {describe(doc, g)} <i>{g.score!.join('–')}</i>
                  </button>
                </li>
              ))}
              {shootout && (
                <li>
                  <button
                    onClick={() => {
                      seek(shootout.start - 6);
                      setOpen(false);
                    }}
                  >
                    <b>t.a.b.</b> Séance de tirs au but
                  </button>
                </li>
              )}
            </ul>
          )}
        </div>
        <span className="credit">
          Reconstitution, pas une retransmission. Données{' '}
          <a href="https://github.com/statsbomb/open-data" target="_blank" rel="noreferrer">StatsBomb</a>
        </span>
      </div>
    </footer>
  );
}
