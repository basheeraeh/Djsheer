import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TrackAnalysis, WaveDetail } from '../audio/analysisTypes';
import type { CueMode, MixParam, RampShape, XfaderCurve } from '../audio/engine';
import type { MusicalKey } from '../lib/camelot';
import type { SortMode } from '../lib/compat';
import type { Recognition } from '../library/recognize';
import type { SpotifyPlaylist, SpotifyTrack, SpotifyUser } from '../spotify/api';
import type { Features } from '../spotify/reccobeats';
import type { PreviewState } from '../spotify/player';
import type { YtCandidate } from '../youtube/search';

// ---------- Library ----------

export interface LocalTrack {
  key: string;
  path: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  isrc?: string;
  art?: string;
  analysis?: TrackAnalysis;
  status: 'pending' | 'analyzing' | 'done' | 'error';
  error?: string;
  cues?: { cue?: number; hot: (number | null)[] };
  /** The official name found for a messy one (e.g. a YouTube download), with the old name kept. */
  recognized?: Recognition;
  /** A name lookup already ran (or was undone), so it isn't repeated automatically. */
  recogTried?: boolean;
}

/** 'find' holds the results of a Spotify catalogue search; 'youtube' is the YouTube tab. */
export type SourceId = 'local' | 'youtube' | 'liked' | 'find' | `pl:${string}`;
export type PlaylistLoad = SpotifyTrack[] | 'loading' | { error: string };

interface LibraryState {
  locals: Record<string, LocalTrack>;
  available: Record<string, true>;
  playlists: SpotifyPlaylist[];
  tracks: Record<string, PlaylistLoad>; // by source id ('liked' or 'pl:<id>')
  features: Record<string, Features | null>;
  matches: Record<string, string>; // spotify id -> local key
  source: SourceId;
  query: string;
  findQuery: string;
  ytQuery: string;
  ytResults: YtCandidate[] | 'loading' | { error: string } | null;
  groupByTempo: boolean;
  selected: string | null;
  scan: { total: number; done: number; active: boolean };
  recog: { total: number; done: number; active: boolean };
  needsReconnect: boolean;
}

export const useLibrary = create<LibraryState>(() => ({
  locals: {},
  available: {},
  playlists: [],
  tracks: {},
  features: {},
  matches: {},
  source: 'local',
  query: '',
  findQuery: '',
  ytQuery: '',
  ytResults: null,
  groupByTempo: false,
  selected: null,
  scan: { total: 0, done: 0, active: false },
  recog: { total: 0, done: 0, active: false },
  needsReconnect: false,
}));

// ---------- Spotify ----------

interface SpotifyState {
  status: 'disconnected' | 'connecting' | 'connected';
  user: SpotifyUser | null;
  likedAvailable: boolean;
  preview: PreviewState;
}

export const useSpotify = create<SpotifyState>(() => ({
  status: 'disconnected',
  user: null,
  likedAvailable: false,
  preview: { ready: false, error: null, playingUri: null, paused: true, position: 0, duration: 0 },
}));

// ---------- Decks ----------

export interface DeckState {
  uid: string | null;
  localKey: string | null;
  title: string;
  artist: string;
  art?: string;
  loading: boolean;
  error: string | null;
  playing: boolean;
  duration: number;
  bpm: number;
  firstBeat: number;
  downbeat: number;
  key?: MusicalKey;
  energy?: number;
  mixIn: number;
  mixOut: number;
  tempo: number; // fader position as a fraction, e.g. 0.02 = +2%
  range: number;
  sync: boolean;
  keylock: boolean;
  cue: number;
  hot: (number | null)[];
  loop: { beats: number; start: number; end: number } | null;
  detail: WaveDetail | null;
}

export const emptyDeck = (): DeckState => ({
  uid: null,
  localKey: null,
  title: '',
  artist: '',
  loading: false,
  error: null,
  playing: false,
  duration: 0,
  bpm: 0,
  firstBeat: 0,
  downbeat: 0,
  mixIn: 0,
  mixOut: 0,
  tempo: 0,
  range: 0.08,
  sync: false,
  keylock: false,
  cue: 0,
  hot: Array(8).fill(null),
  loop: null,
  detail: null,
});

interface DecksState {
  decks: [DeckState, DeckState];
}

export const useDecks = create<DecksState>(() => ({ decks: [emptyDeck(), emptyDeck()] }));

export function patchDeck(id: 0 | 1, patch: Partial<DeckState>) {
  useDecks.setState((s) => {
    const decks = [...s.decks] as [DeckState, DeckState];
    decks[id] = { ...decks[id], ...patch };
    return { decks };
  });
}

// ---------- Mixer ----------

export type ChannelState = Record<MixParam, number>;

export const neutralChannel = (): ChannelState => ({ trim: 0, high: 0, mid: 0, low: 0, filter: 0, echo: 0, fader: 1 });

export interface Automation {
  id: number;
  deck: 0 | 1;
  param: MixParam;
  from: number;
  to: number;
  t0: number;
  t1: number;
  shape: RampShape;
}

interface MixerState {
  ch: [ChannelState, ChannelState];
  xfader: number;
  master: number;
  cue: [boolean, boolean];
  cueMix: number; // 0 = cue only, 1 = master only
  cueVolume: number;
  samplerVolume: number;
  automations: Automation[];
}

export const useMixer = create<MixerState>(() => ({
  ch: [neutralChannel(), neutralChannel()],
  xfader: 0,
  master: 0.85,
  cue: [false, false],
  cueMix: 0.25,
  cueVolume: 0.8,
  samplerVolume: 0.8,
  automations: [],
}));

export function patchChannel(id: 0 | 1, patch: Partial<ChannelState>) {
  useMixer.setState((s) => {
    const ch = [...s.ch] as [ChannelState, ChannelState];
    ch[id] = { ...ch[id], ...patch };
    return { ch };
  });
}

// ---------- Settings (persisted) ----------

export type PadQuantize = 'off' | '1/16' | '1/8' | '1/4';

export interface Settings {
  reccobeats: boolean;
  autoRecognize: boolean; // look up official names for messy (YouTube-style) file names
  autoGain: boolean;
  quantize: boolean;
  curve: XfaderCurve;
  transitionBars: 'auto' | 8 | 16 | 32;
  glide: boolean;
  cueMode: CueMode;
  cueDevice: string;
  padQuantize: PadQuantize;
  waveZoom: number; // seconds visible in the phase lanes
  youtubeKey: string; // the user's own YouTube Data API key, kept on this computer
}

export const useSettings = create<Settings>()(
  persist(
    (): Settings => ({
      reccobeats: true,
      autoRecognize: true,
      autoGain: true,
      quantize: true,
      curve: 'smooth',
      transitionBars: 'auto',
      glide: true,
      cueMode: 'off',
      cueDevice: '',
      padQuantize: 'off',
      waveZoom: 10,
      youtubeKey: '',
    }),
    { name: 'djsheer.settings' },
  ),
);

// ---------- Set builder & auto mix ----------

export type TransitionStyle = 'blend' | 'filter' | 'echo';

export interface TransitionPlan {
  from: 0 | 1;
  to: 0 | 1;
  style: TransitionStyle;
  bars: number;
  outPos: number;
  inPos: number;
  inRate: number;
  startAt: number; // context time
  endAt: number;
  scheduled: boolean;
}

export interface HistoryEntry {
  uid: string;
  title: string;
  artist: string;
  bpm: number;
  at: number;
}

interface MixState {
  history: HistoryEntry[];
  order: string[] | null;
  orderSource: SourceId | null;
  mode: SortMode;
  automix: boolean;
  queue: string[]; // view uids
  plan: TransitionPlan | null;
  note: string | null;
}

export const useMix = create<MixState>(() => ({
  history: [],
  order: null,
  orderSource: null,
  mode: 'flow',
  automix: false,
  queue: [],
  plan: null,
  note: null,
}));

// ---------- UI ----------

export type Panel = 'suggest' | 'tempo' | 'set' | 'queue';

interface UiState {
  settingsOpen: boolean;
  helpOpen: boolean;
  panel: Panel;
  toast: { id: number; text: string; tone: 'info' | 'error' } | null;
  recording: boolean;
  recordStarted: number;
}

export const useUi = create<UiState>(() => ({
  settingsOpen: false,
  helpOpen: false,
  panel: 'suggest',
  toast: null,
  recording: false,
  recordStarted: 0,
}));

let toastId = 0;
export function toast(text: string, tone: 'info' | 'error' = 'info') {
  const id = ++toastId;
  useUi.setState({ toast: { id, text, tone } });
  setTimeout(() => {
    if (useUi.getState().toast?.id === id) useUi.setState({ toast: null });
  }, tone === 'error' ? 7000 : 4000);
}

// ---------- Pad station ----------

export type PadMode = 'cues' | 'rolls' | 'jump' | 'sampler' | 'fx';
export type NoteRepeat = 'off' | '1/4' | '1/8' | '1/16' | '1/32';

export interface SampleSlot {
  name: string;
  user: boolean;
  hue: number;
}

interface PadState {
  mode: PadMode;
  repeat: NoteRepeat;
  slots: SampleSlot[];
  lit: Record<number, boolean>;
}

export const usePads = create<PadState>(() => ({
  mode: 'cues',
  repeat: 'off',
  slots: [],
  lit: {},
}));
