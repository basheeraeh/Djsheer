// Key lock: a two-tap delay-line pitch shifter. Always adds a constant WINDOW/2 of latency
// (also when not shifting) so both decks stay time-aligned whether key lock is on or off.
const WINDOW = 0.05;

class PitchShiftProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'pitch', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.W = Math.round(sampleRate * WINDOW);
    this.size = this.W * 2 + 8;
    this.bufs = [new Float32Array(this.size), new Float32Array(this.size)];
    this.w = 0;
    this.d = this.W / 2;
    this.mode = 0;
    this.prevMode = 0;
    this.fade = 1;
  }

  read(buf, delay) {
    let pos = this.w - delay;
    while (pos < 0) pos += this.size;
    const i = Math.floor(pos);
    const f = pos - i;
    const j = i + 1 === this.size ? 0 : i + 1;
    return buf[i] + f * (buf[j] - buf[i]);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    const pitch = parameters.pitch[0];
    const n = output[0].length;
    const chs = output.length;
    const want = Math.abs(pitch - 1) > 1e-4 ? 1 : 0;
    if (want !== this.mode) {
      this.prevMode = this.mode;
      this.mode = want;
      this.fade = 0;
      if (want === 1) this.d = this.W / 2;
    }
    const W = this.W;
    const half = W / 2;
    const step = 1 - pitch;
    const fadeStep = 1 / (0.03 * sampleRate);
    for (let s = 0; s < n; s++) {
      for (let c = 0; c < 2; c++) {
        const ch = input.length ? input[Math.min(c, input.length - 1)] : null;
        this.bufs[c][this.w] = ch ? ch[s] : 0;
      }
      const dA = this.d;
      let dB = dA + half;
      if (dB >= W) dB -= W;
      const sA = Math.sin((Math.PI * dA) / W);
      const gA = sA * sA;
      const gB = 1 - gA;
      for (let c = 0; c < chs; c++) {
        const buf = this.bufs[c < 2 ? c : 1];
        const plain = this.read(buf, half);
        const shifted = this.mode || this.prevMode ? gA * this.read(buf, dA) + gB * this.read(buf, dB) : plain;
        const cur = this.mode ? shifted : plain;
        if (this.fade < 1) {
          const prev = this.prevMode ? shifted : plain;
          output[c][s] = prev + (cur - prev) * this.fade;
        } else {
          output[c][s] = cur;
        }
      }
      if (this.fade < 1) this.fade = Math.min(1, this.fade + fadeStep);
      if (this.mode) {
        this.d += step;
        if (this.d >= W) this.d -= W;
        else if (this.d < 0) this.d += W;
      }
      this.w = this.w + 1 === this.size ? 0 : this.w + 1;
    }
    return true;
  }
}

registerProcessor('pitch-shift', PitchShiftProcessor);
