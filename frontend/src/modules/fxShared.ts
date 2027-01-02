import type { DspArg, DspTemplateTag, Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition, Parameter } from "../engine/model";
import { portStereo } from "./dspHelpers";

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
  resbankMode: ["Peak", "Notch", "Band", "Feedback"],
  reedMode: ["Lip", "Reed"],
  corruptMode: ["BitFlip", "StuckBit", "PacketLoss", "Underrun", "Mixed"],
  wtBank: ["Analog", "Vocal", "Brass", "Metallic", "Acid", "Digital"],
  wtWarp: ["Bend", "AsymSync", "Fold", "Stretch", "Remap"],
  specmorphMode: ["Morph", "Formant", "Intersect", "Bridge"],
};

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

export interface BiquadCoeffExprs {
  b0: Expr;
  b1: Expr;
  b2: Expr;
  a1: Expr;
  a2: Expr;
}

export function traceBiquadLowpassCoeffs(
  dsp: DspTemplateTag,
  sr: number,
  hz: DspArg,
  q: DspArg
): BiquadCoeffExprs {
  const turns = dsp`clamp(${hz}, 20, ${sr * 0.45}) / ${sr}`;
  const cos = dsp`cosTurns(${turns})`;
  const alpha = dsp`sinTurns(${turns}) / (2 * max(0.2, ${q}))`;
  const inv = dsp`1 / (1 + ${alpha})`;
  const b1 = dsp`(1 - ${cos}) * ${inv}`;
  const b0 = dsp`${b1} * 0.5`;
  return {
    b0,
    b1,
    b2: b0,
    a1: dsp`-2 * ${cos} * ${inv}`,
    a2: dsp`(1 - ${alpha}) * ${inv}`,
  };
}

export function traceBiquadHighpassCoeffs(
  dsp: DspTemplateTag,
  sr: number,
  hz: DspArg,
  q: DspArg
): BiquadCoeffExprs {
  const turns = dsp`clamp(${hz}, 15, ${sr * 0.45}) / ${sr}`;
  const cos = dsp`cosTurns(${turns})`;
  const alpha = dsp`sinTurns(${turns}) / (2 * max(0.2, ${q}))`;
  const inv = dsp`1 / (1 + ${alpha})`;
  const b0 = dsp`(1 + ${cos}) * 0.5 * ${inv}`;
  return {
    b0,
    b1: dsp`-(1 + ${cos}) * ${inv}`,
    b2: b0,
    a1: dsp`-2 * ${cos} * ${inv}`,
    a2: dsp`(1 - ${alpha}) * ${inv}`,
  };
}

export function traceBiquadBandpassCoeffs(
  dsp: DspTemplateTag,
  sr: number,
  hz: DspArg,
  q: DspArg
): BiquadCoeffExprs {
  const turns = dsp`clamp(${hz}, 30, ${sr * 0.45}) / ${sr}`;
  const cos = dsp`cosTurns(${turns})`;
  const alpha = dsp`sinTurns(${turns}) / (2 * max(0.25, ${q}))`;
  const inv = dsp`1 / (1 + ${alpha})`;
  const b0 = dsp`${alpha} * ${inv}`;
  return {
    b0,
    b1: dsp`0`,
    b2: dsp`-${b0}`,
    a1: dsp`-2 * ${cos} * ${inv}`,
    a2: dsp`(1 - ${alpha}) * ${inv}`,
  };
}

export function traceBiquadPeakCoeffs(
  dsp: DspTemplateTag,
  sr: number,
  hz: DspArg,
  q: DspArg,
  gainDb: DspArg
): BiquadCoeffExprs {
  const turns = dsp`clamp(${hz}, 20, ${sr * 0.45}) / ${sr}`;
  const cos = dsp`cosTurns(${turns})`;
  const alpha = dsp`sinTurns(${turns}) / (2 * max(0.25, ${q}))`;
  const amp = dsp`pow(10, ${gainDb} / 40)`;
  const inv = dsp`1 / (1 + ${alpha} / ${amp})`;
  const b1 = dsp`-2 * ${cos} * ${inv}`;
  return {
    b0: dsp`(1 + ${alpha} * ${amp}) * ${inv}`,
    b1,
    b2: dsp`(1 - ${alpha} * ${amp}) * ${inv}`,
    a1: b1,
    a2: dsp`(1 - ${alpha} / ${amp}) * ${inv}`,
  };
}

export function traceBiquadShelfCoeffs(
  dsp: DspTemplateTag,
  sr: number,
  hz: DspArg,
  gainDb: DspArg,
  high: boolean
): BiquadCoeffExprs {
  const turns = dsp`clamp(${hz}, 20, ${sr * 0.45}) / ${sr}`;
  const cos = dsp`cosTurns(${turns})`;
  const sin = dsp`sinTurns(${turns})`;
  const amp = dsp`pow(10, ${gainDb} / 40)`;
  const beta = dsp`sqrt(${amp}) * ${Math.SQRT2}`;
  const ap = dsp`${amp} + 1`;
  const am = dsp`${amp} - 1`;
  const sign = high ? -1 : 1;
  const inv = dsp`1 / (${ap} + ${sign} * ${am} * ${cos} + ${beta} * ${sin})`;
  return {
    b0: dsp`${amp} * (${ap} - ${sign} * ${am} * ${cos} + ${beta} * ${sin}) * ${inv}`,
    b1: dsp`${2 * sign} * ${amp} * (${am} - ${sign} * ${ap} * ${cos}) * ${inv}`,
    b2: dsp`${amp} * (${ap} - ${sign} * ${am} * ${cos} - ${beta} * ${sin}) * ${inv}`,
    a1: dsp`${-2 * sign} * (${am} + ${sign} * ${ap} * ${cos}) * ${inv}`,
    a2: dsp`(${ap} + ${sign} * ${am} * ${cos} - ${beta} * ${sin}) * ${inv}`,
  };
}

export function traceTickBiquadCoeffs(
  ctx: ModuleTraceContext,
  tag: string,
  guards: Expr[],
  compute: () => BiquadCoeffExprs
): BiquadCoeffExprs {
  const buf = ctx.stateBuffer(`${tag}:cf`, 5, [1, 0, 0, 0, 0]);
  ctx.tick16(guards, () => {
    const c = compute();
    buf.writeScalar(0, c.b0);
    buf.writeScalar(1, c.b1);
    buf.writeScalar(2, c.b2);
    buf.writeScalar(3, c.a1);
    buf.writeScalar(4, c.a2);
  });
  return {
    b0: buf.readScalar(0),
    b1: buf.readScalar(1),
    b2: buf.readScalar(2),
    a1: buf.readScalar(3),
    a2: buf.readScalar(4),
  };
}

export interface FxPlotContext {
  p: Record<string, number>;
  c: CanvasRenderingContext2D;
  w: number;
  h: number;
  line: (fn: (x: number) => number, col: string, width?: number, fill?: boolean) => void;
  dot: (x: number, y: number, r: number, col: string) => void;
  live?: Record<string, unknown>;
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
  traceWet: (ctx: ModuleTraceContext, inL: Expr, inR: Expr) => { l: Expr; r: Expr };
}): ModuleDefinition {
  const outputs: Record<string, string> = opts.withMonoOut
    ? { Out: "stereo", Mono: "audio" }
    : { Out: "stereo" };
  const hasMix = Object.hasOwn(opts.params, "Mix");
  return {
    name: opts.name,
    color: opts.color,
    description: opts.description,
    inputs: { In: ["audio", "stereo"], ...(opts.extraInputs ?? {}) },
    outputs,
    params: opts.params,
    tailGap: opts.tailGap ?? 0.04,
    ...(opts.render ? { render: opts.render } : {}),
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r } = ctx;
      const dry = portStereo(ctx, r.In);
      const wet = opts.traceWet(ctx, dry.l, dry.r);
      const outL = hasMix ? dsp`lerp(${dry.l}, ${wet.l}, ${p.Mix})` : wet.l;
      const outR = hasMix ? dsp`lerp(${dry.r}, ${wet.r}, ${p.Mix})` : wet.r;
      const mono = dsp`(${outL} + ${outR}) * 0.5`;
      ctx.setStereoOutput("Out", outL, outR, mono);
      if (opts.withMonoOut) ctx.setOutput("Mono", mono);
    },
  };
}
