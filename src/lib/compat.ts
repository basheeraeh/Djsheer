// Transition scoring and set ordering.
import { keyRelation, transpose, type KeyRelation, type MusicalKey } from './camelot';

export interface MixTrack {
  uid: string;
  bpm?: number;
  key?: MusicalKey;
  energy?: number; // 0..1
}

export interface TempoRelation {
  /** Multiplier applied to b's BPM to land near a's (0.5, 1 or 2 for half/double time). */
  multiplier: number;
  /** Signed tempo change b needs, as a fraction (0.02 = speed b up by 2%). */
  stretch: number;
  score: number;
}

export function tempoRelation(aBpm: number, bBpm: number): TempoRelation {
  let best = { multiplier: 1, stretch: Infinity };
  for (const m of [1, 2, 0.5]) {
    const stretch = aBpm / (bBpm * m) - 1;
    if (Math.abs(stretch) < Math.abs(best.stretch)) best = { multiplier: m, stretch };
  }
  const penalty = best.multiplier === 1 ? 1 : 0.85;
  const score = Math.exp(-((best.stretch / 0.05) ** 2)) * penalty;
  return { ...best, score };
}

export type Verdict = 'perfect' | 'good' | 'workable' | 'rough';

export interface Transition {
  score: number;
  verdict: Verdict;
  tempo?: TempoRelation;
  key?: KeyRelation & { semitoneShift: number };
  energyDelta?: number;
  missing: boolean;
}

export interface ScoreOptions {
  /** Without key lock, speeding a track up also raises its pitch; account for it. */
  keylock?: boolean;
  /** Weight toward rising energy (used by the "build" ordering). */
  build?: boolean;
}

export function scoreTransition(a: MixTrack, b: MixTrack, opts: ScoreOptions = {}): Transition {
  let tempoScore = 0.5;
  let keyScore = 0.5;
  let energyScore = 0.6;
  let tempo: TempoRelation | undefined;
  let key: Transition['key'];
  let energyDelta: number | undefined;
  let missing = false;

  if (a.bpm && b.bpm) {
    tempo = tempoRelation(a.bpm, b.bpm);
    tempoScore = tempo.score;
  } else missing = true;

  if (a.key && b.key) {
    let shift = 0;
    if (!opts.keylock && tempo && Math.abs(tempo.stretch) < 0.12) {
      shift = Math.round(12 * Math.log2(1 + tempo.stretch));
    }
    const effective = shift ? transpose(b.key, shift) : b.key;
    key = { ...keyRelation(a.key, effective), semitoneShift: shift };
    keyScore = key.score;
  } else missing = true;

  if (a.energy !== undefined && b.energy !== undefined) {
    const d = b.energy - a.energy;
    energyDelta = d;
    if (opts.build) {
      energyScore = d >= 0 ? 1 - Math.max(0, d - 0.2) * 2 : Math.max(0, 1 - -d * 3);
    } else {
      energyScore = d >= 0 ? 1 - Math.max(0, d - 0.15) * 2 : 1 - -d * 1.6;
    }
    energyScore = Math.min(1, Math.max(0, energyScore));
  }

  const we = opts.build ? 0.3 : 0.15;
  const score = (1 - we) * (0.53 * tempoScore + 0.47 * keyScore) + we * energyScore;
  const verdict: Verdict = score >= 0.8 ? 'perfect' : score >= 0.62 ? 'good' : score >= 0.42 ? 'workable' : 'rough';
  return { score, verdict, tempo, key, energyDelta, missing };
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  perfect: 'Seamless',
  good: 'Smooth',
  workable: 'Needs care',
  rough: 'Rough',
};

export type SortMode = 'flow' | 'build' | 'tempo';

/**
 * Orders tracks so that each transition is as smooth as possible (an open travelling-salesman
 * path over transition scores): multi-start greedy, then 2-opt and or-opt refinement.
 * Tracks without tempo or key data go to the end in their original order.
 */
export function orderSet<T extends MixTrack>(tracks: T[], mode: SortMode, opts: ScoreOptions = {}): T[] {
  const known = tracks.filter((t) => t.bpm && t.key);
  const unknown = tracks.filter((t) => !(t.bpm && t.key));
  if (mode === 'tempo') {
    const sorted = [...known].sort((a, b) => a.bpm! - b.bpm! || (a.energy ?? 0) - (b.energy ?? 0));
    return [...sorted, ...unknown];
  }
  const n = known.length;
  if (n <= 2) return [...known, ...unknown];

  const build = mode === 'build';
  const S = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i !== j) S[i * n + j] = scoreTransition(known[i], known[j], { ...opts, build }).score;
    }
  }

  const pathScore = (p: number[]) => {
    let s = 0;
    for (let i = 0; i + 1 < p.length; i++) s += S[p[i] * n + p[i + 1]];
    return s;
  };

  // Candidate starting points: in build mode, the calmest tracks; otherwise a spread.
  const idx = [...Array(n).keys()];
  let starts: number[];
  if (build) {
    starts = [...idx].sort((a, b) => (known[a].energy ?? 0.5) - (known[b].energy ?? 0.5)).slice(0, Math.min(n, 8));
  } else {
    starts = n <= 60 ? idx : idx.filter((_, i) => i % Math.ceil(n / 40) === 0);
  }

  let best: number[] = [];
  let bestScore = -Infinity;
  for (const s of starts) {
    const used = new Uint8Array(n);
    const p = [s];
    used[s] = 1;
    for (let k = 1; k < n; k++) {
      const cur = p[p.length - 1];
      let nb = -1;
      let nbs = -Infinity;
      for (let j = 0; j < n; j++) {
        if (!used[j] && S[cur * n + j] > nbs) {
          nbs = S[cur * n + j];
          nb = j;
        }
      }
      p.push(nb);
      used[nb] = 1;
    }
    const sc = pathScore(p);
    if (sc > bestScore) {
      bestScore = sc;
      best = p;
    }
  }

  const deadline = performance.now() + 250;
  let p = best;
  let improved = true;
  while (improved && performance.now() < deadline) {
    improved = false;
    // 2-opt: reverse p[i..j]. Asymmetric scores, so internal edges are re-evaluated via prefix sums.
    const fwd = new Float64Array(n);
    const rev = new Float64Array(n);
    for (let k = 1; k < n; k++) {
      fwd[k] = fwd[k - 1] + S[p[k - 1] * n + p[k]];
      rev[k] = rev[k - 1] + S[p[k] * n + p[k - 1]];
    }
    outer: for (let i = 0; i < n - 1; i++) {
      for (let j = i + 1; j < n; j++) {
        const before = (i > 0 ? S[p[i - 1] * n + p[i]] : 0) + (j < n - 1 ? S[p[j] * n + p[j + 1]] : 0) + (fwd[j] - fwd[i]);
        const after = (i > 0 ? S[p[i - 1] * n + p[j]] : 0) + (j < n - 1 ? S[p[i] * n + p[j + 1]] : 0) + (rev[j] - rev[i]);
        if (after > before + 1e-9) {
          p = [...p.slice(0, i), ...p.slice(i, j + 1).reverse(), ...p.slice(j + 1)];
          improved = true;
          break outer;
        }
      }
    }
    if (improved) continue;
    // Or-opt: move a run of 1–3 tracks elsewhere.
    const base = pathScore(p);
    search: for (let len = 1; len <= 3; len++) {
      for (let i = 0; i + len <= n; i++) {
        const seg = p.slice(i, i + len);
        const rest = [...p.slice(0, i), ...p.slice(i + len)];
        for (let at = 0; at <= rest.length; at++) {
          if (at === i) continue;
          const cand = [...rest.slice(0, at), ...seg, ...rest.slice(at)];
          if (pathScore(cand) > base + 1e-9) {
            p = cand;
            improved = true;
            break search;
          }
        }
        if (performance.now() > deadline) break search;
      }
    }
  }

  if (build) {
    // Keep the build direction: if the path ends calmer than it starts, flip it when that costs little.
    const first = known[p[0]].energy ?? 0.5;
    const last = known[p[n - 1]].energy ?? 0.5;
    const reversed = [...p].reverse();
    if (last < first && pathScore(reversed) >= pathScore(p) * 0.97) p = reversed;
  }

  return [...p.map((i) => known[i]), ...unknown];
}

/** Rank candidates by how well they follow the reference track. */
export function suggestNext<T extends MixTrack>(ref: MixTrack, candidates: T[], opts: ScoreOptions = {}, limit = 30) {
  return candidates
    .filter((c) => c.uid !== ref.uid)
    .map((c) => ({ track: c, t: scoreTransition(ref, c, opts) }))
    .sort((a, b) => Number(a.t.missing) - Number(b.t.missing) || b.t.score - a.t.score)
    .slice(0, limit);
}
