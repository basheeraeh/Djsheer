// Finds a Spotify track on YouTube with the YouTube Data API (the user's own key) and ranks the
// results so the studio version comes first. Matches are remembered so replays cost no quota.

export interface YtTrack {
  /** Spotify id when there is one; otherwise the lookup is keyed by artist and title. */
  id?: string;
  title: string;
  artist: string;
  durationMs?: number;
}

export interface YtCandidate {
  videoId: string;
  title: string;
  channel: string;
  seconds?: number;
  thumb?: string;
}

export class YouTubeError extends Error {
  constructor(
    message: string,
    readonly reason: 'no-key' | 'key' | 'quota' | 'disabled' | 'network' | 'other',
  ) {
    super(message);
  }
}

const API = 'https://www.googleapis.com/youtube/v3';
const CACHE_KEY = 'djsheer.youtube';
const CACHE_MAX = 400;

type CacheEntry = { at: number; list: YtCandidate[] };

function readCache(): Record<string, CacheEntry> {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
  } catch {
    return {};
  }
}

function writeCache(key: string, list: YtCandidate[]) {
  const all = readCache();
  all[key] = { at: Date.now(), list };
  const keys = Object.keys(all);
  if (keys.length > CACHE_MAX) {
    keys
      .sort((a, b) => all[a].at - all[b].at)
      .slice(0, keys.length - CACHE_MAX)
      .forEach((k) => delete all[k]);
  }
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(all));
  } catch {
    /* storage full: matching still works, it just isn't remembered */
  }
}

const cacheKey = (t: YtTrack) => t.id ?? `${t.artist}|${t.title}`.toLowerCase();

export function cachedMatches(t: YtTrack): YtCandidate[] | null {
  return readCache()[cacheKey(t)]?.list ?? null;
}

/** "Song - Remastered 2011" and "Song (2009 Remaster)" search better without the suffix. */
export function cleanTitle(title: string): string {
  return title
    .replace(/\s+-\s+.*\b(remaster(ed)?|mono|stereo|single version|radio edit)\b.*$/i, '')
    .replace(/\s*[([][^)\]]*\b(remaster(ed)?|mono|stereo)\b[^)\]]*[)\]]/gi, '')
    .trim();
}

export function searchQuery(t: YtTrack): string {
  const artist = t.artist.split(',')[0].trim();
  return `${artist} ${cleanTitle(t.title)}`.trim();
}

export function youtubeSearchUrl(t: YtTrack): string {
  return `https://www.youtube.com/results?search_query=${encodeURIComponent(searchQuery(t))}`;
}

const norm = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const tokens = (s: string) => norm(s).split(' ').filter((w) => w.length > 1 || /\d/.test(w));

// Words that mark a different recording. They only count against a video when the Spotify
// title doesn't contain them too.
const OTHER_VERSION = ['live', 'cover', 'karaoke', 'instrumental', 'remix', 'sped up', 'slowed', 'nightcore', '8d', 'reverb', 'acoustic', 'bass boosted', '1 hour', 'loop', 'reaction', 'tutorial', 'extended', 'mashup', 'piano version'];

export function scoreCandidate(t: YtTrack, c: YtCandidate, rank: number): number {
  const vt = norm(c.title);
  const ch = norm(c.channel);
  const st = norm(t.title);
  let score = (8 - rank) * 0.1;

  const want = tokens(cleanTitle(t.title).replace(/\(.*?\)|\[.*?\]/g, ''));
  if (want.length) score += (3 * want.filter((w) => vt.includes(w)).length) / want.length;

  const artist = norm(t.artist.split(',')[0]);
  if (artist && (vt.includes(artist) || ch.includes(artist))) score += 2;

  if (/ topic$/.test(ch)) score += 2; // YouTube's own copy of the studio release
  if (/official (audio|lyric)/.test(vt)) score += 1.5;
  else if (/official (music )?video/.test(vt)) score += 0.8;
  else if (/lyric/.test(vt)) score += 0.3;

  for (const w of OTHER_VERSION) if (vt.includes(w) && !st.includes(w)) score -= 2.5;

  if (t.durationMs && c.seconds) {
    const d = Math.abs(c.seconds - t.durationMs / 1000);
    score += d <= 3 ? 2 : d <= 10 ? 1 : d <= 25 ? 0 : d <= 90 ? -2 : -4;
  }
  return score;
}

/** ISO 8601 durations as YouTube returns them, e.g. PT3M33S. */
export function parseDuration(iso: string): number | undefined {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return undefined;
  const [, d, h, min, s] = m.map((x) => Number(x || 0));
  return d * 86400 + h * 3600 + min * 60 + s;
}

function decodeEntities(s: string): string {
  return new DOMParser().parseFromString(s, 'text/html').documentElement.textContent ?? s;
}

async function yt<T>(path: string, key: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}&key=${encodeURIComponent(key)}`);
  } catch {
    throw new YouTubeError('Couldn’t reach YouTube. Check your internet connection.', 'network');
  }
  if (res.ok) return res.json() as Promise<T>;
  let reason = '';
  let message = `YouTube search failed (${res.status}).`;
  try {
    const body = await res.json();
    reason = body?.error?.errors?.[0]?.reason ?? body?.error?.details?.[0]?.reason ?? '';
    if (body?.error?.message) message = body.error.message;
  } catch {
    /* no body */
  }
  if (/quota/i.test(reason)) throw new YouTubeError('Today’s YouTube search quota is used up. It resets at midnight Pacific time; tracks you’ve already played still work.', 'quota');
  if (/keyInvalid|API_KEY_INVALID/i.test(reason) || (res.status === 400 && /api key/i.test(message)))
    throw new YouTubeError('YouTube didn’t accept the API key. Check it in Settings.', 'key');
  if (/accessNotConfigured|SERVICE_DISABLED/i.test(reason))
    throw new YouTubeError('Turn on “YouTube Data API v3” in the Google Cloud project your key belongs to, then try again.', 'disabled');
  throw new YouTubeError(message.replace(/<[^>]+>/g, ''), 'other');
}

/** Search YouTube for anything (the YouTube tab). Results are remembered so repeats cost no quota. */
export async function searchYouTube(query: string, key: string): Promise<YtCandidate[]> {
  const q = query.trim();
  const ck = `q:${q.toLowerCase()}`;
  const cached = readCache()[ck]?.list;
  if (cached?.length) return cached;
  if (!key) throw new YouTubeError('Add a YouTube API key in Settings to see YouTube results here.', 'no-key');
  type Search = {
    items: { id: { videoId?: string }; snippet: { title: string; channelTitle: string; thumbnails?: { default?: { url: string } } } }[];
  };
  const found = await yt<Search>(`/search?part=snippet&type=video&videoCategoryId=10&maxResults=12&q=${encodeURIComponent(q)}`, key);
  const list: YtCandidate[] = found.items
    .filter((i) => i.id.videoId)
    .map((i) => ({
      videoId: i.id.videoId!,
      title: decodeEntities(i.snippet.title),
      channel: decodeEntities(i.snippet.channelTitle),
      thumb: i.snippet.thumbnails?.default?.url,
    }));
  if (list.length) {
    try {
      type Videos = { items: { id: string; contentDetails: { duration: string } }[] };
      const v = await yt<Videos>(`/videos?part=contentDetails&id=${list.map((c) => c.videoId).join(',')}`, key);
      const secs = new Map(v.items.map((i) => [i.id, parseDuration(i.contentDetails.duration)]));
      list.forEach((c) => (c.seconds = secs.get(c.videoId)));
    } catch {
      /* show without durations */
    }
    writeCache(ck, list);
  }
  return list;
}

/** Ranked YouTube versions of a track, best first. */
export async function findOnYouTube(t: YtTrack, key: string): Promise<YtCandidate[]> {
  const cached = cachedMatches(t);
  if (cached?.length) return cached;
  if (!key) throw new YouTubeError('Add a YouTube API key in Settings to play tracks inside Djsheer.', 'no-key');

  type Search = { items: { id: { videoId?: string }; snippet: { title: string; channelTitle: string } }[] };
  const q = encodeURIComponent(searchQuery(t));
  const found = await yt<Search>(`/search?part=snippet&type=video&videoEmbeddable=true&maxResults=8&q=${q}`, key);
  const list: YtCandidate[] = found.items
    .filter((i) => i.id.videoId)
    .map((i) => ({ videoId: i.id.videoId!, title: decodeEntities(i.snippet.title), channel: decodeEntities(i.snippet.channelTitle) }));
  if (!list.length) return [];

  // Durations cost one unit for the whole batch and catch extended mixes and live cuts.
  try {
    type Videos = { items: { id: string; contentDetails: { duration: string } }[] };
    const v = await yt<Videos>(`/videos?part=contentDetails&id=${list.map((c) => c.videoId).join(',')}`, key);
    const secs = new Map(v.items.map((i) => [i.id, parseDuration(i.contentDetails.duration)]));
    list.forEach((c) => (c.seconds = secs.get(c.videoId)));
  } catch {
    /* rank without durations */
  }

  const ranked = list
    .map((c, i) => ({ c, s: scoreCandidate(t, c, i) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
  writeCache(cacheKey(t), ranked);
  return ranked;
}
