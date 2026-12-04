// Tempo / key / energy for Spotify tracks via the public ReccoBeats API.
// (Spotify's own audio-features endpoint is closed to new apps.)
import { sleep } from '../lib/format';

export interface Features {
  tempo: number;
  key: number; // pitch class, -1 if unknown
  mode: number; // 1 major, 0 minor
  energy: number;
  danceability: number;
  valence: number;
  loudness: number;
}

const CHUNK = 40;

async function fetchChunk(ids: string[], attempt = 0): Promise<Record<string, Features>> {
  const res = await fetch(`https://api.reccobeats.com/v1/audio-features?ids=${ids.join(',')}`, {
    headers: { Accept: 'application/json' },
  });
  if (res.status === 429 && attempt < 4) {
    await sleep(Math.min(20, Number(res.headers.get('Retry-After') || '3')) * 1000);
    return fetchChunk(ids, attempt + 1);
  }
  if (!res.ok) throw new Error(`ReccoBeats request failed (${res.status})`);
  const body = (await res.json()) as { content?: (Features & { href?: string })[] };
  const out: Record<string, Features> = {};
  for (const f of body.content ?? []) {
    const id = f.href?.match(/track\/([A-Za-z0-9]+)/)?.[1];
    if (!id) continue;
    out[id] = {
      tempo: f.tempo,
      key: f.key,
      mode: f.mode,
      energy: f.energy,
      danceability: f.danceability,
      valence: f.valence,
      loudness: f.loudness,
    };
  }
  return out;
}

/** Looks up features; ids with no data come back as null so they aren't requested again. */
export async function fetchFeatures(
  ids: string[],
  onProgress?: (partial: Record<string, Features | null>) => void,
): Promise<Record<string, Features | null>> {
  const all: Record<string, Features | null> = {};
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    try {
      const found = await fetchChunk(chunk);
      const part: Record<string, Features | null> = {};
      for (const id of chunk) part[id] = found[id] ?? null;
      Object.assign(all, part);
      onProgress?.(part);
    } catch {
      // Network or service trouble: leave these unknown and try again next time.
    }
  }
  return all;
}
