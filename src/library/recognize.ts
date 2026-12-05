// Works out the official name of a track from a messy one, e.g. a file downloaded from YouTube
// called "ARTISTVEVO - Song (Official Music Video) [4K] [dQw4w9WgXcQ]". First the name is tidied
// on its own, then looked up: in Spotify's catalogue when Spotify is connected, otherwise in
// Apple's free iTunes Search (no key needed). Only names are sent, never audio.
import * as api from '../spotify/api';
import { normalize, similarity } from './match';

export interface Recognition {
  title: string;
  artist: string;
  album?: string;
  art?: string;
  isrc?: string;
  spotifyId?: string;
  /** Where the official name came from; 'cleanup' means no catalogue match, just a tidied name. */
  source: 'spotify' | 'itunes' | 'cleanup';
  /** The name before recognition, so it can be undone. */
  original: { title: string; artist: string; album?: string; art?: string; isrc?: string };
}

// Names that YouTube-to-MP3 sites put in front of the file name.
const SITE_PREFIX =
  /^\s*[[(]?\s*(?:y2mate|yt1s|ytmp3|yt5s|y2meta|savefrom|ssyoutube|mp3juices?|onlymp3|notube|x2convert|flvto|loader\.to|tomp3|mp3download|320ytmp3|ytbsaver|ezmp3|cnvmp3|mp3y)(?:\.[a-z]{2,4})?\s*[\])]?\s*[-_–|:]*\s*/i;

// Words inside brackets that describe the video, not the song.
const VIDEO_WORDS =
  /\b(official|video|videoclip|clip|audio|lyrics?|letra|visuali[sz]er|hd|hq|uhd|4k|8k|1080p?|720p?|480p?|mv|m\/v|music video|explicit|clean|out now|free download|premiere|full song|full version|with lyrics|subtitulado|sub español|vevo|topic|kbps|320|128|reupload|new song|\d{4} hit)\b/i;

// Words that mark a different recording; those brackets stay.
const VERSION_WORDS = /\b(remix|mix|edit|dub|vip|bootleg|rework|flip|live|acoustic|cover|instrumental|karaoke|sped up|slowed|reverb|nightcore|extended|version|remaster(ed)?|feat|ft|featuring|with)\b/i;

// yt-dlp puts the video id at the end: "[dQw4w9WgXcQ]". Underscores may have become spaces.
const YT_ID_RE = /\s*[[(]([A-Za-z0-9_ -]{11})[\])]\s*$/;
const hasYtId = (s: string) => {
  const m = YT_ID_RE.exec(s);
  return !!m && !/^[A-Za-z]+( [A-Za-z]+)*$/.test(m[1]) && !m[1].includes('  ');
};
const stripYtId = (s: string) => (hasYtId(s) ? s.replace(YT_ID_RE, '') : s);
/** An artist field that is really a download site's name ("y2mate.com"). */
const siteName = (a: string) => !!a.trim() && SITE_PREFIX.test(`${a.trim()} - `) && `${a.trim()} - `.replace(SITE_PREFIX, '') === '';

/** True when a name carries the marks of a YouTube download. */
export function looksLikeYouTube(title: string, artist: string, path = ''): boolean {
  const file = path.split('/').pop() ?? '';
  if (SITE_PREFIX.test(title) || SITE_PREFIX.test(file) || siteName(artist)) return true;
  if (hasYtId(title) || hasYtId(file.replace(/\.[^.]+$/, ''))) return true;
  if (/(vevo|\s-\s*topic)$/i.test(artist.trim())) return true;
  const brackets = title.match(/[([{][^)\]}]*[)\]}]/g) ?? [];
  if (brackets.some((b) => VIDEO_WORDS.test(b) && !VERSION_WORDS.test(b))) return true;
  if (/\b(official (music )?video|official audio|lyric video|lyrics)\s*$/i.test(title)) return true;
  // "Artist - Song" in the title tag usually means the tags came from a video title.
  return / [-–—] /.test(title) && !artist.trim();
}

/** A local file that came from YouTube, judged by its name now or the name it had before recognition. */
export function fromYouTube(t: { title: string; artist: string; path: string; recognized?: Recognition }): boolean {
  if (looksLikeYouTube(t.title, t.artist, t.path)) return true;
  const o = t.recognized?.original;
  return !!o && looksLikeYouTube(o.title, o.artist, t.path);
}

/** A channel name rather than an artist name: "TaylorSwiftVEVO", "Daft Punk - Topic". */
const channelName = (a: string) => /vevo$|\s-\s*topic$|\bofficial\b|\brecords?\b|\bmusic\b$|\btv$/i.test(a.trim());

const stripChannel = (a: string) =>
  a
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .replace(/\s*official$/i, '')
    .trim();

/** Tidy a messy title and artist without looking anything up. */
export function cleanName(rawTitle: string, rawArtist: string): { title: string; artist: string } {
  let title = stripYtId(rawTitle.replace(SITE_PREFIX, ''));
  let artist = siteName(rawArtist) ? '' : rawArtist.trim();

  // Drop brackets that describe the video; keep "(Bicep Remix)" and "(feat. X)".
  title = title.replace(/\s*[([{]([^)\]}]*)[)\]}]/g, (m, inner: string) => (VIDEO_WORDS.test(inner) && !VERSION_WORDS.test(inner) ? '' : m));
  // Trailing junk without brackets: "| Lyrics", "// Official Video", "#music #dance".
  title = title
    .replace(/\s+(\||\/\/|•)\s+.*$/, '')
    .replace(/(\s+#[\p{L}\p{N}_]+)+\s*$/u, '')
    .replace(/\s+-?\s*(official (music )?video|official audio|official lyric video|lyric video|lyrics?|audio|visuali[sz]er|hd|hq|4k)\s*$/i, '')
    .replace(/[“”"]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // "Artist - Song": split when the tag artist is missing, is a channel, or is the same artist.
  const parts = title.split(/\s+[-–—]\s+/);
  if (parts.length >= 2) {
    const left = parts[0].trim();
    const right = parts.slice(1).join(' - ').trim();
    const sameArtist = artist && (similarity(left, stripChannel(artist)) >= 0.5 || normalize(left).includes(normalize(stripChannel(artist))));
    if (!artist || channelName(artist) || sameArtist) {
      artist = left;
      title = right;
    }
  }
  if (channelName(artist)) artist = stripChannel(artist);
  return { title: title.trim() || rawTitle.trim(), artist: artist.trim() };
}

interface Candidate {
  title: string;
  artist: string;
  album?: string;
  art?: string;
  isrc?: string;
  spotifyId?: string;
  durationMs?: number;
}

// A different recording than the one asked for, unless the asked-for name says so too.
const OTHER_VERSION = ['live', 'remix', 'acoustic', 'instrumental', 'karaoke', 'sped up', 'slowed', 'nightcore', 'cover', 'demo', 'reverb', 'piano version', 'tribute'];

function score(want: { title: string; artist: string; durationMs?: number }, c: Candidate): number {
  const ts = similarity(want.title, c.title);
  const as = want.artist ? Math.max(similarity(want.artist, c.artist), ...c.artist.split(/,|&| and /).map((a) => similarity(want.artist, a))) : 0;
  // With no artist, the title often holds both ("The Weeknd Blinding Lights"), in either order.
  const both = want.artist ? 0 : Math.max(similarity(want.title, `${c.artist} ${c.title}`), similarity(want.title, `${c.title} ${c.artist}`));
  let s = want.artist ? 0.62 * ts + 0.38 * as : 0.9 * Math.max(ts, both);
  const wt = want.title.toLowerCase();
  const ct = c.title.toLowerCase();
  for (const w of OTHER_VERSION) if (ct.includes(w) && !wt.includes(w)) s -= 0.25;
  if (want.durationMs && c.durationMs) {
    // Music videos often run longer than the song, so only a big gap counts against a match.
    const d = Math.abs(want.durationMs - c.durationMs) / 1000;
    s += d <= 4 ? 0.08 : d <= 20 ? 0.03 : d <= 60 ? 0 : -0.12;
  }
  return s;
}

const searchTerm = (t: { title: string; artist: string }) =>
  `${t.artist.split(/,|&| x | feat\.? | ft\.? /i)[0]} ${t.title.replace(/\s*[([].*?(feat|ft)\.?[^)\]]*[)\]]/gi, '').replace(/\s+(feat|ft)\.?\s.*$/i, '')}`.trim();

async function fromSpotify(q: string): Promise<Candidate[]> {
  const list = await api.searchTracks(q);
  return list.map((t) => ({ title: t.title, artist: t.artists.join(', '), album: t.album, art: t.art, isrc: t.isrc, spotifyId: t.id, durationMs: t.durationMs }));
}

async function fromITunes(q: string): Promise<Candidate[]> {
  const res = await fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=10&term=${encodeURIComponent(q)}`);
  if (res.status === 403 || res.status === 429) throw new Error('Apple’s music search is busy. Try again in a minute.');
  if (!res.ok) throw new Error(`Apple’s music search failed (${res.status}).`);
  const body = (await res.json()) as {
    results: { trackName?: string; artistName?: string; collectionName?: string; artworkUrl100?: string; trackTimeMillis?: number }[];
  };
  return body.results
    .filter((r) => r.trackName && r.artistName)
    .map((r) => ({
      title: r.trackName!,
      artist: r.artistName!,
      album: r.collectionName,
      art: r.artworkUrl100?.replace('100x100bb', '96x96bb'),
      durationMs: r.trackTimeMillis,
    }));
}

/**
 * Find the official name of a track. Returns null when nothing changes: no catalogue match and
 * the tidied name is the same as before.
 */
export async function recognize(
  t: { title: string; artist: string; album?: string; art?: string; isrc?: string; durationMs?: number },
  useSpotify: boolean,
): Promise<Recognition | null> {
  const original = { title: t.title, artist: t.artist, album: t.album, art: t.art, isrc: t.isrc };
  const clean = cleanName(t.title, t.artist);
  const want = { ...clean, durationMs: t.durationMs };
  const q = searchTerm(clean);

  let best: Candidate | undefined;
  let bestScore = 0;
  let source: Recognition['source'] = 'cleanup';
  const lookups: [Recognition['source'], (q: string) => Promise<Candidate[]>][] = useSpotify
    ? [['spotify', fromSpotify], ['itunes', fromITunes]]
    : [['itunes', fromITunes]];
  let lastErr: unknown;
  for (const [name, find] of lookups) {
    try {
      // Without an artist, a title-only search is often too vague; also try the raw cleaned title.
      for (const term of clean.artist ? [q] : [q, clean.title]) {
        for (const c of await find(term)) {
          const s = score(want, c);
          if (s > bestScore) {
            bestScore = s;
            best = c;
            source = name;
          }
        }
      }
      if (bestScore >= 0.72) break;
    } catch (e) {
      lastErr = e;
    }
  }

  if (best && bestScore >= 0.72) {
    return {
      title: best.title,
      artist: best.artist,
      album: best.album ?? t.album,
      art: best.art ?? t.art,
      isrc: best.isrc ?? t.isrc,
      spotifyId: best.spotifyId,
      source,
      original,
    };
  }
  if (lastErr && !best) throw lastErr;
  if (clean.title !== t.title || clean.artist !== t.artist) return { ...clean, album: t.album, art: t.art, isrc: t.isrc, source: 'cleanup', original };
  return null;
}
