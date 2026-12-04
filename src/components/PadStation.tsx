// A 4×4 performance pad grid laid out like a groove-box (mode buttons down the side, as on
// Maschine/MPC). Top two rows drive deck A, bottom two deck B; Sampler uses all 16.
import { useState, type DragEvent } from 'react';
import { getEngine } from '../audio/engine';
import { formatTime } from '../lib/format';
import { beatJump, fx, hotCue, rollEnd, rollStart, setParamSampler, type FxKind } from '../state/deckActions';
import { assignSample, resetSample, samplePadDown, samplePadUp } from '../state/sampler';
import { useDecks, useMixer, usePads, useSettings, type NoteRepeat, type PadMode, type PadQuantize } from '../state/stores';
import { Knob } from './controls';

export const PAD_KEYS = ['1', '2', '3', '4', 'q', 'w', 'e', 'r', 'a', 's', 'd', 'f', 'z', 'x', 'c', 'v'];

const MODES: { id: PadMode; label: string; hint: string }[] = [
  { id: 'cues', label: 'Hot cues', hint: 'Tap an empty pad to save a cue, tap again to jump. Right-click clears.' },
  { id: 'rolls', label: 'Rolls', hint: 'Hold to loop-roll; on release the track carries on where it would have been.' },
  { id: 'jump', label: 'Beat jump', hint: 'Jump backwards or forwards in beats, staying on the grid.' },
  { id: 'fx', label: 'Beat FX', hint: 'Hold for the effect, release to drop back in. Brake stops the deck.' },
  { id: 'sampler', label: 'Sampler', hint: 'Drop an audio file on a pad to load your own sound. Right-click restores the kit sound.' },
];

const ROLLS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8];
const ROLL_LABEL = ['1/16', '1/8', '1/4', '1/2', '1', '2', '4', '8'];
const JUMPS = [-16, -8, -4, -1, 1, 4, 8, 16];
const FX: { kind: FxKind; label: string }[] = [
  { kind: 'echo', label: 'Echo out' },
  { kind: 'reverb', label: 'Reverb' },
  { kind: 'gate8', label: 'Gate 1/8' },
  { kind: 'gate16', label: 'Gate 1/16' },
  { kind: 'hpwash', label: 'HP wash' },
  { kind: 'lpwash', label: 'LP wash' },
  { kind: 'killlow', label: 'Kill low' },
  { kind: 'brake', label: 'Brake' },
];

const heldMode = new Map<number, PadMode>();
const heldRolls: [number[], number[]] = [[], []];

function light(i: number, on: boolean) {
  usePads.setState((s) => ({ lit: { ...s.lit, [i]: on } }));
}

export function padDown(i: number, shift = false) {
  if (heldMode.has(i)) return;
  const mode = usePads.getState().mode;
  heldMode.set(i, mode);
  light(i, true);
  void getEngine().resume();
  const deck = (i < 8 ? 0 : 1) as 0 | 1;
  const j = i % 8;
  switch (mode) {
    case 'cues':
      return hotCue(deck, j, shift);
    case 'rolls':
      heldRolls[deck].push(j);
      return rollStart(deck, ROLLS[j]);
    case 'jump':
      return beatJump(deck, JUMPS[j]);
    case 'fx':
      return fx(deck, FX[j].kind, true);
    case 'sampler':
      return void samplePadDown(i);
  }
}

export function padUp(i: number) {
  const mode = heldMode.get(i);
  if (!mode) return;
  heldMode.delete(i);
  light(i, false);
  const deck = (i < 8 ? 0 : 1) as 0 | 1;
  const j = i % 8;
  if (mode === 'rolls') {
    heldRolls[deck] = heldRolls[deck].filter((x) => x !== j);
    const still = heldRolls[deck].at(-1);
    if (still === undefined) rollEnd(deck);
    else rollStart(deck, ROLLS[still]);
  } else if (mode === 'fx') {
    fx(deck, FX[j].kind, false);
  } else if (mode === 'sampler') {
    samplePadUp(i);
  }
}

export function cycleMode(dir: 1 | -1) {
  const ids = MODES.map((m) => m.id);
  const i = ids.indexOf(usePads.getState().mode);
  usePads.setState({ mode: ids[(i + dir + ids.length) % ids.length] });
}

export function PadStation() {
  const mode = usePads((s) => s.mode);
  const lit = usePads((s) => s.lit);
  const slots = usePads((s) => s.slots);
  const repeat = usePads((s) => s.repeat);
  const quantize = useSettings((s) => s.padQuantize);
  const samplerVolume = useMixer((s) => s.samplerVolume);
  const hotA = useDecks((s) => s.decks[0].hot);
  const hotB = useDecks((s) => s.decks[1].hot);
  const loadedA = useDecks((s) => !!s.decks[0].duration);
  const loadedB = useDecks((s) => !!s.decks[1].duration);
  const [dropOn, setDropOn] = useState<number | null>(null);
  const info = MODES.find((m) => m.id === mode)!;

  const pad = (i: number) => {
    const deck = i < 8 ? 0 : 1;
    const j = i % 8;
    let label = '';
    let sub = '';
    let filled = false;
    let disabled = false;
    if (mode === 'cues') {
      const hc = (deck === 0 ? hotA : hotB)[j];
      label = `${deck ? 'B' : 'A'}${j + 1}`;
      sub = hc !== null ? formatTime(hc, true) : 'Empty';
      filled = hc !== null;
      disabled = deck === 0 ? !loadedA : !loadedB;
    } else if (mode === 'rolls') {
      label = ROLL_LABEL[j];
      sub = ROLLS[j] <= 1 ? 'beat' : 'beats';
      disabled = deck === 0 ? !loadedA : !loadedB;
    } else if (mode === 'jump') {
      label = `${JUMPS[j] > 0 ? '+' : '−'}${Math.abs(JUMPS[j])}`;
      sub = 'beats';
      disabled = deck === 0 ? !loadedA : !loadedB;
    } else if (mode === 'fx') {
      label = FX[j].label;
      sub = `Deck ${deck ? 'B' : 'A'}`;
      disabled = deck === 0 ? !loadedA : !loadedB;
    } else {
      const s = slots[i];
      label = s?.name ?? '…';
      sub = s?.user ? 'Your sample' : '';
      filled = true;
    }
    const sampler = mode === 'sampler';
    const style = sampler && slots[i] ? { ['--h' as string]: slots[i].hue } : undefined;
    const dropProps = sampler
      ? {
          onDragOver: (e: DragEvent) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setDropOn(i);
            }
          },
          onDragLeave: () => setDropOn(null),
          onDrop: (e: DragEvent) => {
            setDropOn(null);
            const f = e.dataTransfer.files[0];
            if (f) {
              e.preventDefault();
              void assignSample(i, f);
            }
          },
        }
      : {};
    return (
      <button
        key={i}
        className={`pad ${sampler ? 'pad-s' : deck ? 'pad-b' : 'pad-a'}${filled ? ' filled' : ''}${lit[i] ? ' lit' : ''}${dropOn === i ? ' drop' : ''}`}
        style={style}
        disabled={disabled}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          padDown(i, e.shiftKey);
        }}
        onPointerUp={() => padUp(i)}
        onPointerCancel={() => padUp(i)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (mode === 'cues') hotCue(deck as 0 | 1, j, true);
          if (sampler && slots[i]?.user) void resetSample(i);
        }}
        aria-label={`${label} ${sub}`.trim()}
        {...dropProps}
      >
        <span className="pad-key">{PAD_KEYS[i].toUpperCase()}</span>
        <span className="pad-label">{label}</span>
        <span className="pad-sub">{sub}</span>
      </button>
    );
  };

  return (
    <section className="pads panel" aria-label="Performance pads">
      <header className="pads-head">
        <h2>Pads</h2>
        {mode === 'sampler' ? (
          <div className="pads-opts">
            <label>
              Repeat
              <select value={repeat} onChange={(e) => usePads.setState({ repeat: e.target.value as NoteRepeat })}>
                <option value="off">Off</option>
                <option value="1/4">1/4</option>
                <option value="1/8">1/8</option>
                <option value="1/16">1/16</option>
                <option value="1/32">1/32</option>
              </select>
            </label>
            <label>
              Quantize
              <select value={quantize} onChange={(e) => useSettings.setState({ padQuantize: e.target.value as PadQuantize })}>
                <option value="off">Off</option>
                <option value="1/16">1/16</option>
                <option value="1/8">1/8</option>
                <option value="1/4">1/4</option>
              </select>
            </label>
            <Knob label="Level" value={samplerVolume} min={0} max={1} reset={0.8} onChange={setParamSampler} size={26} format={(v) => `${Math.round(v * 100)}%`} />
          </div>
        ) : (
          <span className="pads-split">
            <span className="dot a" /> Deck A on top <span className="dot b" /> Deck B below
          </span>
        )}
      </header>
      <div className="pads-body">
        <div className="pad-modes" role="radiogroup" aria-label="Pad mode">
          {MODES.map((m) => (
            <button key={m.id} role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'on' : ''} onClick={() => usePads.setState({ mode: m.id })} title={m.hint}>
              {m.label}
            </button>
          ))}
        </div>
        <div className={`pad-grid mode-${mode}`}>{Array.from({ length: 16 }, (_, i) => pad(i))}</div>
      </div>
      <p className="pad-hint">{info.hint}</p>
    </section>
  );
}
