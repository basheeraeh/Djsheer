import { Copy, X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { getEngine, type CueMode } from '../audio/engine';
import { IS_DESKTOP } from '../lib/desktop';
import { getClientId, redirectUri, setClientId } from '../spotify/auth';
import { connectSpotify, disconnectSpotify, reconnectFolders } from '../state/libraryActions';
import { toast, useSettings, useSpotify, useUi } from '../state/stores';

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    // Esc and backdrop clicks close through state; the native close event isn't used, because
    // the effect cleanup above also fires it (twice under StrictMode) and would shut the dialog.
    <dialog
      ref={ref}
      className="modal"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
      </header>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true" />
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

function HeadphoneSettings() {
  const mode = useSettings((s) => s.cueMode);
  const device = useSettings((s) => s.cueDevice);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const canChoose = getEngine().canChooseOutput;
  useEffect(() => {
    navigator.mediaDevices
      ?.enumerateDevices()
      .then((d) => setOutputs(d.filter((x) => x.kind === 'audiooutput' && x.deviceId !== 'default')))
      .catch(() => setOutputs([]));
  }, []);
  const apply = async (m: CueMode, id = device) => {
    useSettings.setState({ cueMode: m, cueDevice: id });
    try {
      await getEngine().setCueRouting(m, id);
    } catch {
      toast('That output could not be opened. Pick another one.', 'error');
    }
  };
  return (
    <>
      <div className="radio-list" role="radiogroup" aria-label="Headphone cue">
        <label>
          <input type="radio" checked={mode === 'off'} onChange={() => void apply('off')} /> Off
          <small>Your speakers play the master mix only.</small>
        </label>
        <label>
          <input type="radio" checked={mode === 'split'} onChange={() => void apply('split')} /> Split left / right
          <small>Master in the left ear, cue in the right. Use a headphone splitter cable.</small>
        </label>
        <label className={canChoose ? '' : 'disabled'}>
          <input type="radio" disabled={!canChoose} checked={mode === 'device'} onChange={() => void apply('device', device || outputs[0]?.deviceId || '')} /> Second output
          <small>{canChoose ? 'Send the cue to another sound card, such as USB headphones.' : 'Your browser can’t choose outputs. Try Chrome or Edge.'}</small>
        </label>
      </div>
      {mode === 'device' && (
        <select className="field" value={device} onChange={(e) => void apply('device', e.target.value)} aria-label="Headphone output">
          {outputs.map((o, i) => (
            <option key={o.deviceId} value={o.deviceId}>
              {o.label || `Output ${i + 1}`}
            </option>
          ))}
        </select>
      )}
    </>
  );
}

export function SettingsDialog() {
  const s = useSettings();
  const sp = useSpotify((x) => x.status);
  const [clientId, setId] = useState(getClientId());
  const close = () => useUi.setState({ settingsOpen: false });
  const copy = async () => {
    await navigator.clipboard.writeText(redirectUri());
    toast('Redirect URI copied.');
  };
  return (
    <Modal title="Settings" onClose={close}>
      <section className="set-sec">
        <h3>Spotify</h3>
        <ol className="steps">
          <li>
            Open the{' '}
            <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noreferrer">
              Spotify developer dashboard
            </a>{' '}
            and create an app (tick Web API and Web Playback SDK).
          </li>
          <li>
            Add this redirect URI to the app:
            <span className="copy-row">
              <code>{redirectUri()}</code>
              <button className="icon-btn" onClick={() => void copy()} aria-label="Copy redirect URI">
                <Copy size={14} />
              </button>
            </span>
          </li>
          <li>Paste the app’s Client ID here, then connect.</li>
        </ol>
        <div className="field-row">
          <input className="field" value={clientId} placeholder="Client ID" onChange={(e) => setId(e.target.value)} aria-label="Spotify Client ID" spellCheck={false} />
          {sp === 'connected' ? (
            <button className="btn" onClick={disconnectSpotify}>
              Disconnect
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={!clientId.trim()}
              onClick={() => {
                setClientId(clientId);
                void connectSpotify();
              }}
            >
              Connect
            </button>
          )}
        </div>
        <p className="fine">
          Spotify’s rules don’t allow its streams to be mixed, so the decks play your own audio files. Spotify supplies playlists, track matching, previews and saving
          sorted playlists. Previews need Spotify Premium
          {IS_DESKTOP ? ' and play through the Spotify app on this computer or your phone.' : '.'}
        </p>
      </section>

      <section className="set-sec">
        <h3>YouTube</h3>
        <p className="fine">
          Tracks you only have on Spotify can play on YouTube{IS_DESKTOP ? ', in a YouTube window inside Djsheer' : ''}. With your own free YouTube API
          key, Djsheer goes straight to the best-matching video. Without one, it opens YouTube’s search for the track.
        </p>
        <ol className="steps">
          <li>
            Open{' '}
            <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noreferrer">
              YouTube Data API v3
            </a>{' '}
            in Google Cloud, pick or create a project, and click Enable.
          </li>
          <li>
            In{' '}
            <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">
              Credentials
            </a>
            , choose Create credentials, then API key.
          </li>
          <li>Paste the key here. It stays on this computer.</li>
        </ol>
        <div className="field-row">
          <input
            className="field"
            value={s.youtubeKey}
            placeholder="YouTube API key"
            onChange={(e) => useSettings.setState({ youtubeKey: e.target.value.trim() })}
            aria-label="YouTube API key"
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <p className="fine">
          Each new track uses about 1% of the free daily quota; tracks you’ve played before cost nothing. YouTube’s audio stays on YouTube, so it can’t go
          through the decks, EQ or sync{IS_DESKTOP ? '. Starting a deck pauses it' : ''}.
        </p>
      </section>

      <section className="set-sec">
        <h3>Track data</h3>
        <Toggle
          label="Look up BPM and key for Spotify tracks"
          hint="Sends Spotify track IDs to ReccoBeats, a free public service, so Spotify-only tracks can be sorted. Your files are always analysed on this computer."
          checked={s.reccobeats}
          onChange={(v) => useSettings.setState({ reccobeats: v })}
        />
        <Toggle
          label="Recognise track names"
          hint="Tidies names like “Song (Official Video) [4K]” from YouTube downloads and looks up the official title and artist in Spotify (when connected) or Apple’s free iTunes search. Only names are sent."
          checked={s.autoRecognize}
          onChange={(v) => useSettings.setState({ autoRecognize: v })}
        />
        <Toggle label="Auto gain" hint="Level each track as it loads so volumes match." checked={s.autoGain} onChange={(v) => useSettings.setState({ autoGain: v })} />
        <Toggle label="Quantize" hint="Snap cues, loops and jumps to the beatgrid." checked={s.quantize} onChange={(v) => useSettings.setState({ quantize: v })} />
        <button className="btn" onClick={() => void reconnectFolders()}>
          Reconnect music folders
        </button>
      </section>

      <section className="set-sec">
        <h3>Headphones</h3>
        <HeadphoneSettings />
      </section>

      <section className="set-sec">
        <h3>Auto Mix</h3>
        <label className="field-label">
          Transition length
          <select className="field" value={String(s.transitionBars)} onChange={(e) => useSettings.setState({ transitionBars: e.target.value === 'auto' ? 'auto' : (Number(e.target.value) as 8 | 16 | 32) })}>
            <option value="auto">Automatic (longer when tracks blend well)</option>
            <option value="8">8 bars</option>
            <option value="16">16 bars</option>
            <option value="32">32 bars</option>
          </select>
        </label>
        <Toggle label="Return to original tempo" hint="After each transition, ease the new track back to its own BPM over 8 bars." checked={s.glide} onChange={(v) => useSettings.setState({ glide: v })} />
      </section>
    </Modal>
  );
}

// Each row: key groups (shown separated by a slash) and what they do.
const SHORTCUTS: [string[][], string][] = [
  [[['1', '2', '3', '4'], ['Q', 'W', 'E', 'R']], 'Pads, deck A half'],
  [[['A', 'S', 'D', 'F'], ['Z', 'X', 'C', 'V']], 'Pads, deck B half (all 16 in Sampler)'],
  [[['`']], 'Next pad mode (Shift for previous)'],
  [[['T'], ['Y']], 'Cue deck A / B (hold to preview)'],
  [[['G'], ['H']], 'Play or pause deck A / B'],
  [[['B'], ['N']], 'Beat sync deck A / B to the other deck'],
  [[['M']], 'Auto Sync: match tempo, beats and bars'],
  [[['←', '→']], 'Move the crossfader (Shift for fine steps)'],
  [[['?']], 'Show this list'],
];

export function HelpDialog() {
  return (
    <Modal title="Keyboard shortcuts" onClose={() => useUi.setState({ helpOpen: false })}>
      <dl className="shortcuts">
        {SHORTCUTS.map(([groups, what]) => (
          <div key={what}>
            <dt>
              {groups.map((keys, g) => (
                <span key={g} className="key-group">
                  {g > 0 && <span className="key-sep">/</span>}
                  {keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </span>
              ))}
            </dt>
            <dd>{what}</dd>
          </div>
        ))}
      </dl>
      <p className="fine">Shift-click a hot cue pad (or right-click it) to clear it. Double-click any knob or fader to reset it.</p>
    </Modal>
  );
}

export function Toast() {
  const t = useUi((s) => s.toast);
  const ref = useRef<HTMLDivElement>(null);
  // Shown as a popover so it sits in the top layer, above an open dialog.
  useEffect(() => {
    try {
      ref.current?.showPopover();
    } catch {
      /* already showing, or popovers unsupported: it still renders in place */
    }
  }, [t?.id]);
  if (!t) return null;
  return (
    <div ref={ref} popover="manual" className={`toast ${t.tone}`} role={t.tone === 'error' ? 'alert' : 'status'} key={t.id}>
      {t.text}
      <button className="icon-btn" onClick={() => useUi.setState({ toast: null })} aria-label="Dismiss">
        <X size={14} />
      </button>
    </div>
  );
}
