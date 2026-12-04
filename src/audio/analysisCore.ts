// Off-main-thread track analysis: tempo + beatgrid, downbeats, key, energy, mix points and
// a three-band waveform. Input is mono PCM.
import { ANALYSIS_VERSION, type TrackAnalysis, type WaveDetail } from './analysisTypes';

// ---------- DSP primitives ----------

interface Coef {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function biquad(type: 'lp' | 'hp', f0: number, fs: number, q = Math.SQRT1_2): Coef {
  const w0 = (2 * Math.PI * Math.min(f0, fs * 0.49)) / fs;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  const b = type === 'lp' ? [(1 - cos) / 2, 1 - cos, (1 - cos) / 2] : [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
  return { b0: b[0] / a0, b1: b[1] / a0, b2: b[2] / a0, a1: (-2 * cos) / a0, a2: (1 - alpha) / a0 };
}

class Bq {
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(private c: Coef) {}
  run(x: number): number {
    const c = this.c;
    const y = c.b0 * x + c.b1 * this.x1 + c.b2 * this.x2 - c.a1 * this.y1 - c.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

function decimate2(x: Float32Array, fs: number): Float32Array {
  const a = new Bq(biquad('lp', fs * 0.21, fs));
  const b = new Bq(biquad('lp', fs * 0.21, fs));
  const out = new Float32Array(x.length >> 1);
  for (let i = 0; i < x.length; i++) {
    const v = b.run(a.run(x[i]));
    if ((i & 1) === 0 && i >> 1 < out.length) out[i >> 1] = v;
  }
  return out;
}

function percentile(a: ArrayLike<number>, p: number): number {
  const s = Float32Array.from(a).sort();
  return s[Math.floor((s.length - 1) * p)] || 1e-9;
}

function median(a: number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function makeFFT(n: number) {
  const rev = new Uint32Array(n);
  const bits = Math.log2(n) | 0;
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) {
    cos[k] = Math.cos((2 * Math.PI * k) / n);
    sin[k] = Math.sin((2 * Math.PI * k) / n);
  }
  return (re: Float64Array, im: Float64Array) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const o = i + j + half;
          const tr = re[o] * cos[k] + im[o] * sin[k];
          const ti = im[o] * cos[k] - re[o] * sin[k];
          re[o] = re[i + j] - tr;
          im[o] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    }
  };
}

// ---------- Waveform ----------

export function waveform(x: Float32Array, fs: number, pps: number): WaveDetail {
  const win = fs / pps;
  const n = Math.max(1, Math.floor(x.length / win));
  const lo = new Float32Array(n);
  const mi = new Float32Array(n);
  const hi = new Float32Array(n);
  const l1 = new Bq(biquad('lp', 180, fs));
  const l2 = new Bq(biquad('lp', 180, fs));
  const m1 = new Bq(biquad('hp', 180, fs));
  const m2 = new Bq(biquad('lp', 2800, fs));
  const h1 = new Bq(biquad('hp', 2800, fs));
  const h2 = new Bq(biquad('hp', 2800, fs));
  let idx = 0;
  let next = win;
  let pl = 0;
  let pm = 0;
  let ph = 0;
  for (let i = 0; i < x.length; i++) {
    const s = x[i];
    const l = Math.abs(l2.run(l1.run(s)));
    const m = Math.abs(m2.run(m1.run(s)));
    const h = Math.abs(h2.run(h1.run(s)));
    if (l > pl) pl = l;
    if (m > pm) pm = m;
    if (h > ph) ph = h;
    if (i + 1 >= next) {
      if (idx < n) {
        lo[idx] = pl;
        mi[idx] = pm;
        hi[idx] = ph;
      }
      idx++;
      next += win;
      pl = pm = ph = 0;
    }
  }
  const toU8 = (a: Float32Array, gain: number) => {
    const ref = percentile(a, 0.995);
    const out = new Uint8Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = Math.round(255 * Math.min(1, Math.pow(a[i] / ref, 0.75) * gain));
    return out;
  };
  return { rate: pps, low: toU8(lo, 1), mid: toU8(mi, 0.78), high: toU8(hi, 0.58) };
}

// ---------- Onsets & tempo ----------

/** Per-band log-energy flux with the slowly varying floor removed. */
function onsetBands(bands: Float32Array[], smooth: number[]): Float32Array[] {
  return bands.map((e, b) => {
    const n = e.length;
    const w = smooth[b];
    const s = new Float32Array(n);
    let acc = 0;
    let mean = 0;
    for (let i = 0; i < n; i++) {
      acc += e[i];
      if (i >= w) acc -= e[i - w];
      s[i] = Math.max(0, acc);
      mean += s[i];
    }
    mean /= n;
    const eps = mean * 1e-3 + 1e-12;
    const out = new Float32Array(n);
    let prev = Math.log(s[0] + eps);
    for (let i = 1; i < n; i++) {
      const cur = Math.log(s[i] + eps);
      if (cur > prev) out[i] = cur - prev;
      prev = cur;
    }
    const W = 16;
    const pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + out[i];
    const res = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - W);
      const z = Math.min(n, i + W + 1);
      res[i] = Math.max(0, out[i] - (pre[z] - pre[a]) / (z - a));
    }
    return res;
  });
}

function comb(env: Float32Array, P: number, phaseStep = 0.5): { score: number; phase: number } {
  const N = env.length;
  let best = -1;
  let bestPh = 0;
  for (let ph = 0; ph < P; ph += phaseStep) {
    let s = 0;
    let cnt = 0;
    for (let t = ph; t < N - 1; t += P) {
      const i = t | 0;
      s += env[i] + (t - i) * (env[i + 1] - env[i]);
      cnt++;
    }
    s /= Math.max(1, cnt);
    if (s > best) {
      best = s;
      bestPh = ph;
    }
  }
  return { score: best, phase: bestPh };
}

function estimateTempo(bands: Float32Array[], weights: number[], env: Float32Array, fps: number): { bpm: number; phase: number } {
  const N = env.length;
  const maxLag = Math.min(N - 2, Math.ceil(fps * 4.2));
  // Autocorrelate each band separately over (at most) the middle 100 s, then combine.
  const span = Math.min(N, Math.ceil(fps * 100));
  const from = Math.max(0, Math.floor((N - span) / 2));
  const to = Math.min(N, from + span);
  const acf = new Float32Array(maxLag + 2);
  bands.forEach((e, b) => {
    for (let L = 1; L <= maxLag; L++) {
      let s = 0;
      for (let n = from; n + L < to; n++) s += e[n] * e[n + L];
      acf[L] += (weights[b] * s) / Math.max(1, to - from - L);
    }
  });
  const at = (lag: number) => {
    if (lag >= maxLag) return 0;
    const i = lag | 0;
    return acf[i] + (lag - i) * (acf[i + 1] - acf[i]);
  };

  let coarse = 120;
  let coarseScore = -1;
  for (let b = 60; b <= 200; b += 0.25) {
    const P = (60 * fps) / b;
    const s = at(P) + 0.6 * at(2 * P) + 0.4 * at(3 * P) + 0.3 * at(4 * P);
    const prior = Math.exp(-0.5 * (Math.log2(b / 125) / 1.0) ** 2);
    if (s * prior > coarseScore) {
      coarseScore = s * prior;
      coarse = b;
    }
  }

  const scoreAt = (b: number) => comb(env, (60 * fps) / b);
  const bestNear = (b: number) => {
    let at = b;
    let sc = scoreAt(b).score;
    for (let x = b - 0.6; x <= b + 0.6; x += 0.05) {
      const s = scoreAt(x).score;
      if (s > sc) {
        sc = s;
        at = x;
      }
    }
    return { at, sc };
  };
  // Syncopated kicks (a drum & bass two-step, say) can make 2/3 of the tempo look periodic.
  // The beat grid itself settles it: the true tempo lands on onsets far more often.
  {
    const here = bestNear(coarse);
    for (const [ratio, need] of [
      [1.5, 1.02],
      [2 / 3, 1.15],
    ] as const) {
      const b = coarse * ratio;
      if (b < 60 || b > 200) continue;
      const alt = bestNear(b);
      if (alt.sc > here.sc * need) {
        coarse = alt.at;
        break;
      }
    }
  }
  let best = coarse;
  let bestScore = scoreAt(coarse).score;
  for (let b = coarse - 1; b <= coarse + 1; b += 0.02) {
    const s = scoreAt(b).score;
    if (s > bestScore) {
      bestScore = s;
      best = b;
    }
  }
  const center = best;
  for (let b = center - 0.02; b <= center + 0.02; b += 0.002) {
    const s = scoreAt(b).score;
    if (s > bestScore) {
      bestScore = s;
      best = b;
    }
  }
  // Most produced music sits on a whole (or half) BPM; prefer it when it fits as well.
  for (const snap of [Math.round(best), Math.round(best * 2) / 2]) {
    if (Math.abs(snap - best) <= 0.08 && scoreAt(snap).score >= bestScore * 0.99) {
      best = snap;
      break;
    }
  }
  // Half or double time? Mean onset strength can't separate 87 from 174 when every beat is
  // strong, so below 88 BPM take the faster tempo whenever its grid is nearly as well
  // supported. That's how DJs label drum & bass (174) and dubstep (140).
  if (best < 88) {
    const slow = comb(env, (60 * fps) / best).score;
    const fast = comb(env, (60 * fps) / (best * 2)).score;
    if (fast >= slow * 0.72) best *= 2;
  }
  return { bpm: Math.round(best * 1000) / 1000, phase: comb(env, (60 * fps) / best, 0.25).phase };
}

// ---------- Key ----------

const KK_MAJOR = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MINOR = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function correlate(a: number[], b: number[]): number {
  const ma = a.reduce((s, v) => s + v, 0) / 12;
  const mb = b.reduce((s, v) => s + v, 0) / 12;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < 12; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return num / Math.sqrt(da * db || 1);
}

/** Normalised 12-bin pitch-class profile of the track (exported for tests). */
export interface ChromaOpts {
  lo: number;
  thr: number;
  log: boolean;
  h3: number;
  h5: number;
}
const CHROMA: ChromaOpts = { lo: 55, thr: 2.5, log: false, h3: 0.45, h5: 0.25 };

export function chroma(x: Float32Array, fs: number, o: ChromaOpts = CHROMA): number[] {
  const D = Math.max(1, Math.round(fs / 5512));
  const f2 = fs / D;
  const filters = [0, 1, 2, 3].map(() => new Bq(biquad('lp', 1900, fs)));
  const y = new Float32Array(Math.floor(x.length / D));
  for (let i = 0; i < y.length * D; i++) {
    let v = x[i];
    for (const f of filters) v = f.run(v);
    if (i % D === 0) y[i / D] = v;
  }
  const N = 4096;
  const H = 2048;
  const fft = makeFFT(N);
  const win = new Float64Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  // Peak-based chroma: only sharp spectral peaks that stand above their neighbourhood count,
  // so drums (broadband, or sweeping like a kick) don't drag the key towards whatever pitch
  // classes their energy happens to land on.
  const binHz = f2 / N;
  const kLo = Math.max(2, Math.floor(o.lo / binHz));
  const kHi = Math.min(N / 2 - 2, Math.ceil(1800 / binHz));
  const total = new Array(12).fill(0);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const mag = new Float64Array(N / 2);
  const prefix = new Float64Array(N / 2 + 1);
  for (let start = 0; start + N <= y.length; start += H) {
    let energy = 0;
    for (let i = 0; i < N; i++) {
      const v = y[start + i];
      energy += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    if (energy / N < 1e-6) continue;
    fft(re, im);
    for (let k = 0; k < N / 2; k++) {
      mag[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]);
      prefix[k + 1] = prefix[k] + mag[k];
    }
    const c = new Array(12).fill(0);
    for (let k = kLo; k <= kHi; k++) {
      const m = mag[k];
      if (m <= mag[k - 1] || m < mag[k + 1]) continue;
      // The floor is the average level within about ±2 semitones, leaving out the peak's own lobe.
      const half = Math.max(10, Math.round(k * 0.12));
      const a = Math.max(0, k - half);
      const b = Math.min(N / 2, k + half + 1);
      const own = (prefix[Math.min(N / 2, k + 4)] - prefix[Math.max(0, k - 3)]);
      const floor = (prefix[b] - prefix[a] - own) / Math.max(1, b - a - 7);
      if (m < floor * o.thr) continue;
      // Parabolic interpolation for the true peak frequency.
      const l = mag[k - 1];
      const r = mag[k + 1];
      const den = l - 2 * m + r;
      const dk = den ? (0.5 * (l - r)) / den : 0;
      const f = (k + dk) * binHz;
      const midi = 69 + 12 * Math.log2(f / 440);
      const near = Math.round(midi);
      const tune = 1 - 2 * Math.abs(midi - near); // in tune → 1, a quarter tone off → 0
      // Weight by prominence (dB above the floor), not loudness: a quiet pad says as much about
      // the key as a loud bass, and drum ripples barely clear the floor.
      const w = (o.log ? Math.log(m / floor) : m - floor) * (0.5 + 0.5 * tune);
      const pc = ((near % 12) + 12) % 12;
      c[pc] += w;
      // A peak may be the 3rd or 5th harmonic of a lower note: credit that fundamental too.
      if (f / 3 >= 40) c[(pc + 5) % 12] += w * o.h3;
      if (f / 5 >= 40) c[(pc + 8) % 12] += w * o.h5;
    }
    const sum = c.reduce((acc, v) => acc + v, 0);
    if (sum <= 0) continue;
    for (let i = 0; i < 12; i++) total[i] += c[i] / sum;
  }
  return total;
}

export function detectKey(x: Float32Array, fs: number, o: ChromaOpts = CHROMA): TrackAnalysis['key'] {
  const total = chroma(x, fs, o);
  if (total.every((v) => v === 0)) return undefined;

  const scores: { pc: number; mode: 0 | 1; r: number }[] = [];
  for (let t = 0; t < 12; t++) {
    const maj = Array.from({ length: 12 }, (_, i) => KK_MAJOR[(i - t + 12) % 12]);
    const min = Array.from({ length: 12 }, (_, i) => KK_MINOR[(i - t + 12) % 12]);
    scores.push({ pc: t, mode: 1, r: correlate(total, maj) });
    scores.push({ pc: t, mode: 0, r: correlate(total, min) });
  }
  scores.sort((a, b) => b.r - a.r);
  const confidence = clamp01((scores[0].r - scores[1].r) * 5 + Math.max(0, scores[0].r) * 0.5);
  return { pc: scores[0].pc, mode: scores[0].mode, confidence };
}

// ---------- Full analysis ----------

export function analyze(input: Float32Array, sr: number): TrackAnalysis {
  const duration = input.length / sr;
  let x = input;
  let fs = sr;
  while (fs > 30000) {
    x = decimate2(x, fs);
    fs /= 2;
  }
  const hop = 128;
  const fps = fs / hop;
  const nF = Math.floor(x.length / hop);
  if (nF < fps * 6) throw new Error('Track is too short to analyse');

  const eL = new Float32Array(nF);
  const eM = new Float32Array(nF);
  const eH = new Float32Array(nF);
  const FINE = 16;
  const fine = new Float32Array(Math.floor(x.length / FINE) + 1);
  const l1 = new Bq(biquad('lp', 150, fs));
  const l2 = new Bq(biquad('lp', 150, fs));
  const m1 = new Bq(biquad('hp', 150, fs));
  const m2 = new Bq(biquad('lp', 3000, fs));
  const h1 = new Bq(biquad('hp', 3000, fs));
  let sumSq = 0;
  const end = nF * hop;
  for (let i = 0; i < end; i++) {
    const s = x[i];
    const l = l2.run(l1.run(s));
    const m = m2.run(m1.run(s));
    const h = h1.run(s);
    const f = (i / hop) | 0;
    eL[f] += l * l;
    eM[f] += m * m;
    eH[f] += h * h;
    fine[(i / FINE) | 0] += Math.abs(l);
    sumSq += s * s;
  }
  const loudness = 10 * Math.log10(sumSq / end + 1e-12);

  const weights = [1, 0.7, 0.5];
  const onsets = onsetBands([eL, eM, eH], [4, 2, 2]);
  const env = new Float32Array(nF);
  onsets.forEach((o, b) => {
    for (let i = 0; i < nF; i++) env[i] += weights[b] * o[i];
  });
  const { bpm, phase } = estimateTempo(onsets, weights, env, fps);
  const beatLen = 60 / bpm;

  // Refine the grid offset against kick attacks at ~0.7 ms resolution.
  let t0 = ((phase + 0.5) * hop) / fs;
  {
    const fpsFine = fs / FINE;
    const sm = new Float32Array(fine.length);
    let acc = 0;
    for (let i = 0; i < fine.length; i++) {
      acc += fine[i];
      if (i >= 6) acc -= fine[i - 6];
      sm[i] = acc;
    }
    const on = new Float32Array(fine.length);
    for (let i = 3; i < fine.length; i++) on[i] = Math.max(0, sm[i] - sm[i - 3]);
    const scores: number[] = [];
    let bestD = 0;
    let bestS = -1;
    for (let d = -0.02; d <= 0.02; d += 0.0005) {
      let s = 0;
      for (let t = t0 + d; t < duration; t += beatLen) {
        const i = Math.round(t * fpsFine);
        if (i >= 0 && i < on.length) s += on[i];
      }
      scores.push(s);
      if (s > bestS) {
        bestS = s;
        bestD = d;
      }
    }
    const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
    if (bestS > mean * 1.15) t0 += bestD - 0.004;
  }
  const firstBeat = ((t0 % beatLen) + beatLen) % beatLen;

  // Per-beat energy, used for downbeats and phrase-aware mix points.
  const total = new Float32Array(nF);
  for (let i = 0; i < nF; i++) total[i] = eL[i] + eM[i] + eH[i];
  const nBeats = Math.max(1, Math.floor((duration - firstBeat) / beatLen));
  const beatE = new Float32Array(nBeats);
  for (let k = 0; k < nBeats; k++) {
    const a = Math.floor((firstBeat + k * beatLen) * fps);
    const b = Math.min(nF, Math.floor((firstBeat + (k + 1) * beatLen) * fps));
    let s = 0;
    for (let i = a; i < b; i++) s += total[i];
    beatE[k] = s / Math.max(1, b - a);
  }
  const avgE = beatE.reduce((a, b) => a + b, 0) / nBeats + 1e-12;
  const offsetScore = [0, 0, 0, 0];
  for (let k = 1; k < nBeats; k++) offsetScore[k % 4] += Math.abs(beatE[k] - beatE[k - 1]) / avgE;
  const medBeat = median(Array.from(beatE));
  const firstActive = beatE.findIndex((e) => e > medBeat * 0.3);
  if (firstActive >= 0) offsetScore[firstActive % 4] += Math.max(...offsetScore) * 0.1;
  const downbeat = offsetScore.indexOf(Math.max(...offsetScore));

  // Bars and mix points.
  const barLen = beatLen * 4;
  const barTime = (j: number) => firstBeat + (downbeat + 4 * j) * beatLen;
  const nBars = Math.max(1, Math.floor((duration - barTime(0)) / barLen));
  const barE: number[] = [];
  for (let j = 0; j < nBars; j++) {
    let s = 0;
    for (let q = 0; q < 4; q++) s += beatE[downbeat + 4 * j + q] ?? 0;
    barE.push(s / 4);
  }
  const medBar = median(barE.filter((e) => e > 0)) || 1e-9;
  let jIn = barE.findIndex((e) => e > medBar * 0.2);
  if (jIn < 0) jIn = 0;
  let jLast = jIn;
  for (let j = barE.length - 1; j >= 0; j--) {
    if (barE[j] >= medBar * 0.6) {
      jLast = j;
      break;
    }
  }
  let jOut = jIn + Math.round((jLast + 1 - jIn) / 8) * 8;
  jOut = Math.min(jOut, nBars - 4);
  jOut = Math.max(jOut, Math.min(jIn + 16, nBars - 1));
  const mixIn = Math.max(0, barTime(jIn));
  const mixOut = Math.min(duration - 1, Math.max(mixIn, barTime(jOut)));

  // Energy: loudness plus how busy the rhythm is.
  // Count clear onsets at least 60 ms apart; busy rhythms push energy up.
  const p95 = percentile(env, 0.95);
  const gap = Math.round(0.06 * fps);
  let peaks = 0;
  let lastPeak = -gap;
  for (let i = 1; i < env.length - 1; i++) {
    if (env[i] > env[i - 1] && env[i] >= env[i + 1] && env[i] > p95 * 0.5 && i - lastPeak >= gap) {
      peaks++;
      lastPeak = i;
    }
  }
  const onsetRate = peaks / duration;
  const energy = clamp01(0.55 * clamp01((loudness + 22) / 14) + 0.45 * clamp01((onsetRate - 1.5) / 8));

  return {
    version: ANALYSIS_VERSION,
    duration,
    bpm,
    firstBeat,
    downbeat,
    key: detectKey(x, fs),
    energy,
    loudness,
    mixIn,
    mixOut,
  };
}
