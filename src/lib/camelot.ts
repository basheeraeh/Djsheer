// Musical key helpers. Keys are stored as pitch class (0 = C … 11 = B) + mode (1 = major, 0 = minor).

export interface MusicalKey {
  pc: number;
  mode: 0 | 1;
}

const NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

export function keyName(k: MusicalKey): string {
  return NAMES[k.pc] + (k.mode === 1 ? '' : 'm');
}

/** Camelot wheel number (1–12) and letter (A = minor, B = major). */
export function camelot(k: MusicalKey): { num: number; letter: 'A' | 'B' } {
  const majorPc = k.mode === 1 ? k.pc : (k.pc + 3) % 12; // relative major
  const num = (((majorPc * 7) % 12) + 7) % 12 + 1;
  return { num, letter: k.mode === 1 ? 'B' : 'A' };
}

export function camelotLabel(k: MusicalKey): string {
  const c = camelot(k);
  return `${c.num}${c.letter}`;
}

/** Shift a key by semitones (used when tempo changes without key lock). */
export function transpose(k: MusicalKey, semitones: number): MusicalKey {
  return { pc: (((k.pc + semitones) % 12) + 12) % 12, mode: k.mode };
}

/** Hue for a Camelot position, so neighbouring keys get neighbouring colours. */
export function camelotHue(k: MusicalKey): number {
  const { num } = camelot(k);
  return ((num - 1) * 30 + 20) % 360;
}

export type KeyTone = 'perfect' | 'good' | 'ok' | 'clash';

export interface KeyRelation {
  score: number;
  label: string;
  tone: KeyTone;
}

/** How well key b follows key a in a mix, based on the Camelot wheel. */
export function keyRelation(a: MusicalKey, b: MusicalKey): KeyRelation {
  const ca = camelot(a);
  const cb = camelot(b);
  const step = (((cb.num - ca.num) % 12) + 12) % 12; // 0..11 clockwise
  const dist = Math.min(step, 12 - step);
  const sameLetter = ca.letter === cb.letter;

  if (dist === 0 && sameLetter) return { score: 1, label: 'Same key', tone: 'perfect' };
  if (dist === 1 && sameLetter) {
    return { score: 0.92, label: step === 1 ? 'One step up the wheel' : 'One step down the wheel', tone: 'perfect' };
  }
  if (dist === 0) return { score: 0.86, label: ca.letter === 'A' ? 'Relative major' : 'Relative minor', tone: 'perfect' };
  if (dist === 1) return { score: 0.62, label: 'Diagonal mix', tone: 'good' };
  if (dist === 2 && sameLetter) return { score: 0.55, label: step === 2 ? 'Energy boost (+2)' : 'Energy drop (−2)', tone: 'good' };
  if (step === 7 && sameLetter) return { score: 0.45, label: 'Semitone lift', tone: 'ok' };
  if (dist === 3 && sameLetter) return { score: 0.28, label: 'Distant key', tone: 'ok' };
  return { score: 0.12, label: 'Key clash', tone: 'clash' };
}

export function keyFromSpotify(key: number | undefined, mode: number | undefined): MusicalKey | undefined {
  if (key === undefined || key === null || key < 0 || key > 11) return undefined;
  return { pc: key, mode: mode === 0 ? 0 : 1 };
}
