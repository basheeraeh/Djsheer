import { Lock, LockOpen, Pause, Play, X, Zap } from 'lucide-react';
import { useRef, useState, type DragEvent, type PointerEvent } from 'react';
import { getEngine } from '../audio/engine';
import { formatPct, formatTime } from '../lib/format';
import {
  autoLoop,
  cueDown,
  cueUp,
  cycleRange,
  editGrid,
  ejectDeck,
  exitLoop,
  loadTrack,
  nudge,
  resizeLoop,
  seek,
  setTempo,
  togglePlay,
  toggleKeylock,
  toggleSync,
} from '../state/deckActions';
import { useDecks, type DeckState } from '../state/stores';
import { Art, DRAG_TYPE, KeyChip } from './bits';
import { Fader, fitCanvas, useFrame } from './controls';
import { PALETTE, binned, drawBands } from './wave';

function Overview({ id, d }: { id: 0 | 1; d: DeckState }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const layer = useRef<{ key: string; canvas: HTMLCanvasElement } | null>(null);
  const dragging = useRef(false);

  useFrame(() => {
    const c = ref.current;
    if (!c) return;
    const fit = fitCanvas(c);
    if (!fit) return;
    const { g, w, h } = fit;
    g.clearRect(0, 0, w, h);
    const deck = getEngine().decks[id];
    const st = useDecks.getState().decks[id];
    if (!st.detail || !st.duration) {
      g.fillStyle = '#322b3e';
      g.fillRect(0, h / 2 - 0.5, w, 1);
      return;
    }
    const key = `${w}x${h}:${st.uid}`;
    if (layer.current?.key !== key) {
      const off = document.createElement('canvas');
      off.width = c.width;
      off.height = c.height;
      const og = off.getContext('2d')!;
      og.setTransform(c.width / w, 0, 0, c.height / h, 0, 0);
      drawBands(og, binned(st.detail, w / st.duration), id, 0, st.duration, 0, 0, w, h);
      layer.current = { key, canvas: off };
    }
    g.drawImage(layer.current.canvas, 0, 0, w, h);
    const pos = deck.position(getEngine().audibleTime());
    const x = (t: number) => (t / st.duration) * w;
    g.fillStyle = 'rgba(27,23,34,0.55)';
    g.fillRect(0, 0, x(pos), h);
    if (st.loop) {
      g.fillStyle = id === 0 ? 'rgba(255,178,63,0.25)' : 'rgba(95,208,255,0.25)';
      g.fillRect(x(st.loop.start), 0, Math.max(2, x(st.loop.end) - x(st.loop.start)), h);
    }
    if (st.mixOut > 0) {
      g.fillStyle = 'rgba(237,230,242,0.28)';
      g.fillRect(x(st.mixOut), 0, 1, h);
    }
    st.hot.forEach((hc, i) => {
      if (hc === null) return;
      g.fillStyle = PALETTE[id].line;
      g.fillRect(x(hc), 0, 1.5, h);
      g.font = '700 8px "Archivo Variable", sans-serif';
      g.fillText(String(i + 1), x(hc) + 2.5, 8);
    });
    g.fillStyle = '#ede6f2';
    g.beginPath();
    g.moveTo(x(st.cue) - 3.5, h);
    g.lineTo(x(st.cue) + 3.5, h);
    g.lineTo(x(st.cue), h - 5);
    g.fill();
    g.fillRect(Math.round(x(pos)) - 1, 0, 2, h);
  });

  const toPos = (e: PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * d.duration;
  };

  return (
    <canvas
      ref={ref}
      className="overview"
      aria-label={`Deck ${id ? 'B' : 'A'} track overview. Click to jump.`}
      onPointerDown={(e) => {
        if (!d.duration) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        seek(id, toPos(e));
      }}
      onPointerMove={(e) => dragging.current && seek(id, toPos(e))}
      onPointerUp={() => (dragging.current = false)}
    />
  );
}

const LOOPS = [1, 2, 4, 8, 16];

export function DeckPanel({ id }: { id: 0 | 1 }) {
  const d = useDecks((s) => s.decks[id]);
  const elapsed = useRef<HTMLSpanElement>(null);
  const remain = useRef<HTMLSpanElement>(null);
  const bpm = useRef<HTMLSpanElement>(null);
  const [drop, setDrop] = useState(false);
  const letter = id === 0 ? 'A' : 'B';
  const loaded = !!d.duration;

  useFrame(() => {
    const deck = getEngine().decks[id];
    const st = useDecks.getState().decks[id];
    const pos = deck.position(getEngine().audibleTime());
    if (elapsed.current) elapsed.current.textContent = formatTime(pos, true);
    if (remain.current) {
      const left = st.duration - pos;
      remain.current.textContent = `−${formatTime(left, true)}`;
      remain.current.classList.toggle('ending', !!st.duration && left < 30 && deck.playing);
    }
    if (bpm.current) bpm.current.textContent = st.bpm ? (st.bpm * deck.effectiveRate).toFixed(1) : '—';
  });

  const onDrop = (e: DragEvent) => {
    setDrop(false);
    const uid = e.dataTransfer.getData(DRAG_TYPE);
    if (uid) {
      e.preventDefault();
      void loadTrack(id, uid);
    }
  };

  const hold = (dir: -1 | 1) => ({
    onPointerDown: () => nudge(id, dir),
    onPointerUp: () => nudge(id, 0),
    onPointerLeave: () => nudge(id, 0),
  });

  return (
    <section
      className={`deck deck-${letter.toLowerCase()}${drop ? ' drop' : ''}${d.playing ? ' is-playing' : ''}`}
      aria-label={`Deck ${letter}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(DRAG_TYPE)) {
          e.preventDefault();
          setDrop(true);
        }
      }}
      onDragLeave={() => setDrop(false)}
      onDrop={onDrop}
    >
      <header className="deck-head">
        <span className="deck-letter">{letter}</span>
        <Art src={d.art} size={44} />
        <div className="deck-title">
          <strong title={d.title}>{d.loading ? 'Loading…' : d.title || 'Empty deck'}</strong>
          <span>{d.error ?? (d.artist || (loaded ? '' : 'Drag a track here, or use the A/B buttons in the library'))}</span>
        </div>
        {loaded && (
          <button className="icon-btn eject" onClick={() => ejectDeck(id)} aria-label={`Eject deck ${letter}`} title="Eject">
            <X size={14} />
          </button>
        )}
        <div className="deck-bpm">
          <span ref={bpm} className="bpm-num">
            —
          </span>
          <span className="bpm-sub">{loaded ? formatPct(d.tempo) : 'BPM'}</span>
        </div>
        <KeyChip k={d.key} />
      </header>

      <Overview id={id} d={d} />
      <div className="deck-times">
        <span ref={elapsed} className="t-elapsed">
          0:00.0
        </span>
        <span className="t-native">{loaded ? `${d.bpm.toFixed(2)} BPM original` : ''}</span>
        <span ref={remain} className="t-remain">
          −0:00.0
        </span>
      </div>

      <div className="deck-body">
        <div className="deck-controls">
          <div className="transport">
            <button
              className="btn-cue"
              disabled={!loaded}
              onPointerDown={() => void cueDown(id)}
              onPointerUp={() => cueUp(id)}
              onPointerLeave={() => cueUp(id)}
              aria-label={`Cue deck ${letter}`}
            >
              Cue
            </button>
            <button className={`btn-play${d.playing ? ' on' : ''}`} disabled={!loaded} onClick={() => void togglePlay(id)} aria-label={d.playing ? `Pause deck ${letter}` : `Play deck ${letter}`}>
              {d.playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
            </button>
          </div>
          <div className="deck-row">
            <button
              className={`pill beat-sync${d.sync ? ' on' : ''}`}
              disabled={!loaded}
              onClick={() => toggleSync(id)}
              aria-pressed={d.sync}
              title={`Beat sync (${id === 0 ? 'B' : 'N'}): lock this track to deck ${id === 0 ? 'B' : 'A'}'s timeline, matching its tempo, beats and bars. Press again to unlock.`}
            >
              <Zap size={12} fill={d.sync ? 'currentColor' : 'none'} /> Beat sync
            </button>
            <button className={`pill${d.keylock ? ' on' : ''}`} disabled={!loaded} onClick={() => toggleKeylock(id)} title="Key lock: change tempo without changing pitch">
              {d.keylock ? <Lock size={12} /> : <LockOpen size={12} />} Key lock
            </button>
          </div>
          <div className="deck-row loops" role="group" aria-label="Auto loop">
            {LOOPS.map((b) => (
              <button key={b} className={`seg${d.loop?.beats === b ? ' on' : ''}`} disabled={!loaded} onClick={() => autoLoop(id, b)} title={`Loop ${b} beat${b > 1 ? 's' : ''}`}>
                {b}
              </button>
            ))}
            <button className="seg" disabled={!d.loop} onClick={() => resizeLoop(id, 0.5)} title="Halve loop">
              ½
            </button>
            <button className="seg" disabled={!d.loop} onClick={() => resizeLoop(id, 2)} title="Double loop">
              ×2
            </button>
            <button className={`seg exit${d.loop ? ' on' : ''}`} disabled={!d.loop} onClick={() => exitLoop(id)} title="Exit loop">
              Exit
            </button>
          </div>
          <div className="deck-row grid-tools" role="group" aria-label="Beatgrid">
            <span className="mini-label">Grid</span>
            <button className="seg" disabled={!loaded} onClick={() => editGrid(id, 'half')} title="Halve BPM">
              ½ BPM
            </button>
            <button className="seg" disabled={!loaded} onClick={() => editGrid(id, 'double')} title="Double BPM">
              ×2
            </button>
            <button className="seg" disabled={!loaded} onClick={() => editGrid(id, 'earlier')} title="Move grid 5 ms earlier">
              ‹
            </button>
            <button className="seg" disabled={!loaded} onClick={() => editGrid(id, 'later')} title="Move grid 5 ms later">
              ›
            </button>
            <button className="seg" disabled={!loaded} onClick={() => editGrid(id, 'bar')} title="Move the bar start to the next beat">
              Bar
            </button>
          </div>
        </div>

        <div className="tempo">
          <button className="range" onClick={() => cycleRange(id)} title="Tempo range">
            ±{Math.round(d.range * 100)}%
          </button>
          <Fader
            label={`Deck ${letter} tempo`}
            className="tempo-fader"
            value={d.tempo}
            min={-d.range}
            max={d.range}
            invert
            detent={0}
            reset={0}
            tone={id === 0 ? 'a' : 'b'}
            format={(v) => formatPct(v, 2)}
            onChange={(v) => setTempo(id, v, true)}
          >
            <span className="tempo-zero" />
          </Fader>
          <div className="nudge">
            <button {...hold(-1)} disabled={!loaded} aria-label="Slow down while held" title="Nudge slower">
              −
            </button>
            <button {...hold(1)} disabled={!loaded} aria-label="Speed up while held" title="Nudge faster">
              +
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
