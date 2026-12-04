// Spotify Web API calls (post–February 2026 endpoint set: /playlists/{id}/items, POST /me/playlists).
import { getAccessToken } from './auth';
import { sleep } from '../lib/format';

const BASE = 'https://api.spotify.com/v1';

export class SpotifyError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function sp<T>(path: string, init: RequestInit = {}, attempt = 0): Promise<T> {
  const token = await getAccessToken(attempt > 0);
  const res = await fetch(path.startsWith('http') ? path : BASE + path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
  });
  if (res.status === 401 && attempt === 0) return sp<T>(path, init, 1);
  if (res.status === 429 && attempt < 4) {
    const wait = Number(res.headers.get('Retry-After') || '2');
    await sleep(Math.min(30, wait) * 1000);
    return sp<T>(path, init, attempt + 1);
  }
  if (!res.ok) {
    let msg = `Spotify request failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.error?.message) msg = body.error.message;
    } catch {
      /* no body */
    }
    throw new SpotifyError(msg, res.status);
  }
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

interface Paging<T> {
  items: T[];
  next: string | null;
  total: number;
}

async function all<T>(first: string): Promise<T[]> {
  const out: T[] = [];
  let url: string | null = first;
  while (url) {
    const page: Paging<T> = await sp<Paging<T>>(url);
    out.push(...page.items);
    url = page.next;
  }
  return out;
}

export interface SpotifyUser {
  id: string;
  display_name: string | null;
  images?: { url: string }[];
}

export interface SpotifyPlaylist {
  id: string;
  name: string;
  owner: { id: string; display_name?: string };
  collaborative: boolean;
  image?: string;
  total: number;
}

export interface SpotifyTrack {
  id: string;
  uri: string;
  title: string;
  artists: string[];
  album: string;
  durationMs: number;
  art?: string;
  artLarge?: string;
  isrc?: string;
}

interface RawTrack {
  id: string | null;
  uri: string;
  type?: string;
  is_local?: boolean;
  name: string;
  duration_ms: number;
  artists?: { name: string }[];
  album?: { name: string; images?: { url: string; width?: number }[] };
  external_ids?: { isrc?: string };
}

function toTrack(t: RawTrack): SpotifyTrack | null {
  if (!t || !t.id || t.is_local || (t.type && t.type !== 'track')) return null;
  const imgs = [...(t.album?.images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return {
    id: t.id,
    uri: t.uri,
    title: t.name,
    artists: (t.artists ?? []).map((a) => a.name),
    album: t.album?.name ?? '',
    durationMs: t.duration_ms,
    art: imgs.find((i) => (i.width ?? 0) >= 60)?.url ?? imgs[0]?.url,
    artLarge: imgs.find((i) => (i.width ?? 0) >= 280)?.url ?? imgs[imgs.length - 1]?.url,
    isrc: t.external_ids?.isrc,
  };
}

export const getMe = () => sp<SpotifyUser>('/me');

export async function getMyPlaylists(): Promise<SpotifyPlaylist[]> {
  type Raw = {
    id: string;
    name: string;
    owner: { id: string; display_name?: string };
    collaborative: boolean;
    images?: { url: string; width?: number }[] | null;
    items?: { total: number };
    tracks?: { total: number };
  };
  const raw = await all<Raw | null>('/me/playlists?limit=50');
  return raw
    .filter((p): p is Raw => !!p)
    .map((p) => {
      const imgs = [...(p.images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
      return {
        id: p.id,
        name: p.name,
        owner: p.owner,
        collaborative: p.collaborative,
        image: imgs.find((i) => (i.width ?? 300) >= 60)?.url ?? imgs[0]?.url,
        total: p.items?.total ?? p.tracks?.total ?? 0,
      };
    });
}

export async function getPlaylistTracks(id: string): Promise<SpotifyTrack[]> {
  type Entry = { item?: RawTrack; track?: RawTrack };
  const entries = await all<Entry>(`/playlists/${id}/items?limit=50&additional_types=track`);
  return entries.map((e) => toTrack((e.item ?? e.track) as RawTrack)).filter((t): t is SpotifyTrack => !!t);
}

export async function getLikedTracks(): Promise<SpotifyTrack[]> {
  type Entry = { track?: RawTrack; item?: RawTrack };
  const entries = await all<Entry>('/me/tracks?limit=50');
  return entries.map((e) => toTrack((e.track ?? e.item) as RawTrack)).filter((t): t is SpotifyTrack => !!t);
}

/** Catalogue search. Development-mode apps get at most 10 results per request. */
export async function searchTracks(q: string): Promise<SpotifyTrack[]> {
  const res = await sp<{ tracks?: { items: RawTrack[] } }>(`/search?type=track&limit=10&q=${encodeURIComponent(q)}`);
  return (res.tracks?.items ?? []).map(toTrack).filter((t): t is SpotifyTrack => !!t);
}

export async function getTrack(id: string): Promise<SpotifyTrack | null> {
  return toTrack(await sp<RawTrack>(`/tracks/${encodeURIComponent(id)}`));
}

export async function createPlaylist(name: string, description: string, uris: string[]): Promise<{ id: string; url?: string }> {
  const pl = await sp<{ id: string; external_urls?: { spotify?: string } }>('/me/playlists', {
    method: 'POST',
    body: JSON.stringify({ name, description, public: false }),
  });
  for (let i = 0; i < uris.length; i += 100) {
    await sp(`/playlists/${pl.id}/items`, { method: 'POST', body: JSON.stringify({ uris: uris.slice(i, i + 100) }) });
  }
  return { id: pl.id, url: pl.external_urls?.spotify };
}

/** Play a track on a device, or on the user's active Spotify device when none is given. */
export async function startPlayback(deviceId: string | null, uri: string, positionMs = 0) {
  await sp(`/me/player/play${deviceId ? `?device_id=${encodeURIComponent(deviceId)}` : ''}`, {
    method: 'PUT',
    body: JSON.stringify({ uris: [uri], position_ms: Math.max(0, Math.round(positionMs)) }),
  });
}

export async function pausePlayback() {
  await sp('/me/player/pause', { method: 'PUT' });
}
