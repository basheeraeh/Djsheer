export const ANALYSIS_VERSION = 3;

export interface TrackAnalysis {
  version: number;
  duration: number;
  bpm: number;
  /** Time (s) of the first beat on the grid, always within [0, 60/bpm). */
  firstBeat: number;
  /** Beat index (mod 4, counted from firstBeat) that starts a bar. */
  downbeat: number;
  key?: { pc: number; mode: 0 | 1; confidence: number };
  /** 0..1 rough intensity estimate. */
  energy: number;
  /** RMS level in dBFS. */
  loudness: number;
  /** Suggested downbeat to start the track from when mixing it in (s). */
  mixIn: number;
  /** Suggested downbeat where the outro starts (s). */
  mixOut: number;
}

/** Three-band waveform envelope sampled `rate` times per second (values 0–255). */
export interface WaveDetail {
  rate: number;
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export interface WorkerRequest {
  id: number;
  samples: Float32Array;
  sampleRate: number;
  wantAnalysis: boolean;
  wantDetail: boolean;
  detailRate?: number;
}

export interface WorkerResponse {
  id: number;
  ok: boolean;
  error?: string;
  analysis?: TrackAnalysis;
  detail?: WaveDetail;
}
