import { Disc3 } from 'lucide-react';
import { camelotHue, camelotLabel, keyName, type MusicalKey } from '../lib/camelot';
import { VERDICT_LABEL, type Verdict } from '../lib/compat';

export function KeyChip({ k, size = 'md' }: { k?: MusicalKey; size?: 'sm' | 'md' }) {
  if (!k) return <span className={`keychip keychip-${size} empty`}>—</span>;
  const hue = camelotHue(k);
  return (
    <span className={`keychip keychip-${size}`} style={{ ['--h' as string]: hue }} title={`${keyName(k)} (Camelot ${camelotLabel(k)})`}>
      {camelotLabel(k)}
    </span>
  );
}

export function EnergyBar({ value }: { value?: number }) {
  if (value === undefined) return <span className="energy empty">—</span>;
  const level = Math.max(1, Math.round(value * 10));
  return (
    <span className="energy" title={`Energy ${level} of 10`}>
      <span className="energy-fill" style={{ width: `${level * 10}%` }} />
    </span>
  );
}

export function VerdictTag({ verdict }: { verdict: Verdict }) {
  return <span className={`verdict v-${verdict}`}>{VERDICT_LABEL[verdict]}</span>;
}

export function Art({ src, size = 36 }: { src?: string; size?: number }) {
  return src ? (
    <img className="art" src={src} width={size} height={size} alt="" loading="lazy" draggable={false} />
  ) : (
    <span className="art art-empty" style={{ width: size, height: size }}>
      <Disc3 size={size * 0.5} strokeWidth={1.5} />
    </span>
  );
}

export const DRAG_TYPE = 'application/x-djsheer-track';
