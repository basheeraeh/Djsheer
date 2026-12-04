// The two scrolling waveforms, stacked so their beats can be lined up by eye, with a phase
// strip between them that shows whether the decks are locked.
import { Minus, Plus } from 'lucide-react';
import { useRef, useState, type DragEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { getEngine } from '../audio/engine';
import { beatIndex, phaseOffset } from '../lib/beats';
import { tempoRelation } from '../lib/compat';
import { loadTrack } from '../state/deckActions';
import { useDecks, useSettings } from '../state/stores';
import { DRAG_TYPE } from './bits';
import { fitCanvas, useFrame } from './controls';
import { PALETTE, binned, drawBands } from './wave';

const ZOOMS = [4, 6, 10, 16, 24];
const SEAM = 26;

export function PhaseLanes() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const bpmA = useRef<HTMLSpanElement>(null);
  const bpmB = useRef<HTMLSpanElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const zoom = useSettings((s) => s.waveZoom);
  const titles = useDecks(useShallow((s) => [s.decks[0].title, s.decks[1].title]));
  const [over, setOver] = useState<0 | 1 | null>(null);

  useFrame(() => {
    const c = canvas.current;
    if (!c) return;
    const fit = fitCanvas(c);
    if (!fit) return;
    const { g, w, h } = fit;
    const e = getEngine();
    const t = e.audibleTime();
    const decks = useDecks.getState().decks;
    const laneH = (h - SEAM) / 2;
    g.clearRect(0, 0, w, h);
    const bps = Math.max(10, Math.round(w / zoom));
    const beatsNow: (number | null)[] = [null, null];

    ([0, 1] as const).forEach((id) => {
      const d = decks[id];
      const y = id === 0 ? 0 : laneH + SEAM;
      const deck = e.decks[id];
      if (!d.detail || !deck.buffer) return;
      const pos = deck.position(t);
      const span = zoom * (deck.effectiveRate || 1);
      const t0 = pos - span / 2;
      const t1 = pos + span / 2;
      const x = (time: number) => ((time - t0) / span) * w;

      if (d.loop) {
        g.fillStyle = id === 0 ? 'rgba(255,178,63,0.13)' : 'rgba(95,208,255,0.13)';
        g.fillRect(x(d.loop.start), y, x(d.loop.end) - x(d.loop.start), laneH);
      }
      drawBands(g, binned(d.detail, bps), id, t0, t1, 0, y, w, laneH);
      g.fillStyle = 'rgba(27,23,34,0.42)';
      g.fillRect(0, y, w / 2, laneH);

      if (d.bpm) {
        const bl = 60 / d.bpm;
        const k0 = Math.ceil((t0 - d.firstBeat) / bl);
        const k1 = Math.floor((t1 - d.firstBeat) / bl);
        for (let k = k0; k <= k1; k++) {
          const bx = Math.round(x(d.firstBeat + k * bl)) + 0.5;
          const isBar = (((k - d.downbeat) % 4) + 4) % 4 === 0;
          g.fillStyle = isBar ? 'rgba(237,230,242,0.55)' : 'rgba(237,230,242,0.16)';
          g.fillRect(bx, y, isBar ? 1.5 : 1, isBar ? laneH : 6);
          if (!isBar) g.fillRect(bx, y + laneH - 6, 1, 6);
          const bar = (k - d.downbeat) / 4;
          if (isBar && bar >= 0 && bar % 4 === 0) {
            g.fillStyle = 'rgba(237,230,242,0.6)';
            g.font = '600 9px "Archivo Variable", sans-serif';
            g.fillText(String(bar + 1), bx + 3, y + 10);
          }
        }
        beatsNow[id] = beatIndex({ bpm: d.bpm, firstBeat: d.firstBeat, downbeat: d.downbeat }, pos);
      }

      const marks: [number, string][] = [[d.cue, '#ede6f2']];
      d.hot.forEach((hc) => hc !== null && marks.push([hc, PALETTE[id].line]));
      for (const [mt, col] of marks) {
        if (mt < t0 || mt > t1) continue;
        const mx = x(mt);
        g.fillStyle = col;
        g.beginPath();
        g.moveTo(mx - 4, id === 0 ? y + laneH : y);
        g.lineTo(mx + 4, id === 0 ? y + laneH : y);
        g.lineTo(mx, id === 0 ? y + laneH - 5 : y + 5);
        g.fill();
      }
    });

    // Shared playhead.
    g.fillStyle = '#ede6f2';
    g.fillRect(Math.round(w / 2) - 1, 0, 2, h);

    // Phase strip.
    const sA = e.decks[0];
    const sB = e.decks[1];
    const effA = decks[0].bpm * sA.effectiveRate;
    const effB = decks[1].bpm * sB.effectiveRate;
    if (bpmA.current) bpmA.current.textContent = decks[0].bpm ? effA.toFixed(2) : '—';
    if (bpmB.current) bpmB.current.textContent = decks[1].bpm ? effB.toFixed(2) : '—';
    let text = 'Load both decks to compare beats';
    let state = 'idle';
    let offset = 0;
    if (beatsNow[0] !== null && beatsNow[1] !== null) {
      const rel = tempoRelation(effA, effB);
      const tempoGap = Math.abs(rel.stretch);
      offset = phaseOffset(beatsNow[1] * rel.multiplier, beatsNow[0]);
      if (!sA.playing || !sB.playing) {
        text = tempoGap < 0.0015 ? 'Tempos match' : `Tempo gap ${(tempoGap * 100).toFixed(1)}%`;
        state = tempoGap < 0.0015 ? 'near' : 'idle';
      } else if (tempoGap > 0.0015) {
        text = `Tempo gap ${(tempoGap * 100).toFixed(1)}%: press Sync`;
        state = 'drift';
      } else if (Math.abs(offset) < 0.02) {
        text = 'Beats locked';
        state = 'locked';
      } else {
        text = `B is ${Math.abs(offset * 1000 * (60 / effA)).toFixed(0)} ms ${offset > 0 ? 'behind' : 'ahead'}`;
        state = 'near';
      }
    }
    if (marker.current) marker.current.style.left = `${50 + offset * 100}%`;
    if (status.current && status.current.textContent !== text) status.current.textContent = text;
    if (strip.current && strip.current.dataset.state !== state) strip.current.dataset.state = state;
  });

  const dropProps = (id: 0 | 1) => ({
    onDragOver: (e: DragEvent) => {
      if (e.dataTransfer.types.includes(DRAG_TYPE)) {
        e.preventDefault();
        setOver(id);
      }
    },
    onDragLeave: () => setOver(null),
    onDrop: (e: DragEvent) => {
      setOver(null);
      const uid = e.dataTransfer.getData(DRAG_TYPE);
      if (uid) {
        e.preventDefault();
        void loadTrack(id, uid);
      }
    },
  });

  const zi = ZOOMS.indexOf(zoom);
  const setZoom = (i: number) => useSettings.setState({ waveZoom: ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i))] });

  return (
    <section className="lanes" aria-label="Waveforms">
      <canvas ref={canvas} className="lanes-canvas" />
      <div className={`lane lane-a${over === 0 ? ' drop' : ''}`} {...dropProps(0)}>
        <span className="lane-tag">A</span>
        {!titles[0] && <span className="lane-empty">Drag a track here</span>}
      </div>
      <div ref={strip} className="seam" data-state="idle" style={{ height: SEAM }}>
        <span className="seam-bpm" ref={bpmA} />
        <div className="phase" aria-hidden="true">
          <span className="phase-tick" />
          <span className="phase-marker" ref={marker} />
        </div>
        <span className="seam-status" ref={status} role="status" />
        <span className="seam-bpm right" ref={bpmB} />
      </div>
      <div className={`lane lane-b${over === 1 ? ' drop' : ''}`} {...dropProps(1)}>
        <span className="lane-tag">B</span>
        {!titles[1] && <span className="lane-empty">Drag a track here</span>}
      </div>
      <div className="lane-zoom">
        <button className="icon-btn" onClick={() => setZoom(zi + 1)} aria-label="Zoom out" title="Zoom out">
          <Minus size={14} />
        </button>
        <button className="icon-btn" onClick={() => setZoom(zi - 1)} aria-label="Zoom in" title="Zoom in">
          <Plus size={14} />
        </button>
      </div>
    </section>
  );
}
