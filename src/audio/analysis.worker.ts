// Runs track analysis off the main thread.
import { analyze, waveform } from './analysisCore';
import type { WorkerRequest, WorkerResponse } from './analysisTypes';

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const req = e.data;
  try {
    const res: WorkerResponse = { id: req.id, ok: true };
    const transfer: Transferable[] = [];
    if (req.wantDetail) {
      res.detail = waveform(req.samples, req.sampleRate, req.detailRate ?? 150);
      transfer.push(res.detail.low.buffer, res.detail.mid.buffer, res.detail.high.buffer);
    }
    if (req.wantAnalysis) res.analysis = analyze(req.samples, req.sampleRate);
    postMessage(res, { transfer });
  } catch (err) {
    const res: WorkerResponse = { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
    postMessage(res);
  }
};
