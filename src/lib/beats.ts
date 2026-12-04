// Beatgrid arithmetic. All positions are in track seconds.

export interface Grid {
  bpm: number;
  firstBeat: number;
  downbeat: number;
}

export const beatLen = (g: Grid) => 60 / g.bpm;

export const beatIndex = (g: Grid, pos: number) => (pos - g.firstBeat) / beatLen(g);

export const beatTime = (g: Grid, k: number) => g.firstBeat + k * beatLen(g);

export const nearestBeat = (g: Grid, pos: number) => beatTime(g, Math.round(beatIndex(g, pos)));

export const beatFloor = (g: Grid, pos: number) => beatTime(g, Math.floor(beatIndex(g, pos) + 1e-6));

/** Fractional position within the current beat, 0..1. */
export function beatPhase(g: Grid, pos: number): number {
  const i = beatIndex(g, pos);
  return i - Math.floor(i);
}

/** Bar number (from 0) whose start is at or before pos. */
export function barIndex(g: Grid, pos: number): number {
  return Math.floor((beatIndex(g, pos) - g.downbeat) / 4 + 1e-6);
}

export const barTime = (g: Grid, j: number) => beatTime(g, g.downbeat + 4 * j);

export const downbeatAtOrBefore = (g: Grid, pos: number) => barTime(g, barIndex(g, pos));

export function downbeatAtOrAfter(g: Grid, pos: number): number {
  const j = barIndex(g, pos);
  const t = barTime(g, j);
  return t >= pos - 1e-6 ? t : barTime(g, j + 1);
}

/** Signed beat-phase difference (in beats, -0.5..0.5) to apply to `mine` so it lines up with `other`. */
export function phaseOffset(mine: number, other: number): number {
  let d = other - mine;
  d -= Math.round(d);
  return d;
}
