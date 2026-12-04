// Web Audio engine: two decks feeding a DJ mixer (trim, 3-band isolator EQ, bipolar filter,
// beat-synced echo, reverb send, upfader, crossfader), performance FX, a 16-pad sampler,
// headphone cueing, and a limited master bus with recording.
import { clamp } from '../lib/format';

export type MixParam = 'trim' | 'high' | 'mid' | 'low' | 'filter' | 'echo' | 'fader';
export type XfaderCurve = 'smooth' | 'dipless' | 'cut';
export type RampShape = 'linear' | 'ease';
export type CueMode = 'off' | 'split' | 'device';

export const EQ_MIN = -26;
export const EQ_MAX = 6;

const dbToGain = (db: number) => Math.pow(10, db / 20);
export const eqGain = (db: number) => (db <= EQ_MIN + 0.5 ? 0 : dbToGain(db));
export const faderGain = (v: number) => (v <= 0 ? 0 : v * v);

export function filterFreqs(v: number): { lp: number; hp: number } {
  if (v < -0.02) return { lp: 20000 * Math.pow(70 / 20000, (-v - 0.02) / 0.98), hp: 10 };
  if (v > 0.02) return { lp: 20000, hp: 20 * Math.pow(9000 / 20, (v - 0.02) / 0.98) };
  return { lp: 20000, hp: 10 };
}

export function crossfaderGains(x: number, curve: XfaderCurve): [number, number] {
  const p = (clamp(x, -1, 1) + 1) / 2;
  switch (curve) {
    case 'smooth':
      return [Math.cos((p * Math.PI) / 2), Math.sin((p * Math.PI) / 2)];
    case 'dipless':
      return [Math.min(1, 2 * (1 - p)), Math.min(1, 2 * p)];
    case 'cut':
      return [clamp((1 - p) / 0.04, 0, 1), clamp(p / 0.04, 0, 1)];
  }
}

const ease = (t: number) => t * t * (3 - 2 * t);

function holdAt(p: AudioParam, t: number) {
  const anyP = p as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (anyP.cancelAndHoldAtTime) anyP.cancelAndHoldAtTime(t);
  else {
    const v = p.value;
    p.cancelScheduledValues(t);
    p.setValueAtTime(v, t);
  }
}

function glide(p: AudioParam, v: number, ctx: BaseAudioContext, tc = 0.015) {
  holdAt(p, ctx.currentTime);
  p.setTargetAtTime(v, ctx.currentTime, tc);
}

function lr(ctx: AudioContext, type: BiquadFilterType, freq: number): [BiquadFilterNode, BiquadFilterNode] {
  const a = new BiquadFilterNode(ctx, { type, frequency: freq, Q: Math.SQRT1_2 });
  const b = new BiquadFilterNode(ctx, { type, frequency: freq, Q: Math.SQRT1_2 });
  a.connect(b);
  return [a, b];
}

/** Key-lock worklet latency (half its window). Applied to both decks, so it is constant. */
export const KEYLOCK_LATENCY = 0.025;

export class Deck {
  buffer: AudioBuffer | null = null;
  playing = false;
  rate = 1;
  bend = 1;
  keylock = false;
  loop: { start: number; end: number } | null = null;
  onEnded: (() => void) | null = null;

  private source: AudioBufferSourceNode | null = null;
  private anchorTime = 0;
  private anchorPos = 0;
  private brake: { t0: number; dur: number; rate: number; pos: number; timer: ReturnType<typeof setTimeout> } | null = null;
  private shifter: AudioWorkletNode | null = null;
  private userEcho = 0;
  private gate: { osc: OscillatorNode; nodes: AudioNode[] } | null = null;

  readonly input: GainNode;
  private gLow: GainNode;
  private gMid: GainNode;
  private gHigh: GainNode;
  private hpf: BiquadFilterNode;
  private lpf: BiquadFilterNode;
  private fxHp: BiquadFilterNode;
  private fxLp: BiquadFilterNode;
  private fxDry: GainNode;
  private echoSend: GainNode;
  private delay: DelayNode;
  readonly reverbSend: GainNode;
  readonly cueSend: GainNode;
  readonly fader: GainNode;
  readonly xf: GainNode;
  readonly analyser: AnalyserNode;

  constructor(
    private ctx: AudioContext,
    readonly id: 0 | 1,
    dest: AudioNode,
    reverb: AudioNode,
    cueBus: AudioNode,
  ) {
    this.input = new GainNode(ctx);
    // Linkwitz-Riley isolator: bands can be fully killed, which makes bass swaps clean.
    const [lowA, lowB] = lr(ctx, 'lowpass', 250);
    const [midHA, midHB] = lr(ctx, 'highpass', 250);
    const [midLA, midLB] = lr(ctx, 'lowpass', 2800);
    const [highA, highB] = lr(ctx, 'highpass', 2800);
    midHB.connect(midLA);
    this.gLow = new GainNode(ctx);
    this.gMid = new GainNode(ctx);
    this.gHigh = new GainNode(ctx);
    this.input.connect(lowA);
    this.input.connect(midHA);
    this.input.connect(highA);
    lowB.connect(this.gLow);
    midLB.connect(this.gMid);
    highB.connect(this.gHigh);

    this.hpf = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 10, Q: 1.1 });
    this.lpf = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 20000, Q: 1.1 });
    this.fxHp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 10, Q: 2 });
    this.fxLp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 20000, Q: 2 });
    this.fxDry = new GainNode(ctx);
    for (const g of [this.gLow, this.gMid, this.gHigh]) g.connect(this.hpf);
    this.hpf.connect(this.lpf);
    this.lpf.connect(this.fxHp);
    this.fxHp.connect(this.fxLp);
    this.fxLp.connect(this.fxDry);

    this.fader = new GainNode(ctx);
    this.xf = new GainNode(ctx);
    this.fxDry.connect(this.fader);
    this.fader.connect(this.xf);
    this.xf.connect(dest);

    // Echo and reverb are fed before the dry cut and return after the upfader,
    // so echo-outs and reverb throws keep ringing after the track is cut.
    this.echoSend = new GainNode(ctx, { gain: 0 });
    this.delay = new DelayNode(ctx, { maxDelayTime: 4, delayTime: 0.35 });
    const tone = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 3200 });
    const feedback = new GainNode(ctx, { gain: 0.55 });
    const ret = new GainNode(ctx, { gain: 0.85 });
    this.fxLp.connect(this.echoSend);
    this.echoSend.connect(this.delay);
    this.delay.connect(tone);
    tone.connect(feedback);
    feedback.connect(this.delay);
    tone.connect(ret);
    ret.connect(this.xf);

    this.reverbSend = new GainNode(ctx, { gain: 0 });
    this.fxLp.connect(this.reverbSend);
    this.reverbSend.connect(reverb);

    this.cueSend = new GainNode(ctx, { gain: 0 });
    this.fxDry.connect(this.cueSend);
    this.cueSend.connect(cueBus);

    this.analyser = new AnalyserNode(ctx, { fftSize: 1024, smoothingTimeConstant: 0 });
    this.fader.connect(this.analyser);
  }

  attachShifter(node: AudioWorkletNode) {
    this.shifter = node;
    node.connect(this.input);
    if (this.source) {
      this.source.disconnect();
      this.source.connect(node);
    }
    this.applyRate();
  }

  get duration() {
    return this.buffer?.duration ?? 0;
  }

  get effectiveRate() {
    return this.rate * this.bend;
  }

  load(buffer: AudioBuffer) {
    this.stopSource();
    this.playing = false;
    this.buffer = buffer;
    this.anchorPos = 0;
    this.loop = null;
  }

  unload() {
    this.stopSource();
    this.playing = false;
    this.buffer = null;
    this.anchorPos = 0;
    this.loop = null;
  }

  position(t = this.ctx.currentTime): number {
    if (!this.buffer) return 0;
    if (this.brake) {
      const dt = clamp(t - this.brake.t0, 0, this.brake.dur);
      return this.brake.pos + this.brake.rate * (dt - (dt * dt) / (2 * this.brake.dur));
    }
    if (!this.playing) return this.anchorPos;
    let p = this.anchorPos + Math.max(0, t - this.anchorTime) * this.effectiveRate;
    if (this.loop && p >= this.loop.end) {
      const len = this.loop.end - this.loop.start;
      p = this.loop.start + ((p - this.loop.start) % len);
    }
    return Math.min(p, this.buffer.duration);
  }

  /** Start playback now, or at a precise future context time (used for beat-aligned starts). */
  play(when?: number) {
    if (!this.buffer || this.playing) return;
    this.cancelBrake();
    const t = Math.max(when ?? 0, this.ctx.currentTime);
    const src = new AudioBufferSourceNode(this.ctx, { buffer: this.buffer, playbackRate: this.effectiveRate });
    if (this.loop) {
      src.loop = true;
      src.loopStart = this.loop.start;
      src.loopEnd = this.loop.end;
    }
    src.connect(this.shifter ?? this.input);
    const offset = clamp(this.anchorPos, 0, Math.max(0, this.buffer.duration - 0.01));
    src.start(t, offset);
    src.onended = () => {
      if (this.source !== src) return;
      this.source = null;
      this.playing = false;
      this.anchorPos = this.buffer?.duration ?? 0;
      this.onEnded?.();
    };
    this.source = src;
    this.playing = true;
    this.anchorTime = t;
    this.anchorPos = offset;
  }

  pause() {
    if (this.brake) {
      const p = this.position();
      this.cancelBrake();
      this.anchorPos = p;
      return;
    }
    if (!this.playing) return;
    const p = this.position();
    this.stopSource();
    this.playing = false;
    this.anchorPos = p;
  }

  seek(pos: number) {
    if (!this.buffer) return;
    const was = this.playing;
    if (was) {
      this.stopSource();
      this.playing = false;
    }
    this.anchorPos = clamp(pos, 0, this.buffer.duration);
    if (this.loop && (this.anchorPos < this.loop.start || this.anchorPos >= this.loop.end)) this.loop = null;
    if (was) this.play();
  }

  private reanchor() {
    const now = this.ctx.currentTime;
    if (this.playing && now >= this.anchorTime) {
      this.anchorPos = this.position(now);
      this.anchorTime = now;
    }
  }

  setRate(rate: number) {
    this.reanchor();
    this.rate = rate;
    this.applyRate();
  }

  setBend(bend: number) {
    this.reanchor();
    this.bend = bend;
    this.applyRate();
  }

  setKeylock(on: boolean) {
    this.keylock = on;
    this.applyRate();
  }

  get keylockAvailable() {
    return !!this.shifter;
  }

  private applyRate() {
    const now = this.ctx.currentTime;
    if (this.source && !this.brake) {
      if (now < this.anchorTime) this.source.playbackRate.value = this.effectiveRate;
      else this.source.playbackRate.setValueAtTime(this.effectiveRate, now);
    }
    const pitch = this.shifter?.parameters.get('pitch');
    if (pitch) pitch.setValueAtTime(this.keylock ? 1 / this.rate : 1, now);
  }

  setLoop(start: number, end: number) {
    this.reanchor();
    this.loop = { start, end };
    if (this.source) {
      this.source.loopStart = start;
      this.source.loopEnd = end;
      this.source.loop = true;
    }
  }

  clearLoop() {
    this.reanchor();
    this.loop = null;
    if (this.source) this.source.loop = false;
  }

  setEchoTime(seconds: number) {
    this.delay.delayTime.setTargetAtTime(clamp(seconds, 0.02, 3.9), this.ctx.currentTime, 0.05);
  }

  private stopSource() {
    const s = this.source;
    this.source = null;
    if (s) {
      s.onended = null;
      try {
        s.stop();
      } catch {
        /* never started */
      }
      s.disconnect();
    }
  }

  // ----- performance FX -----

  /** Vinyl-style stop over `dur` seconds, then pause. */
  brakeStop(dur: number) {
    if (!this.source || !this.playing || this.brake) return;
    const now = this.ctx.currentTime;
    const pos = this.position(now);
    const rate = this.effectiveRate;
    const src = this.source;
    src.playbackRate.cancelScheduledValues(now);
    src.playbackRate.setValueAtTime(rate, now);
    src.playbackRate.linearRampToValueAtTime(0.0001, now + dur);
    const timer = setTimeout(() => {
      if (this.brake?.timer !== timer) return;
      const end = this.position();
      this.brake = null;
      this.stopSource();
      this.playing = false;
      this.anchorPos = end;
      this.onEnded?.();
    }, dur * 1000);
    this.brake = { t0: now, dur, rate, pos, timer };
  }

  private cancelBrake() {
    if (!this.brake) return;
    clearTimeout(this.brake.timer);
    this.brake = null;
    this.stopSource();
    this.playing = false;
  }

  /** Echo out: feed the echo hard and drop the dry signal one beat later. */
  echoOut(on: boolean, beatSec: number) {
    const now = this.ctx.currentTime;
    if (on) {
      this.setEchoTime(beatSec * 0.75);
      glide(this.echoSend.gain, 0.9, this.ctx, 0.005);
      holdAt(this.fxDry.gain, now);
      this.fxDry.gain.setTargetAtTime(0, now + beatSec, 0.01);
    } else {
      glide(this.echoSend.gain, this.userEcho, this.ctx, 0.01);
      glide(this.fxDry.gain, 1, this.ctx, 0.01);
    }
  }

  reverbThrow(on: boolean) {
    glide(this.reverbSend.gain, on ? 0.9 : 0, this.ctx, on ? 0.02 : 0.05);
  }

  /** Rhythmic gate aligned so it opens exactly at `alignAt` (a beat). */
  gateOn(stepSec: number, alignAt: number) {
    this.gateOff();
    const ctx = this.ctx;
    const osc = new OscillatorNode(ctx, { type: 'square', frequency: 1 / stepSec });
    const smooth = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 180 });
    const depth = new GainNode(ctx, { gain: 0.5 });
    osc.connect(smooth);
    smooth.connect(depth);
    holdAt(this.fxDry.gain, ctx.currentTime);
    this.fxDry.gain.setValueAtTime(0.5, Math.max(ctx.currentTime, alignAt));
    depth.connect(this.fxDry.gain);
    osc.start(Math.max(ctx.currentTime, alignAt));
    this.gate = { osc, nodes: [osc, smooth, depth] };
  }

  gateOff() {
    if (!this.gate) return;
    try {
      this.gate.osc.stop();
    } catch {
      /* not started */
    }
    this.gate.nodes.forEach((n) => n.disconnect());
    this.gate = null;
    glide(this.fxDry.gain, 1, this.ctx, 0.008);
  }

  /** Momentary filter sweep (high-pass rises, or low-pass falls) while held. */
  wash(kind: 'hp' | 'lp', on: boolean, sweepSec: number) {
    const now = this.ctx.currentTime;
    const p = kind === 'hp' ? this.fxHp.frequency : this.fxLp.frequency;
    holdAt(p, now);
    if (on) {
      p.setValueAtTime(kind === 'hp' ? 30 : 18000, now);
      p.exponentialRampToValueAtTime(kind === 'hp' ? 5000 : 260, now + sweepSec);
    } else {
      p.setTargetAtTime(kind === 'hp' ? 10 : 20000, now, 0.03);
    }
  }

  setCue(on: boolean) {
    glide(this.cueSend.gain, on ? 1 : 0, this.ctx, 0.01);
  }

  // ----- mixer parameters -----

  private targets(param: MixParam, v: number): [AudioParam, number][] {
    switch (param) {
      case 'trim':
        return [[this.input.gain, dbToGain(v)]];
      case 'high':
        return [[this.gHigh.gain, eqGain(v)]];
      case 'mid':
        return [[this.gMid.gain, eqGain(v)]];
      case 'low':
        return [[this.gLow.gain, eqGain(v)]];
      case 'filter': {
        const f = filterFreqs(v);
        return [
          [this.lpf.frequency, f.lp],
          [this.hpf.frequency, f.hp],
        ];
      }
      case 'echo':
        return [[this.echoSend.gain, v]];
      case 'fader':
        return [[this.fader.gain, faderGain(v)]];
    }
  }

  /** Set a mixer parameter immediately (cancels any automation running on it). */
  set(param: MixParam, v: number) {
    if (param === 'echo') this.userEcho = v;
    for (const [p, value] of this.targets(param, v)) glide(p, value, this.ctx, 0.012);
  }

  /** Schedule a sample-accurate parameter ramp between two context times. */
  ramp(param: MixParam, from: number, to: number, t0: number, t1: number, shape: RampShape) {
    if (param === 'echo') this.userEcho = to;
    const steps = 96;
    const values = Array.from({ length: steps + 1 }, (_, i) => {
      const k = shape === 'ease' ? ease(i / steps) : i / steps;
      return this.targets(param, from + (to - from) * k);
    });
    values[0].forEach(([p], j) => {
      const curve = new Float32Array(values.map((row) => row[j][1]));
      p.cancelScheduledValues(t0);
      try {
        p.setValueCurveAtTime(curve, t0, Math.max(0.005, t1 - t0));
      } catch {
        p.setValueAtTime(curve[0], t0);
        p.linearRampToValueAtTime(curve[curve.length - 1], t1);
      }
    });
  }
}

function impulseResponse(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.2) * (i < 200 ? i / 200 : 1);
    }
  }
  return buf;
}

export class AudioEngine {
  readonly ctx: AudioContext;
  readonly decks: [Deck, Deck];
  readonly masterAnalyser: AnalyserNode;
  readonly ready: Promise<void>;
  private bus: GainNode;
  private master: GainNode;
  private recDest: MediaStreamAudioDestinationNode;
  private recorder: MediaRecorder | null = null;
  get recording() {
    return this.recorder?.state === 'recording';
  }
  private chunks: Blob[] = [];
  private samplerBus: GainNode;
  private voices = new Map<number, { src: AudioBufferSourceNode; gain: GainNode }>();
  private cueBus: GainNode;
  private cueMix: { master: GainNode; cue: GainNode; out: GainNode };
  private cueRoute: [AudioNode, AudioNode][] = [];
  private masterDirect = true;
  private cueEl: HTMLAudioElement | null = null;
  private deckLatency = 0;

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.bus = new GainNode(this.ctx);
    const limiter = new DynamicsCompressorNode(this.ctx, { threshold: -1.5, knee: 0, ratio: 20, attack: 0.002, release: 0.12 });
    this.master = new GainNode(this.ctx, { gain: 0.9 });
    this.bus.connect(limiter);
    limiter.connect(this.master);
    this.master.connect(this.ctx.destination);
    this.recDest = this.ctx.createMediaStreamDestination();
    this.master.connect(this.recDest);
    this.masterAnalyser = new AnalyserNode(this.ctx, { fftSize: 1024, smoothingTimeConstant: 0 });
    this.master.connect(this.masterAnalyser);

    const reverb = new ConvolverNode(this.ctx, { buffer: impulseResponse(this.ctx, 2.6) });
    const reverbReturn = new GainNode(this.ctx, { gain: 0.6 });
    reverb.connect(reverbReturn);
    reverbReturn.connect(this.bus);

    this.samplerBus = new GainNode(this.ctx, { gain: 0.8 });
    this.samplerBus.connect(this.bus);

    this.cueBus = new GainNode(this.ctx);
    this.cueMix = { master: new GainNode(this.ctx, { gain: 0 }), cue: new GainNode(this.ctx, { gain: 1 }), out: new GainNode(this.ctx, { gain: 0.8 }) };
    this.master.connect(this.cueMix.master);
    this.cueBus.connect(this.cueMix.cue);
    this.cueMix.master.connect(this.cueMix.out);
    this.cueMix.cue.connect(this.cueMix.out);

    this.decks = [new Deck(this.ctx, 0, this.bus, reverb, this.cueBus), new Deck(this.ctx, 1, this.bus, reverb, this.cueBus)];

    this.ready = this.ctx.audioWorklet
      .addModule('/worklets/pitch-shift.js')
      .then(() => {
        for (const d of this.decks) {
          d.attachShifter(new AudioWorkletNode(this.ctx, 'pitch-shift', { outputChannelCount: [2] }));
        }
        this.deckLatency = KEYLOCK_LATENCY;
      })
      .catch(() => {
        /* key lock unavailable; decks play directly */
      });
  }

  async resume() {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  /** Extra latency of deck audio relative to the context clock (key-lock stage). */
  get latency() {
    return this.deckLatency;
  }

  /** Context time whose deck audio is coming out of the speakers right now (for visuals). */
  audibleTime(): number {
    const ts = this.ctx.getOutputTimestamp?.();
    let t: number;
    if (ts && ts.contextTime !== undefined && ts.performanceTime !== undefined && ts.performanceTime > 0) {
      t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    } else {
      t = this.ctx.currentTime - (this.ctx.outputLatency || 0);
    }
    return t - this.deckLatency;
  }

  setCrossfader(x: number, curve: XfaderCurve) {
    const [a, b] = crossfaderGains(x, curve);
    glide(this.decks[0].xf.gain, a, this.ctx, 0.008);
    glide(this.decks[1].xf.gain, b, this.ctx, 0.008);
  }

  setMasterVolume(v: number) {
    glide(this.master.gain, faderGain(v) * 1.1, this.ctx, 0.02);
  }

  // ----- sampler -----

  setSamplerVolume(v: number) {
    glide(this.samplerBus.gain, faderGain(v), this.ctx, 0.02);
  }

  /** Play a one-shot on a pad; a pad retriggering cuts its previous voice (choke). */
  playSample(pad: number, buffer: AudioBuffer, when = 0, gain = 1) {
    const t = Math.max(this.ctx.currentTime, when);
    const prev = this.voices.get(pad);
    if (prev) {
      prev.gain.gain.setTargetAtTime(0, t, 0.004);
      prev.src.stop(t + 0.03);
    }
    const g = new GainNode(this.ctx, { gain });
    const src = new AudioBufferSourceNode(this.ctx, { buffer });
    src.connect(g);
    g.connect(this.samplerBus);
    src.start(t);
    src.onended = () => {
      g.disconnect();
      if (this.voices.get(pad)?.src === src) this.voices.delete(pad);
    };
    this.voices.set(pad, { src, gain: g });
  }

  stopSample(pad: number) {
    const v = this.voices.get(pad);
    if (!v) return;
    v.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
    v.src.stop(this.ctx.currentTime + 0.06);
  }

  // ----- headphone cue -----

  setCueMix(mix: number, volume: number) {
    glide(this.cueMix.cue.gain, Math.cos((mix * Math.PI) / 2), this.ctx);
    glide(this.cueMix.master.gain, Math.sin((mix * Math.PI) / 2), this.ctx);
    glide(this.cueMix.out.gain, faderGain(volume), this.ctx);
  }

  get canChooseOutput() {
    return typeof (HTMLAudioElement.prototype as HTMLAudioElement & { setSinkId?: unknown }).setSinkId === 'function';
  }

  /**
   * off: speakers get the master only. split: master (mono) left, cue (mono) right — for a
   * splitter cable. device: cue goes to a second output such as headphones.
   */
  async setCueRouting(mode: CueMode, deviceId?: string) {
    this.cueRoute.forEach(([from, to]) => from.disconnect(to));
    this.cueRoute = [];
    if (this.masterDirect) this.master.disconnect(this.ctx.destination);
    this.masterDirect = false;
    if (this.cueEl) {
      this.cueEl.pause();
      this.cueEl.srcObject = null;
      this.cueEl = null;
    }
    if (mode === 'split') {
      const mono = (n: AudioNode) => {
        const g = new GainNode(this.ctx, { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
        n.connect(g);
        this.cueRoute.push([n, g]);
        return g;
      };
      const merger = new ChannelMergerNode(this.ctx, { numberOfInputs: 2 });
      mono(this.master).connect(merger, 0, 0);
      mono(this.cueMix.out).connect(merger, 0, 1);
      merger.connect(this.ctx.destination);
      this.cueRoute.push([merger, this.ctx.destination]);
      return;
    }
    this.master.connect(this.ctx.destination);
    this.masterDirect = true;
    if (mode === 'device' && deviceId) {
      const dest = this.ctx.createMediaStreamDestination();
      this.cueMix.out.connect(dest);
      this.cueRoute.push([this.cueMix.out, dest]);
      const el = new Audio();
      el.srcObject = dest.stream;
      await (el as HTMLAudioElement & { setSinkId: (id: string) => Promise<void> }).setSinkId(deviceId);
      await el.play();
      this.cueEl = el;
    }
  }

  // ----- recording -----

  startRecording() {
    const types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const mimeType = types.find((t) => MediaRecorder.isTypeSupported(t));
    this.chunks = [];
    this.recorder = new MediaRecorder(this.recDest.stream, { mimeType, audioBitsPerSecond: 256000 });
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.recorder.start(1000);
  }

  stopRecording(): Promise<Blob | null> {
    const r = this.recorder;
    if (!r) return Promise.resolve(null);
    return new Promise((resolve) => {
      r.onstop = () => {
        resolve(new Blob(this.chunks, { type: r.mimeType }));
        this.recorder = null;
      };
      r.stop();
    });
  }
}

let engine: AudioEngine | null = null;
export const getEngine = () => (engine ??= new AudioEngine());
