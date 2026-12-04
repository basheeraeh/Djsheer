import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { clamp } from '../lib/format';

// ---------- One animation loop for every canvas and readout ----------

type FrameFn = (now: number) => void;
const frameFns = new Set<FrameFn>();
let rafId = 0;
function loop(now: number) {
  frameFns.forEach((f) => f(now));
  rafId = frameFns.size ? requestAnimationFrame(loop) : 0;
}

export function useFrame(fn: FrameFn) {
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => {
    const f: FrameFn = (t) => ref.current(t);
    frameFns.add(f);
    if (!rafId) rafId = requestAnimationFrame(loop);
    return () => {
      frameFns.delete(f);
    };
  }, []);
}

/** Size a canvas to its CSS box at device resolution; returns the 2D context scaled to CSS px. */
export function fitCanvas(c: HTMLCanvasElement): { g: CanvasRenderingContext2D; w: number; h: number } | null {
  const w = c.clientWidth;
  const h = c.clientHeight;
  if (!w || !h) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(w * dpr);
  const H = Math.round(h * dpr);
  if (c.width !== W || c.height !== H) {
    c.width = W;
    c.height = H;
  }
  const g = c.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}

// ---------- Drag helper ----------

function useDrag(onDelta: (dx: number, dy: number, fine: boolean) => void) {
  const last = useRef<{ x: number; y: number } | null>(null);
  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0) return;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      last.current = { x: e.clientX, y: e.clientY };
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      if (!last.current) return;
      const dx = e.clientX - last.current.x;
      const dy = e.clientY - last.current.y;
      last.current = { x: e.clientX, y: e.clientY };
      onDelta(dx, dy, e.shiftKey);
    },
    onPointerUp() {
      last.current = null;
    },
    onPointerCancel() {
      last.current = null;
    },
  };
}

// ---------- Knob ----------

interface KnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  center?: number;
  reset?: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  tone?: 'a' | 'b' | 'neutral';
  size?: number;
  kill?: boolean;
}

export function Knob({ label, value, min, max, center, reset, onChange, format, tone = 'neutral', size = 34, kill }: KnobProps) {
  const span = max - min;
  const set = (v: number) => onChange(clamp(v, min, max));
  const drag = useDrag((_dx, dy, fine) => set(value - (dy * span) / (fine ? 600 : 150)));
  const k = (value - min) / span;
  const a0 = -135;
  const ang = a0 + k * 270;
  const from = center !== undefined ? a0 + ((center - min) / span) * 270 : a0;
  const r = size / 2 - 3;
  const c = size / 2;
  const pt = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return [c + r * Math.cos(rad), c + r * Math.sin(rad)];
  };
  const [x0, y0] = pt(Math.min(from, ang));
  const [x1, y1] = pt(Math.max(from, ang));
  const large = Math.abs(ang - from) > 180 ? 1 : 0;
  const [px, py] = pt(ang);
  const killed = kill && value <= min + 0.5;
  const onKey = (e: KeyboardEvent) => {
    const step = span / (e.shiftKey ? 200 : 40);
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') set(value + step);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') set(value - step);
    else if (e.key === 'Home' || e.key === 'Delete') set(reset ?? center ?? min);
    else return;
    e.preventDefault();
  };
  return (
    <div className={`knob tone-${tone}${killed ? ' killed' : ''}`} title={format ? `${label}: ${format(value)}` : label}>
      <div
        className="knob-dial"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={Math.round(value * 100) / 100}
        aria-valuetext={format?.(value)}
        style={{ width: size, height: size }}
        onDoubleClick={() => set(reset ?? center ?? min)}
        onWheel={(e) => set(value - Math.sign(e.deltaY) * (span / 50))}
        onKeyDown={onKey}
        {...drag}
      >
        <svg width={size} height={size} aria-hidden="true">
          <circle cx={c} cy={c} r={r} className="knob-track" />
          {Math.abs(ang - from) > 0.5 && <path d={`M ${x0} ${y0} A ${r} ${r} 0 ${large} 1 ${x1} ${y1}`} className="knob-arc" />}
          <circle cx={c} cy={c} r={r - 5} className="knob-cap" />
          <line x1={c} y1={c} x2={px + (c - px) * 0.42} y2={py + (c - py) * 0.42} className="knob-pointer" />
        </svg>
      </div>
      <span className="knob-label">{killed ? 'Kill' : label}</span>
    </div>
  );
}

// ---------- Faders ----------

interface FaderProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  onChange: (v: number) => void;
  orientation?: 'vertical' | 'horizontal';
  invert?: boolean;
  reset?: number;
  className?: string;
  tone?: 'a' | 'b' | 'neutral';
  format?: (v: number) => string;
  detent?: number;
  children?: ReactNode;
}

export function Fader({
  label,
  value,
  min = 0,
  max = 1,
  onChange,
  orientation = 'vertical',
  invert,
  reset,
  className = '',
  tone = 'neutral',
  format,
  detent,
  children,
}: FaderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const span = max - min;
  const vertical = orientation === 'vertical';
  let k = (value - min) / span;
  if (vertical !== !!invert) k = 1 - k; // top of a vertical fader is max unless inverted
  const fromPointer = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    let f = vertical ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    f = clamp(f, 0, 1);
    if (vertical !== !!invert) f = 1 - f;
    let v = min + f * span;
    if (detent !== undefined && Math.abs(v - detent) < span * 0.015) v = detent;
    onChange(v);
  };
  const set = (v: number) => onChange(clamp(v, min, max));
  const onKey = (e: KeyboardEvent) => {
    const step = (span / (e.shiftKey ? 400 : 50)) * (invert ? -1 : 1);
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') set(value + step);
    else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') set(value - step);
    else if (e.key === 'Home' || e.key === 'Delete') set(reset ?? detent ?? min);
    else return;
    e.preventDefault();
  };
  const capStyle: CSSProperties = vertical ? { top: `${k * 100}%` } : { left: `${k * 100}%` };
  return (
    <div
      ref={ref}
      className={`fader ${orientation} tone-${tone} ${className}`}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation={orientation}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value * 1000) / 1000}
      aria-valuetext={format?.(value)}
      title={format ? `${label}: ${format(value)}` : label}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        dragging.current = true;
        fromPointer(e);
      }}
      onPointerMove={(e) => dragging.current && fromPointer(e)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
      onDoubleClick={() => set(reset ?? detent ?? min)}
      onKeyDown={onKey}
    >
      <div className="fader-slot" />
      {children}
      <div className="fader-cap" style={capStyle} />
    </div>
  );
}

// ---------- Level meter ----------

export function Meter({ analyser, className = '' }: { analyser: AnalyserNode | null; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const buf = useRef<Float32Array<ArrayBuffer> | null>(null);
  const level = useRef(0);
  const peak = useRef({ v: 0, t: 0 });
  useFrame((now) => {
    const c = ref.current;
    if (!c || !analyser) return;
    const fit = fitCanvas(c);
    if (!fit) return;
    const { g, w, h } = fit;
    if (!buf.current || buf.current.length !== analyser.fftSize) buf.current = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(buf.current);
    let p = 0;
    for (const v of buf.current) p = Math.max(p, Math.abs(v));
    const db = 20 * Math.log10(p + 1e-6);
    const k = clamp((db + 48) / 48, 0, 1);
    level.current = Math.max(k, level.current - 0.025);
    if (k >= peak.current.v || now - peak.current.t > 1200) peak.current = { v: k, t: now };
    g.clearRect(0, 0, w, h);
    const segs = 18;
    const gap = 2;
    const sh = (h - gap * (segs - 1)) / segs;
    for (let i = 0; i < segs; i++) {
      const f = (i + 1) / segs;
      const on = f <= level.current + 1e-3;
      const y = h - (i + 1) * sh - i * gap;
      g.fillStyle = f > 0.94 ? (on ? '#ff5d73' : '#3a2632') : f > 0.8 ? (on ? '#ffd166' : '#3a3428') : on ? '#d8cfe3' : '#352e42';
      g.fillRect(0, y, w, sh);
    }
    const pk = Math.min(segs - 1, Math.floor(peak.current.v * segs));
    if (peak.current.v > 0.02) {
      g.fillStyle = '#ede6f2';
      g.fillRect(0, h - (pk + 1) * sh - pk * gap, w, 1.5);
    }
  });
  return <canvas ref={ref} className={`meter ${className}`} aria-hidden="true" />;
}
