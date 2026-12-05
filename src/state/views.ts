// A single row model for library tables, suggestions and the set builder, whatever the source.
import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { keyFromSpotify } from '../lib/camelot';
import type { MixTrack } from '../lib/compat';
import { fromYouTube, type Recognition } from '../library/recognize';
import type { SpotifyTrack } from '../spotify/api';
import { useLibrary, type LocalTrack, type SourceId } from './stores';

export interface ViewTrack extends MixTrack {
  uid: string;
  title: string;
  artist: string;
  album?: string;
  durationMs?: number;
  art?: string;
  localKey?: string;
  /** A local file is available this session, so it can go on a deck. */
  playable: boolean;
  spotifyId?: string;
  spotifyUri?: string;
  dataFrom: 'analysis' | 'reccobeats' | null;
  status?: LocalTrack['status'];
  /** Set when the file's messy name was replaced with an official one. */
  recognized?: Recognition;
}

type LibSlice = Pick<ReturnType<typeof useLibrary.getState>, 'locals' | 'available' | 'tracks' | 'features' | 'matches'>;

export function localView(t: LocalTrack, available: boolean): ViewTrack {
  const a = t.analysis;
  return {
    uid: `l:${t.key}`,
    title: t.title,
    artist: t.artist,
    album: t.album,
    durationMs: t.durationMs ?? (a ? a.duration * 1000 : undefined),
    art: t.art,
    localKey: t.key,
    playable: available,
    bpm: a?.bpm,
    key: a?.key ? { pc: a.key.pc, mode: a.key.mode } : undefined,
    energy: a?.energy,
    dataFrom: a ? 'analysis' : null,
    status: t.status,
    recognized: t.recognized,
  };
}

export function spotifyView(t: SpotifyTrack, lib: LibSlice): ViewTrack {
  const lk = lib.matches[t.id];
  const local = lk ? lib.locals[lk] : undefined;
  const a = local?.analysis;
  const f = lib.features[t.id];
  const base = {
    uid: `s:${t.id}`,
    title: t.title,
    artist: t.artists.join(', '),
    album: t.album,
    durationMs: t.durationMs,
    art: t.art ?? local?.art,
    spotifyId: t.id,
    spotifyUri: t.uri,
    localKey: lk,
    playable: !!(lk && lib.available[lk]),
    status: local?.status,
  };
  if (a) {
    return { ...base, bpm: a.bpm, key: a.key ? { pc: a.key.pc, mode: a.key.mode } : undefined, energy: a.energy, dataFrom: 'analysis' };
  }
  if (f) {
    return { ...base, bpm: f.tempo || undefined, key: keyFromSpotify(f.key, f.mode), energy: f.energy, dataFrom: 'reccobeats' };
  }
  return { ...base, dataFrom: null };
}

export function sourceTracks(lib: LibSlice, source: SourceId): ViewTrack[] {
  if (source === 'local') return Object.values(lib.locals).map((t) => localView(t, !!lib.available[t.key]));
  if (source === 'youtube') return Object.values(lib.locals).filter(fromYouTube).map((t) => localView(t, !!lib.available[t.key]));
  const loaded = lib.tracks[source];
  if (!Array.isArray(loaded)) return [];
  return loaded.map((t) => spotifyView(t, lib));
}

const pick = (s: LibSlice): LibSlice => ({
  locals: s.locals,
  available: s.available,
  tracks: s.tracks,
  features: s.features,
  matches: s.matches,
});

export function useSourceTracks(source: SourceId): ViewTrack[] {
  const lib = useLibrary(useShallow(pick));
  return useMemo(() => sourceTracks(lib, source), [lib, source]);
}

/** allKnownTracks as a hook that updates with the library. */
export function useAllKnownTracks(enabled = true): ViewTrack[] {
  const lib = useLibrary(useShallow(pick));
  return useMemo(() => (enabled ? allKnownTracks(lib) : []), [lib, enabled]);
}

export function getView(uid: string): ViewTrack | undefined {
  const lib = useLibrary.getState();
  if (uid.startsWith('l:')) {
    const t = lib.locals[uid.slice(2)];
    return t && localView(t, !!lib.available[t.key]);
  }
  if (uid.startsWith('s:')) {
    const id = uid.slice(2);
    for (const v of Object.values(lib.tracks)) {
      if (!Array.isArray(v)) continue;
      const t = v.find((x) => x.id === id);
      if (t) return spotifyView(t, lib);
    }
  }
  return undefined;
}

/** Every track we know about (local library + loaded Spotify sources), de-duplicated by local file. */
export function allKnownTracks(lib: LibSlice = useLibrary.getState()): ViewTrack[] {
  const seen = new Set<string>();
  const out: ViewTrack[] = [];
  for (const src of Object.keys(lib.tracks) as SourceId[]) {
    for (const v of sourceTracks(lib, src)) {
      if (seen.has(v.uid) || (v.localKey && seen.has(`l:${v.localKey}`))) continue;
      seen.add(v.uid);
      if (v.localKey) seen.add(`l:${v.localKey}`);
      out.push(v);
    }
  }
  for (const v of sourceTracks(lib, 'local')) if (!seen.has(v.uid)) out.push(v);
  return out;
}
