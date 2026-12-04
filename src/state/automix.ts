// Auto Mix: plays the queue, beat-matching each next track and performing a phrase-aligned
// transition (bass-swap blend, filter blend or echo out) with sample-accurate automation.
import { EQ_MIN, getEngine } from '../audio/engine';
import { beatIndex, downbeatAtOrAfter, downbeatAtOrBefore, type Grid } from '../lib/beats';
import { orderSet, scoreTransition, tempoRelation, type SortMode } from '../lib/compat';
import { clamp } from '../lib/format';
import { automate, loadTrack, logHistory, setParam, setTempo } from './deckActions';
import { savePlaylistToSpotify } from './libraryActions';
import { patchDeck, toast, useDecks, useMix, useMixer, useSettings, type DeckState, type SourceId, type TransitionPlan } from './stores';
import { getView, type ViewTrack } from './views';

const eng = () => getEngine();
const st = (id: 0 | 1) => useDecks.getState().decks[id];
const gridOf = (d: DeckState): Grid => ({ bpm: d.bpm, firstBeat: d.firstBeat, downbeat: d.downbeat });

let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;
let active: 0 | 1 = 0;
let glideState: { deck: 0 | 1; from: number; t0: number; t1: number } | null = null;

export function setAutomix(on: boolean) {
  useMix.setState({ automix: on, note: null });
  if (on) {
    timer ??= setInterval(() => void tick(), 120);
    void tick();
  } else {
    if (timer) clearInterval(timer);
    timer = null;
    cancelPlan(false);
    glideState = null;
  }
}

export function enqueue(uids: string[], mode: 'append' | 'replace' | 'next' = 'append') {
  const playable = uids.filter((u) => getView(u)?.playable);
  const skipped = uids.length - playable.length;
  const q = useMix.getState().queue;
  const queue = mode === 'replace' ? playable : mode === 'next' ? [...playable, ...q] : [...q, ...playable.filter((u) => !q.includes(u))];
  useMix.setState({ queue });
  if (skipped) {
    toast(`${playable.length} queued. ${skipped} Spotify-only track${skipped === 1 ? '' : 's'} skipped: add the files locally to mix them.`);
  } else if (playable.length) {
    toast(playable.length === 1 ? 'Added to the Auto Mix queue.' : `${playable.length} tracks queued.`);
  }
}

export function removeFromQueue(i: number) {
  const queue = [...useMix.getState().queue];
  queue.splice(i, 1);
  useMix.setState({ queue });
}

export function moveInQueue(i: number, dir: -1 | 1) {
  const queue = [...useMix.getState().queue];
  const j = i + dir;
  if (j < 0 || j >= queue.length) return;
  [queue[i], queue[j]] = [queue[j], queue[i]];
  useMix.setState({ queue });
}

function note(text: string | null) {
  if (useMix.getState().note !== text) useMix.setState({ note: text });
}

async function tick() {
  if (busy || !useMix.getState().automix) return;
  busy = true;
  try {
    await step();
  } finally {
    busy = false;
  }
}

async function step() {
  const e = eng();
  const now = e.ctx.currentTime;
  const mix = useMix.getState();
  runGlide(now);

  if (mix.plan) {
    const p = mix.plan;
    if (!p.scheduled) {
      if (!e.decks[p.from].playing || e.decks[p.from].loop) return cancelPlan(true);
      const expected = expectedStart(p);
      if (Math.abs(expected - p.startAt) > 0.02) return cancelPlan(true);
      if (p.startAt - now < 10) schedule(p);
      return;
    }
    if (now < p.startAt - 0.05) {
      // Scheduled but not started: re-plan if the outgoing deck was moved.
      if (!e.decks[p.from].playing || Math.abs(expectedStart(p) - p.startAt) > 0.02) cancelPlan(true);
      return;
    }
    if (now >= p.endAt + 0.15) finish(p);
    return;
  }

  const playing = ([0, 1] as const).filter((i) => e.decks[i].playing);
  if (!playing.length) return startFirst();
  if (playing.length === 1) active = playing[0];
  const next = (1 - active) as 0 | 1;
  const nextUid = mix.queue[0];
  if (!nextUid) return note('Queue is empty. Add tracks to keep the mix going.');
  if (e.decks[active].loop) return note('Exit the loop to let Auto Mix continue.');
  if (st(next).uid !== nextUid || st(next).loading || st(next).error) {
    if (st(next).loading) return;
    if (e.decks[next].playing) return;
    note('Loading the next track…');
    const ok = await loadTrack(next, nextUid, { force: true });
    if (!ok) {
      useMix.setState({ queue: useMix.getState().queue.slice(1) });
    }
    return;
  }
  const plan = planTransition(active, next);
  if (!plan) return note('Not enough time left in this track for a transition.');
  useMix.setState({ plan });
  note(null);
}

function expectedStart(p: TransitionPlan): number {
  const d = eng().decks[p.from];
  const now = eng().ctx.currentTime;
  return now + (p.outPos - d.position(now)) / d.effectiveRate;
}

async function startFirst() {
  const mix = useMix.getState();
  const e = eng();
  // Prefer a loaded deck that still has music left.
  for (const id of [active, (1 - active) as 0 | 1]) {
    const d = st(id);
    if (d.uid && !d.loading && e.decks[id].buffer && e.decks[id].position() < d.duration - 20) {
      active = id;
      if (d.uid === mix.queue[0]) useMix.setState({ queue: mix.queue.slice(1) });
      return go(id);
    }
  }
  const uid = mix.queue[0];
  if (!uid) return note('Add tracks to the queue to start Auto Mix.');
  note('Loading…');
  useMix.setState({ queue: mix.queue.slice(1) });
  const ok = await loadTrack(active, uid, { force: true });
  if (ok) {
    e.decks[active].seek(st(active).mixIn);
    go(active);
  }
}

function go(id: 0 | 1) {
  setParam(id, 'fader', 1);
  setParam(id, 'low', 0);
  setParam(id, 'filter', 0);
  eng().decks[id].play();
  patchDeck(id, { playing: true });
  logHistory(id);
  note(null);
}

function planTransition(from: 0 | 1, to: 0 | 1): TransitionPlan | null {
  const e = eng();
  const A = st(from);
  const B = st(to);
  const ea = e.decks[from];
  if (!A.bpm || !B.bpm) return null;
  const outBpm = A.bpm * ea.rate;
  const rel = tempoRelation(outBpm, B.bpm);
  const tempoOk = Math.abs(rel.stretch) <= 0.08;
  const t = scoreTransition({ uid: 'a', bpm: outBpm, key: A.key, energy: A.energy }, { uid: 'b', bpm: B.bpm, key: B.key, energy: B.energy });
  const style = !tempoOk ? 'echo' : t.key && t.key.score < 0.5 ? 'filter' : 'blend';
  const pref = useSettings.getState().transitionBars;
  let bars = style === 'echo' ? 2 : pref === 'auto' ? (t.score >= 0.8 ? 32 : t.score >= 0.6 ? 16 : 8) : pref;

  const g = gridOf(A);
  const barLen = (4 * 60) / A.bpm;
  const dur = A.duration;
  const pos = ea.position();
  let outPos = A.mixOut;
  if (outPos + bars * barLen > dur - 0.5) outPos = downbeatAtOrBefore(g, dur - 0.5 - bars * barLen);
  const earliest = pos + 4 * ea.effectiveRate;
  if (outPos < earliest) {
    outPos = downbeatAtOrAfter(g, earliest);
    while (outPos + bars * barLen > dur - 0.5 && bars > 2) bars /= 2;
  }
  if (outPos + bars * barLen > dur || outPos < 0) return null;

  const now = e.ctx.currentTime;
  const startAt = now + (outPos - pos) / ea.effectiveRate;
  const beat = 60 / outBpm;
  const endAt = style === 'echo' ? startAt + 8 * beat : startAt + bars * 4 * beat;
  return {
    from,
    to,
    style,
    bars,
    outPos,
    inPos: Math.max(0, B.mixIn),
    inRate: style === 'echo' ? 1 : 1 + rel.stretch,
    startAt,
    endAt,
    scheduled: false,
  };
}

function schedule(p: TransitionPlan) {
  const e = eng();
  const inc = e.decks[p.to];
  const ch = useMixer.getState().ch;
  const A = st(p.from);
  const beat = 60 / (A.bpm * e.decks[p.from].rate);
  const T = p.startAt;
  const E = p.endAt;
  const D = E - T;

  inc.pause();
  inc.clearLoop();
  patchDeck(p.to, { loop: null, sync: false });
  patchDeck(p.from, { sync: false });
  const range = [0.08, 0.16, 0.5].find((r) => Math.abs(p.inRate - 1) <= r) ?? 0.5;
  patchDeck(p.to, { range });
  setTempo(p.to, p.inRate - 1);
  inc.seek(p.inPos);
  setParam(p.to, 'filter', 0);
  setParam(p.to, 'echo', 0);
  setParam(p.to, 'high', 0);
  setParam(p.to, 'mid', 0);

  let inStart = T;
  if (p.style === 'blend') {
    const swap = T + Math.round(p.bars / 2) * 4 * beat;
    setParam(p.to, 'fader', 0);
    setParam(p.to, 'low', EQ_MIN);
    automate(p.to, 'fader', 0, 1, T, T + (swap - T) * 0.9, 'ease');
    automate(p.to, 'low', EQ_MIN, 0, swap, swap + 0.05, 'linear');
    automate(p.from, 'low', ch[p.from].low, EQ_MIN, swap, swap + 0.05, 'linear');
    automate(p.from, 'high', ch[p.from].high, -9, swap, E, 'linear');
    automate(p.from, 'fader', ch[p.from].fader, 0, swap + 4 * beat, E, 'ease');
  } else if (p.style === 'filter') {
    setParam(p.to, 'fader', 0);
    setParam(p.to, 'low', 0);
    automate(p.to, 'fader', 0, 1, T, T + D * 0.4, 'ease');
    automate(p.to, 'filter', -0.75, 0, T, T + D * 0.85, 'ease');
    automate(p.from, 'filter', ch[p.from].filter, 0.72, T, E, 'ease');
    automate(p.from, 'fader', ch[p.from].fader, 0, T + D * 0.6, E, 'ease');
  } else {
    setParam(p.to, 'fader', 1);
    setParam(p.to, 'low', 0);
    e.decks[p.from].setEchoTime(beat * 0.75);
    automate(p.from, 'echo', ch[p.from].echo, 0.85, T, T + beat * 0.25, 'linear');
    automate(p.from, 'fader', ch[p.from].fader, 0, T + beat, T + beat * 1.5, 'linear');
    automate(p.from, 'echo', 0.85, 0, T + beat * 2, T + beat * 6, 'linear');
    inStart = T + 4 * beat;
  }
  inc.play(inStart);
  patchDeck(p.to, { playing: true });
  useMix.setState({ plan: { ...p, scheduled: true } });
}

function cancelPlan(replan: boolean) {
  const p = useMix.getState().plan;
  if (!p) return;
  const e = eng();
  if (p.scheduled && e.ctx.currentTime < p.startAt) {
    e.decks[p.to].pause();
    e.decks[p.to].seek(p.inPos);
    patchDeck(p.to, { playing: false });
    const ch = useMixer.getState().ch;
    for (const id of [p.from, p.to] as const) {
      for (const param of ['fader', 'low', 'high', 'filter', 'echo'] as const) setParam(id, param, ch[id][param]);
    }
    setParam(p.from, 'low', 0);
    setParam(p.from, 'fader', 1);
  }
  useMix.setState({ plan: null });
  if (replan) note('Re-planning the transition…');
}

function finish(p: TransitionPlan) {
  const e = eng();
  e.decks[p.from].pause();
  patchDeck(p.from, { playing: false });
  for (const param of ['low', 'mid', 'high', 'filter', 'echo'] as const) setParam(p.from, param, 0);
  active = p.to;
  const queue = useMix.getState().queue;
  useMix.setState({ plan: null, queue: queue[0] === st(p.to).uid ? queue.slice(1) : queue });
  logHistory(p.to);
  if (useSettings.getState().glide && Math.abs(st(p.to).tempo) > 0.002) {
    const beat = 60 / (st(p.to).bpm * e.decks[p.to].rate);
    glideState = { deck: p.to, from: st(p.to).tempo, t0: e.ctx.currentTime, t1: e.ctx.currentTime + 32 * beat };
  }
}

/** Ease the incoming track back to its own tempo over 8 bars after a transition. */
function runGlide(now: number) {
  const g = glideState;
  if (!g) return;
  if (useMix.getState().plan || !eng().decks[g.deck].playing) {
    glideState = null;
    return;
  }
  const k = clamp((now - g.t0) / (g.t1 - g.t0), 0, 1);
  setTempo(g.deck, g.from * (1 - k));
  if (k >= 1) glideState = null;
}

/** How far into the planned transition we are (for the UI). */
export function planProgress(p: TransitionPlan): { phase: 'waiting' | 'mixing'; secondsToGo: number; k: number } {
  const now = eng().ctx.currentTime;
  if (now < p.startAt) return { phase: 'waiting', secondsToGo: p.startAt - now, k: 0 };
  return { phase: 'mixing', secondsToGo: 0, k: clamp((now - p.startAt) / (p.endAt - p.startAt), 0, 1) };
}

export function barsUntil(id: 0 | 1, pos: number): number {
  const d = st(id);
  if (!d.bpm) return 0;
  return (beatIndex(gridOf(d), pos) - beatIndex(gridOf(d), eng().decks[id].position())) / 4;
}

// ---------- Set builder ----------

export function buildOrder(tracks: ViewTrack[], mode: SortMode, source: SourceId) {
  const ordered = orderSet(tracks, mode);
  useMix.setState({ order: ordered.map((t) => t.uid), orderSource: source, mode });
}

export async function saveOrderToSpotify(name: string, tracks: ViewTrack[]) {
  const uris = tracks.map((t) => t.spotifyUri).filter((u): u is string => !!u);
  if (!uris.length) return toast('None of these tracks are on Spotify.', 'error');
  try {
    await savePlaylistToSpotify(name, uris);
    toast(`Saved "${name}" to your Spotify playlists.`);
  } catch (e) {
    toast(`Couldn't save the playlist: ${e instanceof Error ? e.message : e}`, 'error');
  }
}
