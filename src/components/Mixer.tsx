import { Headphones, Zap } from 'lucide-react';
import { EQ_MAX, EQ_MIN, getEngine, type MixParam } from '../audio/engine';
import { autoSync, setCueMix, setMaster, setParam, setXfader, toggleCue } from '../state/deckActions';
import { useDecks } from '../state/stores';
import { useMixer, useSettings } from '../state/stores';
import { Fader, Knob, Meter } from './controls';

const db = (v: number) => (v <= EQ_MIN + 0.5 ? 'kill' : `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`);
const pct = (v: number) => `${Math.round(v * 100)}%`;
const filt = (v: number) => (Math.abs(v) < 0.02 ? 'off' : v < 0 ? `low-pass ${Math.round(-v * 100)}%` : `high-pass ${Math.round(v * 100)}%`);

function Strip({ id }: { id: 0 | 1 }) {
  const ch = useMixer((s) => s.ch[id]);
  const cue = useMixer((s) => s.cue[id]);
  const tone = id === 0 ? 'a' : 'b';
  const set = (p: MixParam) => (v: number) => setParam(id, p, v);
  return (
    <div className={`strip strip-${tone}`} aria-label={`Channel ${id ? 'B' : 'A'}`}>
      <Knob label="Trim" value={ch.trim} min={-12} max={12} center={0} onChange={set('trim')} format={db} tone={tone} />
      <Knob label="Filter" value={ch.filter} min={-1} max={1} center={0} onChange={set('filter')} format={filt} tone={tone} />
      <Knob label="High" value={ch.high} min={EQ_MIN} max={EQ_MAX} center={0} onChange={set('high')} format={db} tone={tone} kill />
      <Knob label="Echo" value={ch.echo} min={0} max={1} onChange={set('echo')} format={pct} tone={tone} />
      <Knob label="Mid" value={ch.mid} min={EQ_MIN} max={EQ_MAX} center={0} onChange={set('mid')} format={db} tone={tone} kill />
      <button className={`cue-btn${cue ? ' on' : ''}`} onClick={() => toggleCue(id)} aria-pressed={cue} title="Send to headphones">
        <Headphones size={15} />
      </button>
      <Knob label="Low" value={ch.low} min={EQ_MIN} max={EQ_MAX} center={0} onChange={set('low')} format={db} tone={tone} kill />
      <span />
      <div className="strip-fader">
        <Fader label={`Channel ${id ? 'B' : 'A'} volume`} value={ch.fader} onChange={set('fader')} reset={1} tone={tone} format={pct} />
        <Meter analyser={getEngine().decks[id].analyser} />
      </div>
    </div>
  );
}

export function Mixer() {
  const xfader = useMixer((s) => s.xfader);
  const master = useMixer((s) => s.master);
  const cueMix = useMixer((s) => s.cueMix);
  const cueVolume = useMixer((s) => s.cueVolume);
  const curve = useSettings((s) => s.curve);
  const bothLoaded = useDecks((s) => s.decks.every((d) => d.bpm > 0));
  const synced = useDecks((s) => s.decks.some((d) => d.sync));
  return (
    <section className="mixer" aria-label="Mixer">
      <div className="mixer-strips">
        <Strip id={0} />
        <div className="mixer-center">
          <button
            className={`auto-sync${synced ? ' on' : ''}`}
            disabled={!bothLoaded}
            onClick={autoSync}
            title="Auto Sync (M): match the other deck's tempo to the one you're hearing and line up their beats and bars"
          >
            <Zap size={14} fill={synced ? 'currentColor' : 'none'} />
            Auto sync
          </button>
          <Knob label="Master" value={master} min={0} max={1} reset={0.85} onChange={setMaster} format={pct} />
          <Meter analyser={getEngine().masterAnalyser} className="master-meter" />
          <Knob label="Cue mix" value={cueMix} min={0} max={1} reset={0.25} onChange={(v) => setCueMix(v, cueVolume)} format={(v) => (v < 0.05 ? 'cue only' : v > 0.95 ? 'master only' : `${Math.round(v * 100)}% master`)} size={30} />
          <Knob label="Phones" value={cueVolume} min={0} max={1} reset={0.8} onChange={(v) => setCueMix(cueMix, v)} format={pct} size={30} />
        </div>
        <Strip id={1} />
      </div>
      <div className="xfader-row">
        <span className="xf-label a">A</span>
        <Fader label="Crossfader" orientation="horizontal" className="crossfader" value={xfader} min={-1} max={1} detent={0} reset={0} onChange={setXfader} format={(v) => (Math.abs(v) < 0.02 ? 'centre' : v < 0 ? `${Math.round(-v * 100)}% A` : `${Math.round(v * 100)}% B`)} />
        <span className="xf-label b">B</span>
        <select
          className="curve"
          value={curve}
          aria-label="Crossfader curve"
          onChange={(e) => {
            useSettings.setState({ curve: e.target.value as typeof curve });
            setXfader(xfader);
          }}
        >
          <option value="smooth">Smooth</option>
          <option value="dipless">Blend</option>
          <option value="cut">Scratch</option>
        </select>
      </div>
    </section>
  );
}
