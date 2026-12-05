// Matches Spotify tracks to local audio files (ISRC first, then fuzzy title/artist).

const NOISE = [
  /\b(feat|ft|featuring|with)\.?\s.+$/,
  /\b(remaster(ed)?|\d{4} remaster(ed)?|radio edit|extended mix|original mix|club mix|explicit|clean|mono|stereo|single version|album version)\b/g,
];

export function normalize(s: string): string {
  let t = s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[([{]\s*(feat|ft|featuring)\.?[^)\]}]*[)\]}]/g, ' ');
  // Strip bracketed noise like "(Remastered 2011)" but keep "(Bicep Remix)".
  t = t.replace(/[([{]([^)\]}]*)[)\]}]/g, (_, inner: string) => (/\b(remix|edit|dub|vip|bootleg|rework|flip)\b/.test(inner) && !/radio edit/.test(inner) ? ` ${inner} ` : ' '));
  t = t.replace(/\s-\s(.*)$/, (_, tail: string) => (/\b(remix|dub|vip|bootleg|rework|flip)\b/.test(tail) ? ` ${tail}` : ''));
  for (const re of NOISE) t = t.replace(re, ' ');
  return t.replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

const tokens = (s: string) => new Set(s.split(' ').filter(Boolean));

/** Word overlap of two names after normalising, 0..1. */
export function similarity(a: string, b: string): number {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  return na === nb ? 1 : dice(tokens(na), tokens(nb));
}

function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return (2 * inter) / (a.size + b.size);
}

export interface MatchCandidate {
  key: string;
  title: string;
  artist: string;
  durationMs?: number;
  isrc?: string;
}

export interface MatchTarget {
  id: string;
  title: string;
  artists: string[];
  durationMs: number;
  isrc?: string;
}

interface Prepared {
  key: string;
  title: Set<string>;
  artist: Set<string>;
  titleStr: string;
  durationMs?: number;
}

export function buildMatcher(locals: MatchCandidate[]) {
  const byIsrc = new Map<string, string>();
  const prepared: Prepared[] = [];
  for (const l of locals) {
    if (l.isrc) byIsrc.set(l.isrc.toUpperCase(), l.key);
    const titleStr = normalize(l.title);
    prepared.push({ key: l.key, title: tokens(titleStr), artist: tokens(normalize(l.artist)), titleStr, durationMs: l.durationMs });
  }
  return (t: MatchTarget): string | undefined => {
    if (t.isrc) {
      const hit = byIsrc.get(t.isrc.toUpperCase());
      if (hit) return hit;
    }
    const titleStr = normalize(t.title);
    const title = tokens(titleStr);
    const artist = tokens(normalize(t.artists.join(' ')));
    let best: string | undefined;
    let bestScore = 0;
    for (const p of prepared) {
      const ts = p.titleStr === titleStr ? 1 : dice(title, p.title);
      if (ts < 0.6) continue;
      const as = p.artist.size ? dice(artist, p.artist) || (([...p.artist].some((a) => artist.has(a)) ? 0.5 : 0)) : 0.4;
      let score = 0.65 * ts + 0.35 * as;
      if (p.durationMs && Math.abs(p.durationMs - t.durationMs) < 6000) score += 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = p.key;
      }
    }
    return bestScore >= 0.74 ? best : undefined;
  };
}
