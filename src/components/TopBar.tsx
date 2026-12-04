import { Circle, Keyboard, Settings, Square } from 'lucide-react';
import { useRef } from 'react';
import { getEngine } from '../audio/engine';
import { IS_DESKTOP } from '../lib/desktop';
import { formatTime } from '../lib/format';
import { setAutomix } from '../state/automix';
import { masterBpm, masterDeck } from '../state/deckActions';
import { connectSpotify } from '../state/libraryActions';
import { toast, useMix, useSpotify, useUi } from '../state/stores';
import { useFrame } from './controls';

async function toggleRecording() {
  const e = getEngine();
  if (e.recording) {
    const blob = await e.stopRecording();
    useUi.setState({ recording: false });
    if (!blob || !blob.size) return toast('Nothing was recorded.', 'error');
    const ext = blob.type.includes('ogg') ? 'ogg' : blob.type.includes('mp4') ? 'm4a' : 'webm';
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `djsheer-mix-${stamp}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    toast(IS_DESKTOP ? 'Recording ready. Choose where to save it.' : 'Recording saved to your downloads.');
  } else {
    await e.resume();
    e.startRecording();
    useUi.setState({ recording: true, recordStarted: Date.now() });
  }
}

export function TopBar() {
  const automix = useMix((s) => s.automix);
  const recording = useUi((s) => s.recording);
  const started = useUi((s) => s.recordStarted);
  const sp = useSpotify((s) => s);
  const bpm = useRef<HTMLSpanElement>(null);
  const deck = useRef<HTMLSpanElement>(null);
  const rec = useRef<HTMLSpanElement>(null);

  useFrame(() => {
    const b = masterBpm();
    const m = masterDeck();
    if (bpm.current) bpm.current.textContent = b ? b.toFixed(1) : '—';
    if (deck.current) deck.current.textContent = m === null ? 'No deck playing' : `Deck ${m ? 'B' : 'A'} leads`;
    if (rec.current && recording) rec.current.textContent = formatTime((Date.now() - started) / 1000);
  });

  return (
    <header className="topbar">
      <div className="brand" aria-label="Djsheer">
        <span className="brand-mark" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </span>
        djsheer
      </div>
      <div className="master-tempo" title="Tempo of the deck you hear most">
        <span ref={bpm} className="num">
          —
        </span>
        <small>BPM</small>
        <span ref={deck} className="master-deck" />
      </div>
      <div className="topbar-actions">
        <button className={`btn${automix ? ' on-live' : ''}`} onClick={() => setAutomix(!automix)} aria-pressed={automix}>
          <span className={`live-dot${automix ? ' on' : ''}`} aria-hidden="true" />
          Auto Mix
        </button>
        <button className={`btn${recording ? ' rec-on' : ''}`} onClick={() => void toggleRecording()} aria-pressed={recording}>
          {recording ? <Square size={12} fill="currentColor" /> : <Circle size={12} fill="currentColor" className="rec-icon" />}
          {recording ? <span ref={rec} className="num">0:00</span> : 'Record'}
        </button>
        {sp.status === 'connected' && sp.user ? (
          <span className="sp-user" title="Connected to Spotify">
            {sp.user.images?.[0]?.url ? <img src={sp.user.images[0].url} alt="" width={22} height={22} /> : <span className="sp-initial">{(sp.user.display_name ?? '?')[0]}</span>}
            {sp.user.display_name}
          </span>
        ) : (
          <button className="btn spotify" onClick={() => void connectSpotify()} disabled={sp.status === 'connecting'}>
            {sp.status === 'connecting' ? 'Connecting…' : 'Connect Spotify'}
          </button>
        )}
        <button className="icon-btn" onClick={() => useUi.setState({ helpOpen: true })} aria-label="Keyboard shortcuts" title="Keyboard shortcuts">
          <Keyboard size={17} />
        </button>
        <button className="icon-btn" onClick={() => useUi.setState({ settingsOpen: true })} aria-label="Settings" title="Settings">
          <Settings size={17} />
        </button>
      </div>
    </header>
  );
}
