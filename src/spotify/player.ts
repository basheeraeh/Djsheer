// Spotify previews, used only to audition tracks (one stream, never mixed with the decks).
// In the browser they play through the Web Playback SDK. The desktop app can't decode
// Spotify's protected audio, so there they play on the user's own Spotify app instead.
import { IS_DESKTOP } from '../lib/desktop';
import { getAccessToken } from './auth';
import { pausePlayback, SpotifyError, startPlayback } from './api';

export interface PreviewState {
  ready: boolean;
  error: string | null;
  playingUri: string | null;
  paused: boolean;
  position: number;
  duration: number;
}

type Listener = (s: PreviewState) => void;

let player: Spotify.Player | null = null;
let deviceId: string | null = null;
let initPromise: Promise<void> | null = null;
const listeners = new Set<Listener>();
let state: PreviewState = { ready: false, error: null, playingUri: null, paused: true, position: 0, duration: 0 };

function emit(patch: Partial<PreviewState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l(state));
}

export function onPreviewState(l: Listener) {
  listeners.add(l);
  l(state);
  return () => listeners.delete(l);
}

function loadSdk(): Promise<void> {
  if (window.Spotify) return Promise.resolve();
  return new Promise((resolve, reject) => {
    window.onSpotifyWebPlaybackSDKReady = () => resolve();
    const s = document.createElement('script');
    s.src = 'https://sdk.scdn.co/spotify-player.js';
    s.onerror = () => reject(new Error('Could not load the Spotify player. Check your connection.'));
    document.head.appendChild(s);
  });
}

async function init() {
  await loadSdk();
  player = new Spotify.Player({
    name: 'Djsheer preview',
    volume: 0.8,
    getOAuthToken: (cb) => {
      getAccessToken().then(cb, () => cb(''));
    },
  });
  player.addListener('ready', ({ device_id }) => {
    deviceId = device_id;
    emit({ ready: true, error: null });
  });
  player.addListener('not_ready', () => emit({ ready: false }));
  player.addListener('initialization_error', ({ message }) => emit({ error: `Spotify player: ${message}` }));
  player.addListener('authentication_error', () => emit({ error: 'Spotify rejected the session. Connect again.' }));
  player.addListener('account_error', () => emit({ error: 'Spotify previews need a Premium account.' }));
  player.addListener('playback_error', ({ message }) => emit({ error: `Spotify playback: ${message}` }));
  player.addListener('player_state_changed', (s) => {
    if (!s) return emit({ playingUri: null, paused: true });
    emit({
      playingUri: s.track_window.current_track?.uri ?? null,
      paused: s.paused,
      position: s.position / 1000,
      duration: s.duration / 1000,
    });
  });
  const ok = await player.connect();
  if (!ok) throw new Error('Spotify player could not connect.');
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(state.error ?? 'Spotify player did not become ready.')), 12000);
    const off = onPreviewState((s) => {
      if (s.ready) {
        clearTimeout(t);
        off();
        resolve();
      } else if (s.error) {
        clearTimeout(t);
        off();
        reject(new Error(s.error));
      }
    });
  });
}

const NO_DEVICE = 'Open Spotify on this computer or your phone, play anything for a second, then try the preview again.';

async function previewOnSpotifyApp(uri: string, positionSec: number) {
  try {
    await startPlayback(null, uri, positionSec * 1000);
  } catch (e) {
    if (e instanceof SpotifyError && e.status === 404) throw new Error(NO_DEVICE);
    if (e instanceof SpotifyError && e.status === 403) throw new Error('Spotify previews need a Premium account.');
    throw e;
  }
  emit({ ready: true, error: null, playingUri: uri, paused: false, position: positionSec });
}

/** Play a Spotify track in the preview player. Must be called from a user gesture the first time. */
export async function preview(uri: string, positionSec = 0) {
  if (IS_DESKTOP) return previewOnSpotifyApp(uri, positionSec);
  if (!initPromise) {
    initPromise = init().catch((e) => {
      initPromise = null;
      emit({ error: e.message });
      throw e;
    });
  }
  await player?.activateElement();
  await initPromise;
  if (!deviceId) throw new Error('Spotify player is not ready yet.');
  await startPlayback(deviceId, uri, positionSec * 1000);
  emit({ error: null });
}

export async function stopPreview() {
  if (IS_DESKTOP) {
    if (!state.playingUri || state.paused) return;
    emit({ paused: true });
    await pausePlayback().catch(() => undefined);
    return;
  }
  if (player && state.playingUri && !state.paused) await player.pause();
}
