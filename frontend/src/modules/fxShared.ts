import type { KernelContext, ModuleDefinition, Parameter } from "../engine/model";

export const TAU = Math.PI * 2;
export const CYAN = "#78dcf0";
export const PINK = "#ffaccc";

export const fxLabels: Record<string, string[]> = {
  lpgMode: ["VCA", "LP", "Both"],
  ensMode: ["I", "II", "I+II"],
  tapeSpeed: ["7.5 ips", "15 ips", "30 ips"],
  driveType: ["Tube", "Overdrive", "Distortion", "Fuzz"],
  ampCab: ["1x12", "2x12", "4x12", "Bass", "DI"],
  wahDir: ["Up", "Down", "Pedal"],
  tremMode: ["Classic", "Harmonic", "Auto-Pan"],
  rotaryMode: ["Vibrato", "Slow", "Fast", "Twin"],
  irSpace: ["Spring", "Plate", "Room", "Hall", "Cathedral", "Gated"],
  ringMode: ["Ring", "Up", "Down", "Dual"],
};

export interface StereoWet {
  l: number;
  r: number;
}

export function makeDelayLine(sr: number, seconds: number): Float32Array {
  return new Float32Array(Math.max(8, Math.ceil(sr * seconds) + 4));
}

export function readDelayLinear(line: Float32Array, pos: number, lagSamples: number): number {
  const len = line.length;
  let x = pos - lagSamples;
  while (x < 0) x += len;
  while (x >= len) x -= len;
  const i = Math.floor(x);
  const j = i + 1 === len ? 0 : i + 1;
  return line[i] + (line[j] - line[i]) * (x - i);
}

export interface BiquadState {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
  z1: number;
  z2: number;
}

export function createBiquad(): BiquadState {
  return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0, z1: 0, z2: 0 };
}

export function runBiquad(bq: BiquadState, x: number): number {
  const y = bq.b0 * x + bq.z1;
  bq.z1 = bq.b1 * x - bq.a1 * y + bq.z2;
  bq.z2 = bq.b2 * x - bq.a2 * y;
  return y;
}

export function setBiquadLowpass(bq: BiquadState, hz: number, q: number, sr: number): void {
  const w0 = (TAU * Math.max(20, Math.min(sr * 0.45, hz))) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.2, q));
  const inv = 1 / (1 + alpha);
  bq.b0 = (1 - cos) * 0.5 * inv;
  bq.b1 = (1 - cos) * inv;
  bq.b2 = bq.b0;
  bq.a1 = -2 * cos * inv;
  bq.a2 = (1 - alpha) * inv;
}

export function setBiquadHighpass(bq: BiquadState, hz: number, q: number, sr: number): void {
  const w0 = (TAU * Math.max(15, Math.min(sr * 0.45, hz))) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.2, q));
  const inv = 1 / (1 + alpha);
  bq.b0 = (1 + cos) * 0.5 * inv;
  bq.b1 = -(1 + cos) * inv;
  bq.b2 = bq.b0;
  bq.a1 = -2 * cos * inv;
  bq.a2 = (1 - alpha) * inv;
}

export function setBiquadBandpass(bq: BiquadState, hz: number, q: number, sr: number): void {
  const w0 = (TAU * Math.max(30, Math.min(sr * 0.45, hz))) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.25, q));
  const inv = 1 / (1 + alpha);
  bq.b0 = alpha * inv;
  bq.b1 = 0;
  bq.b2 = -alpha * inv;
  bq.a1 = -2 * cos * inv;
  bq.a2 = (1 - alpha) * inv;
}

export function setBiquadPeak(
  bq: BiquadState,
  hz: number,
  q: number,
  gainDb: number,
  sr: number
): void {
  const w0 = (TAU * Math.max(20, Math.min(sr * 0.45, hz))) / sr;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.max(0.25, q));
  const A = 10 ** (gainDb / 40);
  const inv = 1 / (1 + alpha / A);
  bq.b0 = (1 + alpha * A) * inv;
  bq.b1 = -2 * cos * inv;
  bq.b2 = (1 - alpha * A) * inv;
  bq.a1 = -2 * cos * inv;
  bq.a2 = (1 - alpha / A) * inv;
}

export function setBiquadShelf(
  bq: BiquadState,
  hz: number,
  gainDb: number,
  high: boolean,
  sr: number
): void {
  const w0 = (TAU * Math.max(20, Math.min(sr * 0.45, hz))) / sr;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const A = 10 ** (gainDb / 40);
  const beta = Math.sqrt(A) * Math.SQRT2;
  const ap = A + 1;
  const am = A - 1;
  const sign = high ? -1 : 1;
  const a0 = ap + sign * am * cos + beta * sin;
  const inv = 1 / a0;
  bq.b0 = A * (ap - sign * am * cos + beta * sin) * inv;
  bq.b1 = 2 * sign * A * (am - sign * ap * cos) * inv;
  bq.b2 = A * (ap - sign * am * cos - beta * sin) * inv;
  bq.a1 = -2 * sign * (am + sign * ap * cos) * inv;
  bq.a2 = (ap + sign * am * cos - beta * sin) * inv;
}

export function biquadMagDb(bq: BiquadState, hz: number, sr: number): number {
  const w = (TAU * hz) / sr;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const nr = bq.b0 + bq.b1 * c1 + bq.b2 * c2;
  const ni = -(bq.b1 * s1 + bq.b2 * s2);
  const dr = 1 + bq.a1 * c1 + bq.a2 * c2;
  const di = -(bq.a1 * s1 + bq.a2 * s2);
  const mag = Math.hypot(nr, ni) / Math.max(1e-9, Math.hypot(dr, di));
  return 20 * Math.log10(Math.max(1e-6, mag));
}

export interface FxPlotContext {
  p: Record<string, number>;
  c: CanvasRenderingContext2D;
  w: number;
  h: number;
  line: (fn: (x: number) => number, col: string, width?: number, fill?: boolean) => void;
  dot: (x: number, y: number, r: number, col: string) => void;
  live?: Record<string, number | boolean>;
  bpm?: number;
}

export function makeStereoFx(opts: {
  name: string;
  color: string;
  description: string;
  params: Record<string, Parameter>;
  extraInputs?: Record<string, string[]>;
  withMonoOut?: boolean;
  tailGap?: number;
  render?: (chart: FxPlotContext) => void;
  build: (ctx: KernelContext, wet: StereoWet) => (l: number, r: number) => void;
}): ModuleDefinition {
  const outputs: Record<string, string> = opts.withMonoOut
    ? { Out: "stereo", Mono: "audio" }
    : { Out: "stereo" };
  return {
    name: opts.name,
    color: opts.color,
    description: opts.description,
    inputs: { In: ["audio", "stereo"], ...(opts.extraInputs ?? {}) },
    outputs,
    params: opts.params,
    tailGap: opts.tailGap ?? 0.04,
    ...(opts.render ? { render: opts.render } : {}),
    prepare(ctx: KernelContext) {
      const stereo = ctx.r.In.contract?.domain === "stereo";
      const input = ctx.r.In;
      const out = ctx.o.Out;
      const monoOut = ctx.o.Mono;
      const wet: StereoWet = { l: 0, r: 0 };
      const process = opts.build(ctx, wet);
      const hasMix = Object.hasOwn(ctx.p, "Mix");
      return () => {
        const l = stereo ? (input.l ?? 0) : input.v;
        const r = stereo ? (input.r ?? 0) : input.v;
        process(l, r);
        const mix = hasMix ? ctx.p.Mix : 1;
        out.l = l + (wet.l - l) * mix;
        out.r = r + (wet.r - r) * mix;
        out.v = (out.l + out.r) * 0.5;
        if (monoOut) monoOut.v = out.v;
      };
    },
  };
}
