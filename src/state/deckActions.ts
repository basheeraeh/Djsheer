// Deck and mixer controls: loading, transport, cues, loops, sync, tempo, and parameter automation.
import { analyzeDeckBuffer } from '../audio/analyzer';
import { ANALYSIS_VERSION } from '../audio/analysisTypes';
import { getEngine, type MixParam, type RampShape } from '../audio/engine';
import { beatFloor, beatIndex, beatLen, beatTime, nearestBeat, phaseOffset, type Grid } from '../lib/beats';
import { camelotLabel } from '../lib/camelot';
import { tempoRelation } from '../lib/compat';
import { clamp } from '../lib/format';
import { stopPreview } from '../spotify/player';
import { pauseYouTube } from '../youtube/player';
import { getFile, updateLocal } from './libraryActions';
import {
  emptyDeck,
  patchChannel,
  patchDeck,
  toast,
  useDecks,
  useLibrary,
  useMix,
  useMixer,
  useSettings,
  useSpotify,
  type Automation,
  type DeckState,
} from './stores';
import { getView } from './views';

const eng = () => getEngine();
const st = (id: 0 | 1) => useDecks.getState().decks[id];
const gridOf = (d: DeckState): Grid => ({ bpm: d.bpm, firstBeat: d.firstBeat, downbeat: d.downbeat });
export const deckName = (id: 0 | 1) => (id === 0 ? 'A' : 'B');

let wired = false;
function wire() {
  if (wired) return;
  wired = true;
  eng().decks.forEach((d, i) => {
    d.onEnded = () => patchDeck(i as 0 | 1, { playing: false });
  });
}

function updateEcho(id: 0 | 1) {
  const d = st(id);
  const rate = eng().decks[id].rate;
  eng().decks[id].setEchoTime(d.bpm ? (0.75 * 60) / (d.bpm * rate) : 0.35);
}

function saveCues(id: 0 | 1) {
  const d = st(id);
  if (d.localKey) updateLocal(d.localKey, { cues: { cue: d.cue, hot: d.hot } });
}

// ---------- Loading ----------

export async function loadTrack(id: 0 | 1, uid: string, opts: { force?: boolean } = {}): Promise<boolean> {
  wire();
  const v = getView(uid);
  if (!v) return false;
  if (!v.localKey || !v.playable) {
    toast(
      v.spotifyUri
        ? `"${v.title}" isn't in your local music yet. Spotify streams can't be mixed, so add the file to your music folder to use it on a deck.`
        : 'This file is offline. Reconnect your music folder to load it.',
      'error',
    );
    return false;
  }
  const deck = eng().decks[id];
  if (deck.playing && !opts.force) {
    toast(`Deck ${deckName(id)} is playing. Pause it first, or load onto the other deck.`, 'error');
    return false;
  }
  const local = useLibrary.getState().locals[v.localKey];
  const file = getFile(v.localKey);
  if (!local || !file) return false;
  const { range, keylock } = st(id);
  barAlign[id] = false;
  patchDeck(id, { ...emptyDeck(), range, keylock, loading: true, uid, localKey: v.localKey, title: v.title, artist: v.artist, art: v.art });
  try {
    await eng().resume();
    const buf = await eng().ctx.decodeAudioData(await file.arrayBuffer());
    if (st(id).uid !== uid) return false;
    const fresh = !local.analysis || local.analysis.version !== ANALYSIS_VERSION;
    const { detail, analysis } = await analyzeDeckBuffer(buf, fresh);
    if (st(id).uid !== uid) return false;
    const a = analysis ?? local.analysis!;
    if (analysis) updateLocal(v.localKey, { analysis, status: 'done' });
    deck.load(buf);
    deck.setRate(1);
    deck.setBend(1);
    const cue = local.cues?.cue ?? a.firstBeat;
    patchDeck(id, {
      loading: false,
      duration: buf.duration,
      bpm: a.bpm,
      firstBeat: a.firstBeat,
      downbeat: a.downbeat,
      key: a.key ? { pc: a.key.pc, mode: a.key.mode } : undefined,
      energy: a.energy,
      mixIn: a.mixIn,
      mixOut: a.mixOut,
      cue,
      hot: Array.from({ length: 8 }, (_, i) => local.cues?.hot?.[i] ?? null),
      detail,
      tempo: 0,
      playing: false,
    });
    deck.seek(cue);
    if (useSettings.getState().autoGain) setParam(id, 'trim', Math.round(clamp(-10.5 - a.loudness, -12, 9) * 2) / 2);
    updateEcho(id);
    return true;
  } catch (e) {
    if (st(id).uid === uid) patchDeck(id, { loading: false, error: 'This file could not be decoded.' });
    toast(`Couldn't load "${v.title}": ${e instanceof Error ? e.message : e}`, 'error');
    return false;
  }
}

export function ejectDeck(id: 0 | 1) {
  const deck = eng().decks[id];
  if (deck.playing) return toast(`Pause deck ${deckName(id)} before ejecting.`, 'error');
  deck.unload();
  patchDeck(id, { ...emptyDeck(), range: st(id).range, keylock: st(id).keylock });
}

// ---------- Transport ----------

const cueHeld: [boolean, boolean] = [false, false];

async function ensureAudio() {
  wire();
  await eng().resume();
  const p = useSpotify.getState().preview;
  if (p.playingUri && !p.paused) {
    await stopPreview().catch(() => undefined);
    toast('Spotify preview paused: Spotify audio can’t play alongside the decks.');
  }
  if (await pauseYouTube()) toast('YouTube paused so it doesn’t play over the decks.');
}

/** Decks that Auto Sync lined up by bar, not just by beat, the next time they're aligned. */
const barAlign: [boolean, boolean] = [false, false];

/**
 * Shift a paused (or playing) deck so its beats land on the other deck's beats. With `bars`,
 * its bar starts (downbeats) land on the other deck's bar starts too, which can move it up to
 * two bars either way.
 */
function alignTo(id: 0 | 1, bars = barAlign[id]) {
  const other = (1 - id) as 0 | 1;
  const me = st(id);
  const o = st(other);
  const eo = eng().decks[other];
  const em = eng().decks[id];
  if (!eo.playing || !me.bpm || !o.bpm) return;
  barAlign[id] = false;
  const t = eng().ctx.currentTime;
  const rel = tempoRelation(o.bpm, me.bpm);
  const otherBeats = beatIndex(gridOf(o), eo.position(t)) / rel.multiplier;
  const myBeats = beatIndex(gridOf(me), em.position(t));
  let d: number;
  // Bars only line up cleanly at the same tempo, not in half or double time.
  if (bars && rel.multiplier === 1) {
    // Count beats from each track's first downbeat and line them up modulo a 4-beat bar.
    const mine = (myBeats - me.downbeat) / 4;
    const theirs = (otherBeats - o.downbeat) / 4;
    d = phaseOffset(mine, theirs) * 4;
  } else {
    d = phaseOffset(myBeats, otherBeats);
  }
  const pos = em.position(t) + d * beatLen(gridOf(me));
  if (Math.abs(d) > 0.002) em.seek(Math.max(0, pos < 0 ? pos + 4 * beatLen(gridOf(me)) : pos));
}

export async function togglePlay(id: 0 | 1) {
  const deck = eng().decks[id];
  if (!deck.buffer) return;
  cueHeld[id] = false;
  if (deck.playing) {
    deck.pause();
    patchDeck(id, { playing: false });
    return;
  }
  await ensureAudio();
  if (deck.position() >= deck.duration - 0.05) deck.seek(st(id).cue);
  if (st(id).sync) alignTo(id);
  deck.play();
  patchDeck(id, { playing: true });
  logHistory(id);
}

export function logHistory(id: 0 | 1) {
  const d = st(id);
  if (!d.uid) return;
  const { history } = useMix.getState();
  if (history.some((h) => h.uid === d.uid && Date.now() - h.at < 15 * 60_000)) return;
  useMix.setState({ history: [{ uid: d.uid, title: d.title, artist: d.artist, bpm: d.bpm * (1 + d.tempo), at: Date.now() }, ...history].slice(0, 200) });
}

export async function cueDown(id: 0 | 1) {
  const deck = eng().decks[id];
  const d = st(id);
  if (!deck.buffer) return;
  if (deck.playing) {
    deck.pause();
    deck.seek(d.cue);
    patchDeck(id, { playing: false });
    return;
  }
  const pos = deck.position();
  if (Math.abs(pos - d.cue) < 0.03) {
    await ensureAudio();
    cueHeld[id] = true;
    deck.play();
    patchDeck(id, { playing: true });
  } else {
    const c = useSettings.getState().quantize && d.bpm ? Math.max(0, nearestBeat(gridOf(d), pos)) : pos;
    deck.seek(c);
    patchDeck(id, { cue: c });
    saveCues(id);
  }
}

export function cueUp(id: 0 | 1) {
  if (!cueHeld[id]) return;
  cueHeld[id] = false;
  const deck = eng().decks[id];
  deck.pause();
  deck.seek(st(id).cue);
  patchDeck(id, { playing: false });
}

export function seek(id: 0 | 1, pos: number) {
  const deck = eng().decks[id];
  if (!deck.buffer) return;
  deck.seek(pos);
  if (!deck.loop) patchDeck(id, { loop: null });
}

export function hotCue(id: 0 | 1, i: number, remove = false) {
  const deck = eng().decks[id];
  const d = st(id);
  if (!deck.buffer) return;
  const hot = [...d.hot];
  if (remove) {
    hot[i] = null;
  } else if (hot[i] === null) {
    const pos = deck.position();
    hot[i] = useSettings.getState().quantize && d.bpm ? Math.max(0, nearestBeat(gridOf(d), pos)) : pos;
  } else {
    const target = hot[i]!;
    if (deck.playing && useSettings.getState().quantize && d.bpm) {
      const pos = deck.position();
      deck.seek(target + (pos - beatFloor(gridOf(d), pos)));
    } else {
      deck.seek(target);
    }
    patchDeck(id, { loop: deck.loop ? d.loop : null });
    return;
  }
  patchDeck(id, { hot });
  saveCues(id);
}

export function nudge(id: 0 | 1, dir: -1 | 0 | 1) {
  eng().decks[id].setBend(1 + dir * 0.04);
}

export function toggleKeylock(id: 0 | 1) {
  const deck = eng().decks[id];
  if (!deck.keylockAvailable) return toast('Key lock needs a browser with AudioWorklet support (Chrome, Edge, Firefox).', 'error');
  const on = !st(id).keylock;
  deck.setKeylock(on);
  patchDeck(id, { keylock: on });
}

export function toggleCue(id: 0 | 1) {
  const cue = [...useMixer.getState().cue] as [boolean, boolean];
  cue[id] = !cue[id];
  eng().decks[id].setCue(cue[id]);
  useMixer.setState({ cue });
  if (cue[id] && useSettings.getState().cueMode === 'off') {
    toast('Choose a headphone output in Settings to hear the cue: split (left/right) or a second device.');
  }
}

export function setCueMix(mix: number, volume: number) {
  eng().setCueMix(mix, volume);
  useMixer.setState({ cueMix: mix, cueVolume: volume });
}

// ---------- Pads: rolls, beat jumps, performance FX ----------

const slip: [{ pos: number; t: number; loop: DeckState['loop'] } | null, { pos: number; t: number; loop: DeckState['loop'] } | null] = [null, null];

/** Loop roll: loop while held, then jump to where the track would have been (slip). */
export function rollStart(id: 0 | 1, beats: number) {
  const deck = eng().decks[id];
  const d = st(id);
  if (!deck.playing || !d.bpm) return;
  const t = eng().ctx.currentTime;
  const pos = deck.position(t);
  if (!slip[id]) slip[id] = { pos, t, loop: d.loop };
  const start = beatFloor(gridOf(d), pos);
  const len = beats * beatLen(gridOf(d));
  // For sub-beat rolls start at the slice containing the playhead.
  const s0 = beats < 1 ? start + Math.floor((pos - start) / len) * len : start;
  deck.setLoop(s0, s0 + len);
  patchDeck(id, { loop: { beats, start: s0, end: s0 + len } });
}

export function rollEnd(id: 0 | 1) {
  const s = slip[id];
  if (!s) return;
  slip[id] = null;
  const deck = eng().decks[id];
  deck.clearLoop();
  if (deck.playing) {
    const now = eng().ctx.currentTime;
    deck.seek(s.pos + (now - s.t) * deck.effectiveRate);
  }
  patchDeck(id, { loop: null });
}

export function beatJump(id: 0 | 1, beats: number) {
  const deck = eng().decks[id];
  const d = st(id);
  if (!deck.buffer || !d.bpm) return;
  const delta = beats * beatLen(gridOf(d));
  if (d.loop && deck.loop) {
    const start = d.loop.start + delta;
    const end = d.loop.end + delta;
    if (start < 0 || end > deck.duration) return;
    deck.setLoop(start, end);
    patchDeck(id, { loop: { ...d.loop, start, end } });
  }
  deck.seek(clamp(deck.position() + delta, 0, deck.duration - 0.05));
  if (d.loop) {
    const l = st(id).loop!;
    deck.setLoop(l.start, l.end);
  }
}

export type FxKind = 'echo' | 'reverb' | 'gate8' | 'gate16' | 'hpwash' | 'lpwash' | 'brake' | 'killlow';

/** Real-time length of one beat on a deck (falls back to 120 BPM). */
function beatSec(id: 0 | 1) {
  const d = st(id);
  return 60 / ((d.bpm || 120) * eng().decks[id].effectiveRate);
}

const killSaved: [number | null, number | null] = [null, null];

export function fx(id: 0 | 1, kind: FxKind, on: boolean) {
  const deck = eng().decks[id];
  const b = beatSec(id);
  switch (kind) {
    case 'echo':
      return deck.echoOut(on, b);
    case 'reverb':
      return deck.reverbThrow(on);
    case 'gate8':
    case 'gate16': {
      if (!on) return deck.gateOff();
      const step = kind === 'gate8' ? b / 2 : b / 4;
      return deck.gateOn(step, nextGridTime(id, step / b));
    }
    case 'hpwash':
    case 'lpwash':
      return deck.wash(kind === 'hpwash' ? 'hp' : 'lp', on, b * 4);
    case 'brake':
      if (on && deck.playing) deck.brakeStop(b * 2);
      return;
    case 'killlow':
      if (on) {
        killSaved[id] = useMixer.getState().ch[id].low;
        setParam(id, 'low', -26);
      } else if (killSaved[id] !== null) {
        setParam(id, 'low', killSaved[id]!);
        killSaved[id] = null;
      }
      return;
  }
}

/** Context time of the next grid division (in beats) on a deck's beatgrid, or now if stopped. */
export function nextGridTime(id: 0 | 1, division: number): number {
  const deck = eng().decks[id];
  const d = st(id);
  const now = eng().ctx.currentTime;
  if (!deck.playing || !d.bpm) return now;
  const pos = deck.position(now);
  const idx = beatIndex(gridOf(d), pos) / division;
  const nextPos = beatTime(gridOf(d), Math.ceil(idx - 1e-4) * division);
  return now + (nextPos - pos) / deck.effectiveRate;
}

/** The deck driving the clock: the playing deck that is loudest in the mix. */
export function masterDeck(): 0 | 1 | null {
  const e = eng();
  const playing = ([0, 1] as const).filter((i) => e.decks[i].playing && st(i).bpm);
  if (!playing.length) return null;
  if (playing.length === 1) return playing[0];
  const m = useMixer.getState();
  const vol = (i: 0 | 1) => m.ch[i].fader * (i === 0 ? 1 - Math.max(0, m.xfader) : 1 + Math.min(0, m.xfader));
  return vol(0) >= vol(1) ? 0 : 1;
}

export function masterBpm(): number | null {
  const m = masterDeck();
  if (m === null) return null;
  return st(m).bpm * eng().decks[m].effectiveRate;
}

// ---------- Loops ----------

export function autoLoop(id: 0 | 1, beats: number) {
  const deck = eng().decks[id];
  const d = st(id);
  if (!deck.buffer || !d.bpm) return;
  if (d.loop && d.loop.beats === beats) return exitLoop(id);
  const pos = deck.position();
  const start = d.loop ? d.loop.start : useSettings.getState().quantize ? beatFloor(gridOf(d), pos) : pos;
  const end = start + beats * beatLen(gridOf(d));
  deck.setLoop(start, end);
  patchDeck(id, { loop: { beats, start, end } });
}

export function exitLoop(id: 0 | 1) {
  eng().decks[id].clearLoop();
  patchDeck(id, { loop: null });
}

export function resizeLoop(id: 0 | 1, factor: number) {
  const d = st(id);
  if (!d.loop) return;
  const beats = clamp(d.loop.beats * factor, 1 / 8, 64);
  const end = d.loop.start + beats * beatLen(gridOf(d));
  eng().decks[id].setLoop(d.loop.start, end);
  patchDeck(id, { loop: { beats, start: d.loop.start, end } });
}

// ---------- Tempo & sync ----------

const RANGES = [0.08, 0.16, 0.5];

export function setTempo(id: 0 | 1, frac: number, fromUser = false) {
  const d = st(id);
  const tempo = clamp(frac, -d.range, d.range);
  eng().decks[id].setRate(1 + tempo);
  patchDeck(id, { tempo, ...(fromUser ? { sync: false } : {}) });
  updateEcho(id);
  // A synced partner follows tempo changes.
  const other = (1 - id) as 0 | 1;
  const o = st(other);
  if (o.sync && d.bpm && o.bpm) {
    const rel = tempoRelation(d.bpm * (1 + tempo), o.bpm);
    const need = rel.stretch;
    const range = RANGES.find((r) => Math.abs(need) <= r) ?? o.range;
    if (range !== o.range) patchDeck(other, { range });
    const ot = clamp(need, -range, range);
    eng().decks[other].setRate(1 + ot);
    patchDeck(other, { tempo: ot });
    updateEcho(other);
  }
}

export function cycleRange(id: 0 | 1) {
  const d = st(id);
  const range = RANGES[(RANGES.indexOf(d.range) + 1) % RANGES.length];
  patchDeck(id, { range });
  if (Math.abs(d.tempo) > range) setTempo(id, d.tempo);
}

/**
 * Beat sync on one deck: lock it to the other deck's timeline. Its tempo is changed to match
 * (widening its tempo range if needed) and its beats and bars are lined up with the other
 * deck's, now if it's playing, or the moment it starts. Pressing it again unlocks the deck.
 */
export function toggleSync(id: 0 | 1) {
  if (st(id).sync) return patchDeck(id, { sync: false });
  syncTo(id, (1 - id) as 0 | 1);
}

/**
 * One-press beat match from the mixer: the deck you're listening to leads, and the other one
 * follows it (see toggleSync).
 */
export function autoSync() {
  if (!st(0).bpm || !st(1).bpm) return toast('Load a track on both decks, then press Auto sync.', 'error');
  const playing = ([0, 1] as const).filter((i) => eng().decks[i].playing);
  // Lead with the deck the crowd hears; with neither playing, deck A leads.
  const leader: 0 | 1 = playing.length === 1 ? playing[0] : (masterDeck() ?? 0);
  syncTo((1 - leader) as 0 | 1, leader);
}

function syncTo(follower: 0 | 1, leader: 0 | 1) {
  const e = eng();
  const L = st(leader);
  const F = st(follower);
  if (!F.bpm) return toast(`Load a track on deck ${deckName(follower)} first.`, 'error');
  if (!L.bpm) return toast(`Load a track on deck ${deckName(leader)} to sync deck ${deckName(follower)} to it.`, 'error');
  const target = L.bpm * (1 + L.tempo);
  const rel = tempoRelation(target, F.bpm);
  const range = RANGES.find((r) => Math.abs(rel.stretch) <= r);
  if (range === undefined) {
    return toast(`${target.toFixed(1)} and ${F.bpm.toFixed(1)} BPM are too far apart to beat match, even at double or half time.`, 'error');
  }
  if (range > F.range) patchDeck(follower, { range });
  e.decks[follower].setRate(1 + rel.stretch);
  patchDeck(follower, { tempo: rel.stretch, sync: true });
  if (L.sync) patchDeck(leader, { sync: false });
  updateEcho(follower);

  barAlign[follower] = true;
  if (e.decks[follower].playing) alignTo(follower, true);

  // multiplier 2: the follower's BPM doubled meets the leader's, so it plays in half time.
  const time = rel.multiplier === 2 ? ' (half time)' : rel.multiplier === 0.5 ? ' (double time)' : '';
  const followBpm = F.bpm * (1 + rel.stretch);
  const keyNote = F.key && L.key && !F.keylock && Math.abs(rel.stretch) > 0.03 ? ' Turn on Key lock to keep its pitch.' : '';
  const keys = L.key && F.key ? `, keys ${camelotLabel(L.key)} → ${camelotLabel(F.key)}` : '';
  const when = e.decks[follower].playing
    ? 'Beats and bars are lined up.'
    : e.decks[leader].playing
      ? 'Press play on it and it drops in on the beat.'
      : `Start deck ${deckName(leader)}, then deck ${deckName(follower)}.`;
  toast(`Deck ${deckName(follower)} now follows deck ${deckName(leader)} at ${followBpm.toFixed(1)} BPM${time}, tempo ${rel.stretch >= 0 ? '+' : ''}${(rel.stretch * 100).toFixed(1)}%${keys}. ${when}${keyNote}`);
}

// ---------- Beatgrid edits ----------

export function editGrid(id: 0 | 1, kind: 'double' | 'half' | 'earlier' | 'later' | 'bar') {
  const d = st(id);
  if (!d.bpm) return;
  let { bpm, firstBeat, downbeat } = d;
  const bl = 60 / bpm;
  switch (kind) {
    case 'double':
      bpm *= 2;
      downbeat = (downbeat * 2) % 4;
      break;
    case 'half':
      bpm /= 2;
      downbeat = Math.floor(downbeat / 2) % 4;
      break;
    case 'earlier':
      firstBeat -= 0.005;
      break;
    case 'later':
      firstBeat += 0.005;
      break;
    case 'bar':
      downbeat = (downbeat + 1) % 4;
      break;
  }
  const nbl = 60 / bpm;
  firstBeat = ((firstBeat % nbl) + nbl) % nbl;
  void bl;
  patchDeck(id, { bpm, firstBeat, downbeat });
  updateEcho(id);
  if (d.localKey) {
    const local = useLibrary.getState().locals[d.localKey];
    if (local?.analysis) updateLocal(d.localKey, { analysis: { ...local.analysis, bpm, firstBeat, downbeat } });
  }
}

// ---------- Mixer ----------

export function setParam(id: 0 | 1, param: MixParam, v: number) {
  eng().decks[id].set(param, v);
  useMixer.setState((s) => ({ automations: s.automations.filter((a) => !(a.deck === id && a.param === param)) }));
  patchChannel(id, { [param]: v });
}

export function setXfader(x: number) {
  eng().setCrossfader(x, useSettings.getState().curve);
  useMixer.setState({ xfader: x });
}

export function setMaster(v: number) {
  eng().setMasterVolume(v);
  useMixer.setState({ master: v });
}

let automationId = 0;

/** Schedule a sample-accurate parameter ramp; the UI follows it on screen. */
export function automate(deck: 0 | 1, param: MixParam, from: number, to: number, t0: number, t1: number, shape: RampShape) {
  eng().decks[deck].ramp(param, from, to, t0, t1, shape);
  const a: Automation = { id: ++automationId, deck, param, from, to, t0, t1, shape };
  useMixer.setState((s) => ({ automations: [...s.automations, a] }));
}

export function tickAutomations() {
  const { automations } = useMixer.getState();
  if (!automations.length) return;
  const now = eng().ctx.currentTime;
  const keep: Automation[] = [];
  const patches: [Partial<Record<MixParam, number>>, Partial<Record<MixParam, number>>] = [{}, {}];
  for (const a of automations) {
    if (now < a.t0) {
      keep.push(a);
      continue;
    }
    if (now >= a.t1) {
      patches[a.deck][a.param] = a.to;
      continue;
    }
    let k = (now - a.t0) / (a.t1 - a.t0);
    if (a.shape === 'ease') k = k * k * (3 - 2 * k);
    patches[a.deck][a.param] = a.from + (a.to - a.from) * k;
    keep.push(a);
  }
  const changed = Object.keys(patches[0]).length + Object.keys(patches[1]).length > 0;
  if (!changed && keep.length === automations.length) return;
  useMixer.setState((s) => {
    const ch = [{ ...s.ch[0], ...patches[0] }, { ...s.ch[1], ...patches[1] }] as typeof s.ch;
    return { ch, automations: keep.length === automations.length ? s.automations : keep };
  });
}

export function initMixer() {
  wire();
  const m = useMixer.getState();
  ([0, 1] as const).forEach((id) => {
    for (const [p, v] of Object.entries(m.ch[id])) eng().decks[id].set(p as MixParam, v);
  });
  setXfader(m.xfader);
  setMaster(m.master);
  setCueMix(m.cueMix, m.cueVolume);
  eng().setSamplerVolume(m.samplerVolume);
  const s = useSettings.getState();
  eng()
    .ready.then(() => eng().setCueRouting(s.cueMode, s.cueDevice))
    .catch(() => toast('The headphone output from Settings is not available. Cue is off.', 'error'));
}

export function setParamSampler(v: number) {
  eng().setSamplerVolume(v);
  useMixer.setState({ samplerVolume: v });
}
