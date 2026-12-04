// Main-thread side of analysis: decoding and talking to the workers.
import type { TrackAnalysis, WaveDetail, WorkerRequest, WorkerResponse } from './analysisTypes';

class AnalysisWorker {
  private worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: WorkerResponse) => void; reject: (e: Error) => void }>();

  constructor() {
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const p = this.pending.get(e.data.id);
      if (!p) return;
      this.pending.delete(e.data.id);
      if (e.data.ok) p.resolve(e.data);
      else p.reject(new Error(e.data.error ?? 'Analysis failed'));
    };
  }

  run(samples: Float32Array, sampleRate: number, wantAnalysis: boolean, wantDetail: boolean): Promise<WorkerResponse> {
    const id = this.nextId++;
    const req: WorkerRequest = { id, samples, sampleRate, wantAnalysis, wantDetail, detailRate: 150 };
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage(req, [samples.buffer]);
    });
  }
}

// One worker for background library scans, one for deck loads so loading never queues behind a scan.
let libraryWorker: AnalysisWorker | null = null;
let deckWorker: AnalysisWorker | null = null;
const lib = () => (libraryWorker ??= new AnalysisWorker());
const deck = () => (deckWorker ??= new AnalysisWorker());

export function mixToMono(buf: AudioBuffer): Float32Array {
  const out = new Float32Array(buf.length);
  const ch = buf.numberOfChannels;
  for (let c = 0; c < ch; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / ch;
  }
  return out;
}

/** Decode at a reduced sample rate (cheaper) and analyse; used for library scans. */
export async function analyzeFile(file: Blob): Promise<TrackAnalysis> {
  const data = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 22050);
  const audio = await ctx.decodeAudioData(data);
  const res = await lib().run(mixToMono(audio), audio.sampleRate, true, false);
  return res.analysis!;
}

/** Waveform (and analysis if missing) for a full-quality buffer loaded on a deck. */
export async function analyzeDeckBuffer(
  buf: AudioBuffer,
  needAnalysis: boolean,
): Promise<{ detail: WaveDetail; analysis?: TrackAnalysis }> {
  const res = await deck().run(mixToMono(buf), buf.sampleRate, needAnalysis, true);
  return { detail: res.detail!, analysis: res.analysis };
}
