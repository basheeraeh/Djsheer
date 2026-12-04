// Tempo recommendations: where two decks should meet, and which BPMs suit a whole playlist.
import { tempoRelation } from './compat';

export const MAX_STRETCH = 0.06;

export interface MeetPoint {
  bpm: number;
  aStretch: number;
  bStretch: number;
  /** Semitones each track moves without key lock. */
  aSemis: number;
  bSemis: number;
}

const semis = (stretch: number) => 12 * Math.log2(1 + stretch);

/** The tempo that splits the change evenly between two tracks (geometric mean). */
export function meetPoint(aBpm: number, bBpm: number): MeetPoint {
  const rel = tempoRelation(aBpm, bBpm);
  const bAligned = bBpm * rel.multiplier;
  const bpm = Math.sqrt(aBpm * bAligned);
  const aStretch = bpm / aBpm - 1;
  const bStretch = bpm / bAligned - 1;
  return { bpm, aStretch, bStretch, aSemis: semis(aStretch), bSemis: semis(bStretch) };
}

export interface TempoTarget {
  bpm: number;
  fits: number;
  score: number;
}

/** Per-track tempo change needed to reach a target (half/double time allowed). */
export function stretchTo(target: number, bpm: number): { stretch: number; multiplier: number } {
  const rel = tempoRelation(target, bpm);
  return { stretch: rel.stretch, multiplier: rel.multiplier };
}

/**
 * Candidate tempos between 70 and 180 BPM, scored by how many tracks reach them within
 * ±MAX_STRETCH (smaller stretches count more). Each extra suggestion must reach at least one
 * track the earlier ones can't, so the list never repeats the same group at a nearby BPM.
 */
export function bestTempos(bpms: number[], limit = 3): TempoTarget[] {
  if (!bpms.length) return [];
  const scored: (TempoTarget & { members: number[] })[] = [];
  for (let t = 70; t <= 180; t += 0.5) {
    let score = 0;
    const members: number[] = [];
    bpms.forEach((b, i) => {
      const s = Math.abs(stretchTo(t, b).stretch);
      if (s <= MAX_STRETCH) {
        members.push(i);
        score += 1 - s / MAX_STRETCH;
      }
    });
    scored.push({ bpm: t, fits: members.length, score, members });
  }
  scored.sort((a, b) => b.score - a.score);
  const picked: TempoTarget[] = [];
  const covered = new Set<number>();
  for (const c of scored) {
    if (c.fits === 0) break;
    // Skip octave twins (124 vs 62/248 are the same groove) and targets that add no new tracks.
    const twin = picked.some((p) => {
      const r = c.bpm / p.bpm;
      return Math.abs(r - 2) < 0.04 || Math.abs(r - 0.5) < 0.01;
    });
    if (twin || !c.members.some((i) => !covered.has(i))) continue;
    picked.push({ bpm: c.bpm, fits: c.fits, score: c.score });
    c.members.forEach((i) => covered.add(i));
    if (picked.length >= limit) break;
  }
  return picked;
}

/** Histogram of tempos folded into 80–160 BPM so half/double-time tracks share a bin. */
export function tempoHistogram(bpms: number[], bin = 2, lo = 80, hi = 160): { from: number; count: number }[] {
  const bins = Array.from({ length: Math.ceil((hi - lo) / bin) }, (_, i) => ({ from: lo + i * bin, count: 0 }));
  for (let b of bpms) {
    if (!b) continue;
    while (b < lo) b *= 2;
    while (b >= hi) b /= 2;
    bins[Math.min(bins.length - 1, Math.floor((b - lo) / bin))].count++;
  }
  return bins;
}
