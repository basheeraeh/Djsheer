// Library: local imports + background analysis, Spotify playlists, ReccoBeats enrichment, matching.
import { analyzeFile } from '../audio/analyzer';
import { ANALYSIS_VERSION } from '../audio/analysisTypes';
import { IS_DESKTOP } from '../lib/desktop';
import { debounce } from '../lib/format';
import { idbGet, idbSet } from '../lib/idb';
import {
  AUDIO_EXT,
  canPickFolders,
  fileKey,
  pickFiles,
  pickFolder,
  readTags,
  reopenFolders,
  savedFolders,
  type FoundFile,
} from '../library/local';
import { buildMatcher } from '../library/match';
import * as api from '../spotify/api';
import * as auth from '../spotify/auth';
import { onPreviewState } from '../spotify/player';
import { fetchFeatures, type Features } from '../spotify/reccobeats';
import { toast, useLibrary, useSettings, useSpotify, useUi, type LocalTrack, type PlaylistLoad, type SourceId } from './stores';

const files = new Map<string, File>();
export const getFile = (key: string) => files.get(key);

const saveLocals = debounce(() => idbSet('locals', useLibrary.getState().locals), 800);
const saveFeatures = debounce(() => idbSet('features', useLibrary.getState().features), 800);

export function updateLocal(key: string, patch: Partial<LocalTrack>) {
  useLibrary.setState((s) => (s.locals[key] ? { locals: { ...s.locals, [key]: { ...s.locals[key], ...patch } } } : {}));
  saveLocals();
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------- Local files ----------

export async function initLibrary() {
  const [locals, features] = await Promise.all([
    idbGet<Record<string, LocalTrack>>('locals'),
    idbGet<Record<string, Features | null>>('features'),
  ]);
  const fixed: Record<string, LocalTrack> = {};
  for (const [k, t] of Object.entries(locals ?? {})) {
    const stale = !t.analysis || t.analysis.version !== ANALYSIS_VERSION;
    fixed[k] = { ...t, status: t.status === 'error' ? 'error' : stale ? 'pending' : 'done' };
  }
  useLibrary.setState({ locals: fixed, features: features ?? {} });
  const found = await reopenFolders(false);
  if (found.length) await ingest(found, false);
  const folders = await savedFolders();
  useLibrary.setState({ needsReconnect: Object.keys(fixed).length > 0 && !found.length && folders.length > 0 });
  recomputeMatches();
}

async function ingest(found: FoundFile[], announce = true) {
  const lib = useLibrary.getState();
  const locals = { ...lib.locals };
  const available = { ...lib.available };
  const fresh: FoundFile[] = [];
  for (const f of found) {
    const key = fileKey(f.file);
    files.set(key, f.file);
    available[key] = true;
    if (!locals[key]) fresh.push(f);
  }
  useLibrary.setState({ available, needsReconnect: false });
  for (let i = 0; i < fresh.length; i += 8) {
    const batch = fresh.slice(i, i + 8);
    const tags = await Promise.all(batch.map((f) => readTags(f.file)));
    batch.forEach((f, j) => {
      const key = fileKey(f.file);
      locals[key] = { key, path: f.path, ...tags[j], status: 'pending' };
    });
    useLibrary.setState({ locals: { ...locals } });
  }
  saveLocals();
  recomputeMatches();
  pumpAnalysis();
  if (announce) {
    toast(
      fresh.length
        ? `Added ${fresh.length} track${fresh.length === 1 ? '' : 's'}. BPM, key and beatgrids are being worked out in the background.`
        : `${found.length} tracks ready.`,
    );
  }
}

export async function importMusic() {
  const found = canPickFolders() ? await pickFolder() : await pickFiles(true);
  if (found === null) return;
  if (!found.length) return toast('No audio files found there. Supported: MP3, M4A/AAC, WAV, FLAC, OGG, AIFF.', 'error');
  await ingest(found);
}

export async function importDropped(list: File[]) {
  const audio = list.filter((f) => AUDIO_EXT.test(f.name));
  if (!audio.length) return toast('Drop audio files (MP3, M4A, WAV, FLAC, OGG, AIFF) to add them.', 'error');
  await ingest(audio.map((file) => ({ file, path: file.name })));
}

export async function reconnectFolders() {
  const found = await reopenFolders(true);
  if (found.length) await ingest(found);
  else toast('Folder access was not granted, so your files are still offline.', 'error');
}

let pumping = false;
async function pumpAnalysis() {
  if (pumping) return;
  pumping = true;
  let done = 0;
  try {
    for (;;) {
      const lib = useLibrary.getState();
      const pending = Object.values(lib.locals).filter((t) => t.status === 'pending' && lib.available[t.key]);
      if (!pending.length) break;
      useLibrary.setState({ scan: { total: done + pending.length, done, active: true } });
      // Tracks in the playlist on screen go first.
      const matched = new Set(Object.values(lib.matches));
      const t = pending.find((p) => matched.has(p.key)) ?? pending[0];
      updateLocal(t.key, { status: 'analyzing' });
      try {
        const analysis = await analyzeFile(files.get(t.key)!);
        if (useLibrary.getState().locals[t.key]?.status === 'analyzing') updateLocal(t.key, { status: 'done', analysis });
      } catch (e) {
        updateLocal(t.key, { status: 'error', error: errMsg(e) });
      }
      done++;
    }
  } finally {
    pumping = false;
    useLibrary.setState({ scan: { total: done, done, active: false } });
  }
}

export function reanalyze(key: string) {
  updateLocal(key, { status: 'pending', analysis: undefined });
  pumpAnalysis();
}

// ---------- Spotify ----------

export async function initSpotify() {
  onPreviewState((preview) => useSpotify.setState({ preview }));
  const err = await auth.completeLoginFromRedirect();
  if (err) toast(err, 'error');
  if (auth.isLoggedIn()) await loadSpotify();
}

export async function connectSpotify() {
  if (!auth.getClientId()) {
    useUi.setState({ settingsOpen: true });
    toast('Add your Spotify Client ID first, then connect.', 'error');
    return;
  }
  await auth.beginLogin();
  if (IS_DESKTOP) toast('Sign in to Spotify in the browser window that just opened. Djsheer picks it up when you’re done.');
}

export function disconnectSpotify() {
  auth.logout();
  useSpotify.setState({ status: 'disconnected', user: null, likedAvailable: false });
  useLibrary.setState({ playlists: [], tracks: {}, matches: {}, source: 'local', findQuery: '' });
}

async function loadSpotify() {
  useSpotify.setState({ status: 'connecting' });
  try {
    const [user, playlists] = await Promise.all([api.getMe(), api.getMyPlaylists()]);
    useSpotify.setState({ status: 'connected', user, likedAvailable: true });
    useLibrary.setState({ playlists });
  } catch (e) {
    useSpotify.setState({ status: 'disconnected' });
    toast(`Couldn't load your Spotify library: ${errMsg(e)}`, 'error');
  }
}

function setTracks(source: SourceId, v: PlaylistLoad | undefined) {
  useLibrary.setState((s) => {
    const tracks = { ...s.tracks };
    if (v === undefined) delete tracks[source];
    else tracks[source] = v;
    return { tracks };
  });
}

export async function selectSource(source: SourceId, force = false) {
  useLibrary.setState({ source, selected: null });
  if (source === 'local' || source === 'find') return;
  const existing = useLibrary.getState().tracks[source];
  if (!force && (Array.isArray(existing) || existing === 'loading')) return;
  setTracks(source, 'loading');
  try {
    const list = source === 'liked' ? await api.getLikedTracks() : await api.getPlaylistTracks(source.slice(3));
    setTracks(source, list);
    recomputeMatches();
    pumpAnalysis();
    await enrich(list);
  } catch (e) {
    const denied = e instanceof api.SpotifyError && (e.status === 403 || e.status === 404);
    if (source === 'liked' && denied) useSpotify.setState({ likedAvailable: false });
    setTracks(source, {
      error: denied ? 'Spotify only shares the tracks of playlists you own or collaborate on.' : errMsg(e),
    });
  }
}

// ---------- Spotify search ----------

const TRACK_LINK = /(?:spotify:track:|open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/)([A-Za-z0-9]{22})/;
let findSeq = 0;

async function runFind(q: string) {
  const mine = ++findSeq;
  const text = q.trim();
  if (!text) return setTracks('find', undefined);
  setTracks('find', 'loading');
  try {
    const link = TRACK_LINK.exec(text);
    const list = link ? [await api.getTrack(link[1])].filter((t): t is api.SpotifyTrack => !!t) : await api.searchTracks(text);
    if (mine !== findSeq) return;
    setTracks('find', list);
    recomputeMatches();
    await enrich(list);
  } catch (e) {
    if (mine !== findSeq) return;
    setTracks('find', { error: `Spotify search didn’t work: ${errMsg(e)}` });
  }
}

const findSoon = debounce(runFind, 350);

/** Search Spotify's catalogue, or look up a pasted Spotify track link. */
export function searchSpotify(q: string) {
  useLibrary.setState({ findQuery: q });
  findSoon(q);
}

export async function enrich(list: api.SpotifyTrack[]) {
  if (!useSettings.getState().reccobeats) return;
  const feats = useLibrary.getState().features;
  const missing = list.filter((t) => !(t.id in feats)).map((t) => t.id);
  if (!missing.length) return;
  await fetchFeatures(missing, (part) => {
    useLibrary.setState((s) => ({ features: { ...s.features, ...part } }));
    saveFeatures();
  });
}

/** Drop tracks whose files aren't available this session (e.g. dropped files after a reload). */
export function forgetOffline() {
  const { locals, available } = useLibrary.getState();
  const keep = Object.fromEntries(Object.entries(locals).filter(([k]) => available[k]));
  const removed = Object.keys(locals).length - Object.keys(keep).length;
  if (!removed) return;
  useLibrary.setState({ locals: keep });
  saveLocals();
  recomputeMatches();
  toast(`Removed ${removed} offline track${removed === 1 ? '' : 's'}. Drop the files again to bring them back.`);
}

export function recomputeMatches() {
  const lib = useLibrary.getState();
  const match = buildMatcher(
    Object.values(lib.locals).map((l) => ({ key: l.key, title: l.title, artist: l.artist, durationMs: l.durationMs, isrc: l.isrc })),
  );
  const matches: Record<string, string> = {};
  for (const v of Object.values(lib.tracks)) {
    if (!Array.isArray(v)) continue;
    for (const t of v) {
      if (matches[t.id]) continue;
      const k = match({ id: t.id, title: t.title, artists: t.artists, durationMs: t.durationMs, isrc: t.isrc });
      if (k) matches[t.id] = k;
    }
  }
  useLibrary.setState({ matches });
}

export async function savePlaylistToSpotify(name: string, uris: string[]): Promise<string | undefined> {
  const res = await api.createPlaylist(name, 'Ordered for mixing by Djsheer (tempo, key and energy flow).', uris);
  const playlists = await api.getMyPlaylists().catch(() => null);
  if (playlists) useLibrary.setState({ playlists });
  return res.url;
}
