// 16-pad sampler: a synthesized starter kit (no third-party samples), user samples dropped onto
// pads (kept in IndexedDB), grid quantize, and note repeat locked to the master deck.
import { getEngine } from '../audio/engine';
import { idbDel, idbGet, idbSet } from '../lib/idb';
import { masterBpm, masterDeck, nextGridTime } from './deckActions';
import { toast, usePads, useSettings, type NoteRepeat, type SampleSlot } from './stores';

const buffers: (AudioBuffer | null)[] = Array(16).fill(null);
const builtins: { slot: SampleSlot; buf: AudioBuffer }[] = [];

type Build = (ctx: OfflineAudioContext) => void;

async function render(dur: number, build: Build): Promise<AudioBuffer> {
  const sr = getEngine().ctx.sampleRate;
  const ctx = new OfflineAudioContext(2, Math.ceil(dur * sr), sr);
  build(ctx);
  return ctx.startRendering();
}

function noise(ctx: BaseAudioContext, dur: number): AudioBufferSourceNode {
  const len = Math.ceil(dur * ctx.sampleRate);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return new AudioBufferSourceNode(ctx, { buffer: buf });
}

function env(ctx: BaseAudioContext, peak: number, attack: number, decay: number, start = 0): GainNode {
  const g = new GainNode(ctx, { gain: 0 });
  g.gain.setValueAtTime(0, start);
  g.gain.linearRampToValueAtTime(peak, start + attack);
  g.gain.exponentialRampToValueAtTime(0.0008, start + attack + decay);
  return g;
}

function chain(...nodes: AudioNode[]) {
  for (let i = 0; i + 1 < nodes.length; i++) nodes[i].connect(nodes[i + 1]);
}

const KIT: { name: string; hue: number; dur: number; build: Build }[] = [
  {
    name: 'Kick',
    hue: 18,
    dur: 0.6,
    build: (c) => {
      const o = new OscillatorNode(c, { frequency: 150 });
      o.frequency.exponentialRampToValueAtTime(44, 0.13);
      chain(o, env(c, 1, 0.002, 0.45), c.destination);
      o.start();
      const n = noise(c, 0.02);
      chain(n, new BiquadFilterNode(c, { type: 'highpass', frequency: 3000 }), env(c, 0.4, 0.001, 0.012), c.destination);
      n.start();
    },
  },
  {
    name: 'Snare',
    hue: 26,
    dur: 0.4,
    build: (c) => {
      const n = noise(c, 0.4);
      chain(n, new BiquadFilterNode(c, { type: 'bandpass', frequency: 1900, Q: 0.7 }), env(c, 0.9, 0.001, 0.2), c.destination);
      n.start();
      const o = new OscillatorNode(c, { type: 'triangle', frequency: 190 });
      o.frequency.exponentialRampToValueAtTime(150, 0.08);
      chain(o, env(c, 0.6, 0.001, 0.1), c.destination);
      o.start();
    },
  },
  {
    name: 'Clap',
    hue: 34,
    dur: 0.45,
    build: (c) => {
      const n = noise(c, 0.45);
      const g = new GainNode(c, { gain: 0 });
      for (const t of [0, 0.011, 0.022]) {
        g.gain.setValueAtTime(1, t);
        g.gain.exponentialRampToValueAtTime(0.1, t + 0.009);
      }
      g.gain.setValueAtTime(0.9, 0.033);
      g.gain.exponentialRampToValueAtTime(0.0008, 0.33);
      chain(n, new BiquadFilterNode(c, { type: 'bandpass', frequency: 1250, Q: 1.1 }), g, c.destination);
      n.start();
    },
  },
  {
    name: 'Closed hat',
    hue: 46,
    dur: 0.12,
    build: (c) => {
      const n = noise(c, 0.12);
      chain(n, new BiquadFilterNode(c, { type: 'highpass', frequency: 7500 }), env(c, 0.7, 0.001, 0.05), c.destination);
      n.start();
    },
  },
  {
    name: 'Open hat',
    hue: 52,
    dur: 0.5,
    build: (c) => {
      const n = noise(c, 0.5);
      chain(n, new BiquadFilterNode(c, { type: 'highpass', frequency: 6500 }), env(c, 0.6, 0.002, 0.36), c.destination);
      n.start();
    },
  },
  {
    name: 'Rim',
    hue: 40,
    dur: 0.1,
    build: (c) => {
      const o = new OscillatorNode(c, { type: 'square', frequency: 1700 });
      chain(o, new BiquadFilterNode(c, { type: 'bandpass', frequency: 1700, Q: 4 }), env(c, 0.7, 0.001, 0.035), c.destination);
      o.start();
    },
  },
  {
    name: 'Shaker',
    hue: 58,
    dur: 0.2,
    build: (c) => {
      const n = noise(c, 0.2);
      chain(n, new BiquadFilterNode(c, { type: 'bandpass', frequency: 5200, Q: 1.5 }), env(c, 0.6, 0.03, 0.08), c.destination);
      n.start();
    },
  },
  {
    name: 'Tom',
    hue: 12,
    dur: 0.6,
    build: (c) => {
      const o = new OscillatorNode(c, { frequency: 190 });
      o.frequency.exponentialRampToValueAtTime(105, 0.35);
      chain(o, env(c, 0.9, 0.002, 0.42), c.destination);
      o.start();
    },
  },
  {
    name: 'Sub drop',
    hue: 268,
    dur: 2.2,
    build: (c) => {
      const o = new OscillatorNode(c, { frequency: 95 });
      o.frequency.exponentialRampToValueAtTime(28, 1.8);
      chain(o, env(c, 1, 0.01, 2.0), c.destination);
      o.start();
    },
  },
  {
    name: 'Impact',
    hue: 282,
    dur: 2.4,
    build: (c) => {
      const n = noise(c, 2.4);
      chain(n, new BiquadFilterNode(c, { type: 'lowpass', frequency: 900 }), env(c, 1, 0.002, 2.1), c.destination);
      n.start();
      const o = new OscillatorNode(c, { frequency: 60 });
      o.frequency.exponentialRampToValueAtTime(34, 1.2);
      chain(o, env(c, 0.9, 0.002, 1.4), c.destination);
      o.start();
    },
  },
  {
    name: 'Riser',
    hue: 196,
    dur: 4.2,
    build: (c) => {
      const n = noise(c, 4.2);
      const f = new BiquadFilterNode(c, { type: 'bandpass', frequency: 300, Q: 2.2 });
      f.frequency.exponentialRampToValueAtTime(9000, 4);
      const g = new GainNode(c, { gain: 0.02 });
      g.gain.exponentialRampToValueAtTime(0.9, 4);
      g.gain.linearRampToValueAtTime(0, 4.15);
      chain(n, f, g, c.destination);
      n.start();
    },
  },
  {
    name: 'Reverse crash',
    hue: 206,
    dur: 2,
    build: (c) => {
      const n = noise(c, 2);
      const g = new GainNode(c, { gain: 0.001 });
      g.gain.exponentialRampToValueAtTime(0.85, 1.9);
      g.gain.linearRampToValueAtTime(0, 1.96);
      chain(n, new BiquadFilterNode(c, { type: 'highpass', frequency: 3200 }), g, c.destination);
      n.start();
    },
  },
  {
    name: 'Horn',
    hue: 330,
    dur: 0.9,
    build: (c) => {
      const out = new GainNode(c, { gain: 0 });
      out.gain.linearRampToValueAtTime(0.32, 0.02);
      out.gain.setValueAtTime(0.32, 0.6);
      out.gain.linearRampToValueAtTime(0, 0.85);
      chain(out, new BiquadFilterNode(c, { type: 'lowpass', frequency: 3200 }), c.destination);
      for (const [f, d] of [
        [466, -6],
        [466, 7],
        [698, 0],
      ]) {
        const o = new OscillatorNode(c, { type: 'sawtooth', frequency: f, detune: d });
        o.frequency.setValueAtTime(f * 0.94, 0);
        o.frequency.exponentialRampToValueAtTime(f, 0.06);
        o.connect(out);
        o.start();
      }
    },
  },
  {
    name: 'Laser',
    hue: 176,
    dur: 0.4,
    build: (c) => {
      const o = new OscillatorNode(c, { type: 'square', frequency: 2600 });
      o.frequency.exponentialRampToValueAtTime(180, 0.32);
      chain(o, new BiquadFilterNode(c, { type: 'lowpass', frequency: 5000 }), env(c, 0.35, 0.002, 0.33), c.destination);
      o.start();
    },
  },
  {
    name: 'Chord stab',
    hue: 300,
    dur: 0.8,
    build: (c) => {
      const out = env(c, 0.22, 0.004, 0.6);
      const f = new BiquadFilterNode(c, { type: 'lowpass', frequency: 2600, Q: 2 });
      f.frequency.exponentialRampToValueAtTime(500, 0.5);
      chain(out, f, c.destination);
      for (const hz of [220, 261.63, 329.63, 392]) {
        const o = new OscillatorNode(c, { type: 'sawtooth', frequency: hz });
        o.connect(out);
        o.start();
      }
    },
  },
  {
    name: 'Bass stab',
    hue: 312,
    dur: 0.6,
    build: (c) => {
      const out = env(c, 0.7, 0.003, 0.42);
      chain(out, new BiquadFilterNode(c, { type: 'lowpass', frequency: 420, Q: 3 }), c.destination);
      const o = new OscillatorNode(c, { type: 'sawtooth', frequency: 55 });
      const s = new OscillatorNode(c, { frequency: 55 });
      o.connect(out);
      s.connect(out);
      o.start();
      s.start();
    },
  },
];

const userKey = (i: number) => `sample:${i}`;

export async function initSampler() {
  const rendered = await Promise.all(KIT.map((k) => render(k.dur, k.build)));
  rendered.forEach((buf, i) => {
    builtins[i] = { slot: { name: KIT[i].name, user: false, hue: KIT[i].hue }, buf };
    buffers[i] = buf;
  });
  const slots = builtins.map((b) => b.slot);
  for (let i = 0; i < 16; i++) {
    const saved = await idbGet<{ name: string; blob: Blob }>(userKey(i));
    if (!saved) continue;
    try {
      buffers[i] = await getEngine().ctx.decodeAudioData(await saved.blob.arrayBuffer());
      slots[i] = { name: saved.name, user: true, hue: slots[i].hue };
    } catch {
      /* unreadable sample: keep the built-in sound */
    }
  }
  usePads.setState({ slots });
}

export async function assignSample(i: number, file: File) {
  try {
    const buf = await getEngine().ctx.decodeAudioData(await file.arrayBuffer());
    if (buf.duration > 30) return toast('Pad samples can be up to 30 seconds long.', 'error');
    buffers[i] = buf;
    const name = file.name.replace(/\.[^.]+$/, '');
    await idbSet(userKey(i), { name, blob: file });
    const slots = [...usePads.getState().slots];
    slots[i] = { name, user: true, hue: slots[i]?.hue ?? 200 };
    usePads.setState({ slots });
    toast(`"${name}" is on pad ${i + 1}.`);
  } catch {
    toast('That file could not be decoded as audio.', 'error');
  }
}

export async function resetSample(i: number) {
  await idbDel(userKey(i));
  buffers[i] = builtins[i]?.buf ?? null;
  const slots = [...usePads.getState().slots];
  if (builtins[i]) slots[i] = builtins[i].slot;
  usePads.setState({ slots });
}

const DIV: Record<Exclude<NoteRepeat, 'off'>, number> = { '1/4': 1, '1/8': 0.5, '1/16': 0.25, '1/32': 0.125 };
const QDIV = { '1/4': 1, '1/8': 0.5, '1/16': 0.25 } as const;

const held = new Map<number, { next: number }>();
let timer: ReturnType<typeof setInterval> | null = null;

function clockStep(division: number): number {
  return (division * 60) / (masterBpm() ?? 120);
}

function firstTime(division: number): number {
  const eng = getEngine();
  const md = masterDeck();
  return md === null ? eng.ctx.currentTime + 0.005 : nextGridTime(md, division) + eng.latency;
}

function runRepeats() {
  const eng = getEngine();
  const repeat = usePads.getState().repeat;
  if (repeat === 'off' || !held.size) {
    if (timer) clearInterval(timer);
    timer = null;
    return;
  }
  const horizon = eng.ctx.currentTime + 0.1;
  for (const [i, h] of held) {
    const buf = buffers[i];
    if (!buf) continue;
    while (h.next < horizon) {
      eng.playSample(i, buf, h.next);
      h.next += clockStep(DIV[repeat]);
    }
  }
}

export async function samplePadDown(i: number) {
  const eng = getEngine();
  await eng.resume();
  const buf = buffers[i];
  if (!buf) return;
  const repeat = usePads.getState().repeat;
  if (repeat !== 'off') {
    held.set(i, { next: firstTime(DIV[repeat]) });
    runRepeats();
    timer ??= setInterval(runRepeats, 20);
    return;
  }
  const q = useSettings.getState().padQuantize;
  eng.playSample(i, buf, q === 'off' ? 0 : firstTime(QDIV[q]));
}

export function samplePadUp(i: number) {
  if (held.delete(i)) runRepeats();
}
