// Waveform drawing shared by the phase lanes and deck overviews.
import type { WaveDetail } from '../audio/analysisTypes';

export const PALETTE = {
  0: { low: '#a4520f', mid: '#ffb23f', high: '#fff2da', line: '#ffb23f', glow: 'rgba(255,178,63,0.35)' },
  1: { low: '#1d5aa8', mid: '#5fd0ff', high: '#e8f8ff', line: '#5fd0ff', glow: 'rgba(95,208,255,0.35)' },
} as const;

export interface Binned {
  bps: number; // bins per second
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

const cache = new WeakMap<WaveDetail, Map<number, Binned>>();

/** Resample the detail envelope to `bps` bins per second, keeping peaks. */
export function binned(d: WaveDetail, bps: number): Binned {
  const key = Math.max(1, Math.round(bps * 4) / 4);
  let m = cache.get(d);
  if (!m) cache.set(d, (m = new Map()));
  const hit = m.get(key);
  if (hit) return hit;
  const n = Math.max(1, Math.ceil((d.low.length / d.rate) * key));
  const out: Binned = { bps: key, low: new Uint8Array(n), mid: new Uint8Array(n), high: new Uint8Array(n) };
  const ratio = d.rate / key;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * ratio);
    const b = Math.max(a + 1, Math.floor((i + 1) * ratio));
    let l = 0;
    let mi = 0;
    let h = 0;
    for (let j = a; j < b && j < d.low.length; j++) {
      if (d.low[j] > l) l = d.low[j];
      if (d.mid[j] > mi) mi = d.mid[j];
      if (d.high[j] > h) h = d.high[j];
    }
    out.low[i] = l;
    out.mid[i] = mi;
    out.high[i] = h;
  }
  if (m.size > 6) m.delete(m.keys().next().value!);
  m.set(key, out);
  return out;
}

/**
 * Draw a mirrored three-band waveform for track time [t0, t1] into [x, x+w] × [y, y+h].
 * Bins sit on absolute track time so scrolling stays steady.
 */
export function drawBands(
  g: CanvasRenderingContext2D,
  b: Binned,
  deck: 0 | 1,
  t0: number,
  t1: number,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const pal = PALETTE[deck];
  const mid = y + h / 2;
  const amp = h / 2 - 1;
  const pxPerSec = w / (t1 - t0);
  const binW = pxPerSec / b.bps;
  const i0 = Math.max(0, Math.floor(t0 * b.bps));
  const i1 = Math.min(b.low.length - 1, Math.ceil(t1 * b.bps));
  const bw = Math.max(1, binW + 0.35);
  const layers: [Uint8Array, string, number][] = [
    [b.low, pal.low, 1],
    [b.mid, pal.mid, 0.78],
    [b.high, pal.high, 0.5],
  ];
  for (const [arr, color, scale] of layers) {
    g.fillStyle = color;
    g.beginPath();
    for (let i = i0; i <= i1; i++) {
      const v = (arr[i] / 255) * amp * scale;
      if (v < 0.4) continue;
      const px = x + (i / b.bps - t0) * pxPerSec;
      g.rect(px, mid - v, bw, v * 2);
    }
    g.fill();
  }
}
