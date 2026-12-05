// Right-hand panel: what to play next, the tempo to sync at, set ordering, and the Auto Mix queue.
import { ArrowUpRight, ChevronDown, ChevronUp, ListPlus, Play, Square, X } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { scoreTransition, suggestNext, type SortMode, type Transition } from '../lib/compat';
import { formatPct, formatTime } from '../lib/format';
import { bestTempos, meetPoint, stretchTo, tempoHistogram, MAX_STRETCH } from '../lib/tempoPlan';
import { buildOrder, enqueue, moveInQueue, planProgress, removeFromQueue, saveOrderToSpotify, setAutomix } from '../state/automix';
import { loadTrack, setTempo } from '../state/deckActions';
import { useDecks, useLibrary, useMix, useSpotify, useUi, type Panel } from '../state/stores';
import { getView, useAllKnownTracks, useSourceTracks, type ViewTrack } from '../state/views';
import { Art, KeyChip, VerdictTag } from './bits';
import { loadToFreeDeck, playFromYouTube, previewOnSpotify, YouTubeButton } from './Library';

const TABS: { id: Panel; label: string }[] = [
  { id: 'suggest', label: 'Next up' },
  { id: 'tempo', label: 'Tempo' },
  { id: 'set', label: 'Set order' },
  { id: 'queue', label: 'Auto Mix' },
];

function Why({ t }: { t: Transition }) {
  const parts: string[] = [];
  if (t.tempo) {
    const s = t.tempo.stretch;
    const m = t.tempo.multiplier;
    const time = m === 1 ? '' : m === 2 ? 'double time' : 'half time';
    if (Math.abs(s) < 0.005) parts.push(time ? `Mixes in ${time}` : 'Same tempo');
    else parts.push(`Tempo ${formatPct(s)}${time ? ` (${time})` : ''}`);
  }
  if (t.key) parts.push(t.key.semitoneShift ? `${t.key.label} after the tempo change` : t.key.label);
  if (t.energyDelta !== undefined && Math.abs(t.energyDelta) > 0.12) parts.push(t.energyDelta > 0 ? 'Lifts the energy' : 'Calms it down');
  if (t.missing) parts.push('Tempo or key unknown');
  return <span className="why">{parts.join(', ')}</span>;
}

/** The reference track for suggestions: the louder playing deck, else the selected row. */
function useReference(): ViewTrack | undefined {
  const decks = useDecks((s) => s.decks);
  const selected = useLibrary((s) => s.selected);
  useLibrary((s) => s.locals); // re-evaluate when analysis lands
  const playingId = ([0, 1] as const).find((i) => decks[i].playing && decks[i].uid);
  const loadedId = ([0, 1] as const).find((i) => decks[i].uid);
  const id = playingId ?? loadedId;
  if (id !== undefined) {
    const d = decks[id];
    const v = getView(d.uid!);
    if (v) return { ...v, bpm: d.bpm * (1 + d.tempo), key: d.key, energy: d.energy };
  }
  return selected ? getView(selected) : undefined;
}

function TrackLine({ t, right, actions }: { t: ViewTrack; right?: ReactNode; actions?: boolean }) {
  const previewUri = useSpotify((s) => (s.preview.paused ? null : s.preview.playingUri));
  return (
    <div
      className={`tline${t.playable ? '' : ' dim'}`}
      onDoubleClick={() => (t.playable ? loadToFreeDeck(t.uid) : t.spotifyUri && playFromYouTube(t))}
    >
      <Art src={t.art} size={30} />
      <span className="tline-text">
        <strong>{t.title}</strong>
        <small>
          {t.artist}
          {!t.playable && t.spotifyId && <em className="only-spotify">Spotify only</em>}
        </small>
      </span>
      {right}
      {actions && (
        <span className="tline-act">
          {t.playable ? (
            <>
              <button className="load a" onClick={() => void loadTrack(0, t.uid)} title="Load on deck A">
                A
              </button>
              <button className="load b" onClick={() => void loadTrack(1, t.uid)} title="Load on deck B">
                B
              </button>
              <button className="icon-btn" onClick={() => enqueue([t.uid])} title="Add to Auto Mix queue" aria-label="Add to Auto Mix queue">
                <ListPlus size={14} />
              </button>
            </>
          ) : (
            t.spotifyUri && (
              <>
                <YouTubeButton t={t} compact />
                <button className="icon-btn" onClick={() => void previewOnSpotify(t)} title="Preview on Spotify" aria-label="Preview on Spotify">
                  {previewUri === t.spotifyUri ? <Square size={12} fill="currentColor" /> : <Play size={13} />}
                </button>
              </>
            )
          )}
        </span>
      )}
    </div>
  );
}

function Suggestions() {
  const source = useLibrary((s) => s.source);
  const [everywhere, setEverywhere] = useState(true);
  const fromSource = useSourceTracks(source);
  const fromAll = useAllKnownTracks(everywhere);
  const pool = everywhere ? fromAll : fromSource;
  const ref = useReference();
  const [onlyReady, setOnlyReady] = useState(false);
  const list = useMemo(() => {
    if (!ref) return [];
    // The same song can be listed twice (its file and its Spotify entry); never suggest it after itself.
    const self = new Set([ref.uid, ref.localKey && `l:${ref.localKey}`, ref.spotifyId && `s:${ref.spotifyId}`]);
    const candidates = pool.filter((p) => !self.has(p.uid) && !(ref.localKey && p.localKey === ref.localKey) && (!onlyReady || p.playable));
    return suggestNext(ref, candidates, {}, 40);
  }, [ref?.uid, ref?.bpm, ref?.key?.pc, ref?.key?.mode, pool, onlyReady]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ref) return <p className="empty">Load or select a track and the best follow-ups from your music show up here, ranked by tempo, key and energy. Press Auto sync in the mixer to beat match the two decks.</p>;
  return (
    <>
      <div className="ref">
        <span className="ref-label">Mixing out of</span>
        <TrackLine t={ref} right={<KeyChip k={ref.key} size="sm" />} />
        <div className="ref-opts">
          <label className="check">
            <input type="checkbox" checked={everywhere} onChange={(e) => setEverywhere(e.target.checked)} /> All my music
          </label>
          <label className="check">
            <input type="checkbox" checked={onlyReady} onChange={(e) => setOnlyReady(e.target.checked)} /> Only tracks I can mix now
          </label>
        </div>
      </div>
      <div className="scroll">
        {list.map(({ track, t }) => (
          <div key={track.uid} className="sugg">
            <TrackLine
              t={track}
              actions
              right={
                <span className="sugg-meta">
                  <span className="num">{track.bpm ? track.bpm.toFixed(1) : '—'}</span>
                  <KeyChip k={track.key} size="sm" />
                </span>
              }
            />
            <div className="sugg-why">
              <span className="score" style={{ ['--k' as string]: t.score }} aria-label={`Match ${Math.round(t.score * 100)}%`} />
              <VerdictTag verdict={t.verdict} />
              <Why t={t} />
            </div>
          </div>
        ))}
        {!list.length && <p className="empty">{everywhere ? 'No other tracks yet. Add a music folder to get suggestions.' : 'No other tracks in this source yet.'}</p>}
      </div>
    </>
  );
}

// ---------- Tempo tab: the recommended BPM to sync at ----------

function semisNote(s: number) {
  const r = Math.round(s * 10) / 10;
  return Math.abs(r) < 0.3 ? 'pitch unchanged' : `pitch ${r > 0 ? '+' : '−'}${Math.abs(r).toFixed(1)} st without key lock`;
}

function setDeckBpm(id: 0 | 1, target: number) {
  const d = useDecks.getState().decks[id];
  if (!d.bpm) return;
  const { stretch } = stretchTo(target, d.bpm);
  const range = [0.08, 0.16, 0.5].find((r) => Math.abs(stretch) <= r) ?? 0.5;
  if (range > d.range) useDecks.setState((s) => {
    const decks = [...s.decks] as typeof s.decks;
    decks[id] = { ...decks[id], range };
    return { decks };
  });
  setTempo(id, stretch);
}

function TempoTab() {
  const decks = useDecks((s) => s.decks);
  const source = useLibrary((s) => s.source);
  const pool = useSourceTracks(source);
  const [open, setOpen] = useState<number | null>(0);
  const A = decks[0];
  const B = decks[1];
  const bpms = useMemo(() => pool.map((t) => t.bpm).filter((b): b is number => !!b), [pool]);
  const targets = useMemo(() => bestTempos(bpms), [bpms]);
  const hist = useMemo(() => tempoHistogram(bpms), [bpms]);
  const maxBin = Math.max(1, ...hist.map((h) => h.count));
  const meet = A.bpm && B.bpm ? meetPoint(A.bpm, B.bpm) : null;
  const both = (bpm: number) => {
    if (A.bpm) setDeckBpm(0, bpm);
    if (B.bpm) setDeckBpm(1, bpm);
  };

  return (
    <div className="scroll tempo-tab">
      <section className="block">
        <h4>Sync these two decks at</h4>
        {meet ? (
          <>
            <div className="meet">
              <span className="meet-bpm num">{meet.bpm.toFixed(1)}</span>
              <span className="meet-unit">BPM</span>
            </div>
            <ul className="meet-list">
              <li>
                <span className="dot a" /> {A.title}: {A.bpm.toFixed(1)} → {formatPct(meet.aStretch)}, {semisNote(meet.aSemis)}
              </li>
              <li>
                <span className="dot b" /> {B.title}: {B.bpm.toFixed(1)} → {formatPct(meet.bStretch)}, {semisNote(meet.bSemis)}
              </li>
            </ul>
            <p className="hint">Meeting in the middle splits the change between both tracks, so neither sounds stretched.</p>
            <div className="btn-row">
              <button className="btn primary" onClick={() => both(meet.bpm)}>
                Set both to {meet.bpm.toFixed(1)}
              </button>
              <button className="btn" onClick={() => setDeckBpm(1, A.bpm * (1 + A.tempo))}>
                Match B to A
              </button>
              <button className="btn" onClick={() => setDeckBpm(0, B.bpm * (1 + B.tempo))}>
                Match A to B
              </button>
            </div>
          </>
        ) : (
          <p className="empty small">Load a track on both decks to get a meeting tempo.</p>
        )}
      </section>

      <section className="block">
        <h4>Best tempos for this playlist</h4>
        {targets.length ? (
          targets.map((tg, i) => {
            const fitting = pool
              .filter((t) => t.bpm && Math.abs(stretchTo(tg.bpm, t.bpm).stretch) <= MAX_STRETCH)
              .map((t) => ({ t, s: stretchTo(tg.bpm, t.bpm!) }))
              .sort((a, b) => Math.abs(a.s.stretch) - Math.abs(b.s.stretch));
            return (
              <div key={tg.bpm} className={`target${i === 0 ? ' top' : ''}`}>
                <button className="target-head" onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                  <span className="target-bpm num">{tg.bpm.toFixed(1)}</span>
                  <span className="target-fit">
                    {tg.fits} of {bpms.length} tracks within ±{MAX_STRETCH * 100}%
                    <span className="fit-bar">
                      <span style={{ width: `${(tg.fits / bpms.length) * 100}%` }} />
                    </span>
                  </span>
                  {open === i ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
                {open === i && (
                  <div className="target-body">
                    <button className="btn" onClick={() => both(tg.bpm)} disabled={!A.bpm && !B.bpm}>
                      Set loaded decks to {tg.bpm.toFixed(1)}
                    </button>
                    {fitting.map(({ t, s }) => (
                      <div key={t.uid} className="fit-row">
                        <span className="fit-title">{t.title}</span>
                        <span className="num">{t.bpm!.toFixed(1)}</span>
                        <span className={`num stretch${Math.abs(s.stretch) < 0.02 ? ' easy' : ''}`}>
                          {formatPct(s.stretch)}
                          {s.multiplier !== 1 ? (s.multiplier === 2 ? ' ×2' : ' ½') : ''}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        ) : (
          <p className="empty small">Tempos appear once this playlist has BPM data (from your files or ReccoBeats).</p>
        )}
      </section>

      {bpms.length > 0 && (
        <section className="block">
          <h4>Tempo spread</h4>
          <div className="hist" role="img" aria-label="How many tracks sit at each tempo, half and double time folded together">
            {hist.map((h) => (
              <span
                key={h.from}
                className={`hist-bar${targets[0] && Math.abs(h.from + 1 - targets[0].bpm) < 2.5 ? ' hot' : ''}`}
                style={{ height: `${(h.count / maxBin) * 100}%` }}
                title={`${h.from}–${h.from + 2} BPM: ${h.count}`}
              />
            ))}
          </div>
          <div className="hist-axis">
            <span>80</span>
            <span>100</span>
            <span>120</span>
            <span>140</span>
            <span>160</span>
          </div>
        </section>
      )}
    </div>
  );
}

// ---------- Set order ----------

const MODES: { id: SortMode; label: string; hint: string }[] = [
  { id: 'flow', label: 'Smooth flow', hint: 'Every transition as seamless as possible.' },
  { id: 'build', label: 'Energy build', hint: 'Starts calm and climbs, keeping keys compatible.' },
  { id: 'tempo', label: 'Tempo ramp', hint: 'Slowest to fastest.' },
];

function SetOrder() {
  const source = useLibrary((s) => s.source);
  const pool = useSourceTracks(source);
  const { order, orderSource, mode } = useMix();
  const user = useSpotify((s) => s.user);
  const playlists = useLibrary((s) => s.playlists);
  const ordered = useMemo(() => {
    if (!order || orderSource !== source) return null;
    const byUid = new Map(pool.map((t) => [t.uid, t]));
    return order.map((u) => byUid.get(u)).filter((t): t is ViewTrack => !!t);
  }, [order, orderSource, source, pool]);
  const avg = useMemo(() => {
    if (!ordered || ordered.length < 2) return null;
    let s = 0;
    for (let i = 0; i + 1 < ordered.length; i++) s += scoreTransition(ordered[i], ordered[i + 1]).score;
    return s / (ordered.length - 1);
  }, [ordered]);
  const name = source === 'local' ? 'Local music' : source === 'liked' ? 'Liked songs' : source === 'find' ? 'Spotify search' : playlists.find((p) => `pl:${p.id}` === source)?.name ?? 'Playlist';
  const playable = ordered?.filter((t) => t.playable) ?? [];

  return (
    <>
      <div className="set-controls">
        <div className="segmented" role="radiogroup" aria-label="Ordering">
          {MODES.map((m) => (
            <button key={m.id} role="radio" aria-checked={mode === m.id} className={mode === m.id ? 'on' : ''} onClick={() => useMix.setState({ mode: m.id })} title={m.hint}>
              {m.label}
            </button>
          ))}
        </div>
        <button className="btn primary" disabled={!pool.length} onClick={() => buildOrder(pool, mode, source)}>
          Sort “{name}”
        </button>
        {ordered && avg !== null && (
          <p className="hint">
            {ordered.length} tracks, average transition {Math.round(avg * 100)}%. {MODES.find((m) => m.id === mode)?.hint}
          </p>
        )}
      </div>
      <div className="scroll">
        {ordered ? (
          ordered.map((t, i) => {
            const tr = i > 0 ? scoreTransition(ordered[i - 1], t) : null;
            return (
              <div key={t.uid}>
                {tr && (
                  <div className="joint">
                    <VerdictTag verdict={tr.verdict} />
                    <Why t={tr} />
                  </div>
                )}
                <TrackLine
                  t={t}
                  actions
                  right={
                    <span className="sugg-meta">
                      <span className="num">{t.bpm ? t.bpm.toFixed(1) : '—'}</span>
                      <KeyChip k={t.key} size="sm" />
                    </span>
                  }
                />
              </div>
            );
          })
        ) : (
          <p className="empty">Sort the playlist on screen into a DJ-friendly order. Each step shows how smooth the transition will be.</p>
        )}
      </div>
      {ordered && (
        <div className="set-actions">
          <button className="btn" disabled={!playable.length} onClick={() => enqueue(ordered.map((t) => t.uid), 'replace')}>
            Queue for Auto Mix ({playable.length})
          </button>
          {user && ordered.some((t) => t.spotifyUri) && (
            <button className="btn" onClick={() => void saveOrderToSpotify(`${name} (DJ order)`, ordered)}>
              <ArrowUpRight size={14} /> Save to Spotify
            </button>
          )}
        </div>
      )}
    </>
  );
}

// ---------- Auto Mix queue & history ----------

const STYLE_LABEL = { blend: 'Bass-swap blend', filter: 'Filter blend', echo: 'Echo out' } as const;

function PlanStatus() {
  const plan = useMix((s) => s.plan);
  const [, force] = useState(0);
  useEffect(() => {
    if (!plan) return;
    const t = setInterval(() => force((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [plan]);
  if (!plan) return null;
  const p = planProgress(plan);
  return (
    <div className="plan">
      <strong>{STYLE_LABEL[plan.style]}</strong> over {plan.style === 'echo' ? '2 bars' : `${plan.bars} bars`}, deck {plan.from ? 'B' : 'A'} → {plan.to ? 'B' : 'A'}
      <span className="plan-state">{p.phase === 'waiting' ? `starts in ${formatTime(p.secondsToGo)}` : `mixing ${Math.round(p.k * 100)}%`}</span>
      <span className="plan-bar">
        <span style={{ width: `${p.k * 100}%` }} />
      </span>
    </div>
  );
}

function Queue() {
  const { automix, queue, note, history } = useMix();
  useLibrary((s) => s.locals);
  const items = queue.map((u) => getView(u)).filter((t): t is ViewTrack => !!t);
  return (
    <>
      <div className="automix-head">
        <button className={`btn ${automix ? 'on-live' : 'primary'}`} onClick={() => setAutomix(!automix)}>
          {automix ? 'Stop Auto Mix' : 'Start Auto Mix'}
        </button>
        <p className="hint">{note ?? (automix ? 'Beat-matched, phrase-aligned transitions. Touch any control to take over.' : 'Plays the queue with beat-matched transitions chosen for each pair.')}</p>
        <PlanStatus />
      </div>
      <div className="scroll">
        {items.map((t, i) => (
          <div key={t.uid} className="qrow">
            <span className="q-num num">{i + 1}</span>
            <TrackLine t={t} right={<KeyChip k={t.key} size="sm" />} />
            <span className="q-act">
              <button className="icon-btn" onClick={() => moveInQueue(i, -1)} disabled={i === 0} aria-label="Move up">
                <ChevronUp size={14} />
              </button>
              <button className="icon-btn" onClick={() => moveInQueue(i, 1)} disabled={i === items.length - 1} aria-label="Move down">
                <ChevronDown size={14} />
              </button>
              <button className="icon-btn" onClick={() => removeFromQueue(i)} aria-label="Remove from queue">
                <X size={14} />
              </button>
            </span>
          </div>
        ))}
        {!items.length && <p className="empty">The queue is empty. Use + on any track, or queue a sorted set from Set order.</p>}
        {history.length > 0 && (
          <>
            <h4 className="history-head">Played this session</h4>
            {history.map((h) => (
              <div key={`${h.uid}-${h.at}`} className="hrow">
                <span className="num">{new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                <span className="h-title">
                  {h.title} <small>{h.artist}</small>
                </span>
                <span className="num">{h.bpm ? h.bpm.toFixed(1) : ''}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </>
  );
}

export function NextUp() {
  const panel = useUi((s) => s.panel);
  return (
    <section className="nextup panel" aria-label="Next up">
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={panel === t.id} className={panel === t.id ? 'on' : ''} onClick={() => useUi.setState({ panel: t.id })}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="tab-body" role="tabpanel">
        {panel === 'suggest' && <Suggestions />}
        {panel === 'tempo' && <TempoTab />}
        {panel === 'set' && <SetOrder />}
        {panel === 'queue' && <Queue />}
      </div>
    </section>
  );
}

