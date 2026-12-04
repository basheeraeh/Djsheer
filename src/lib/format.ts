export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function formatTime(sec: number, showTenths = false): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const base = `${m}:${s.toString().padStart(2, '0')}`;
  return showTenths ? `${base}.${Math.floor((sec * 10) % 10)}` : base;
}

export function formatBpm(bpm?: number, digits = 1): string {
  return bpm ? bpm.toFixed(digits) : '—';
}

export function formatPct(fraction: number, digits = 1): string {
  const v = fraction * 100;
  const sign = v > 0.05 ? '+' : v < -0.05 ? '−' : '±';
  return `${sign}${Math.abs(v).toFixed(digits)}%`;
}

export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  return (...a: A) => {
    if (t) clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
