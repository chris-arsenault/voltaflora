// Shared TypeScript symbolic DSP math building blocks (PolyBLEP waveforms, analog
// component tolerances & thermal wander, ZDF/SVF filter cell, and colored delay heads).

import { getBuilderForDsp } from "../engine/dsp/expr";
import { emitSvfZdf } from "../engine/dsp/solvers";
import type {
  DspArg,
  DspTemplateTag,
  Expr,
  LiveAnalogExprs,
  ModuleTraceContext,
  PortExpr,
  SignalExpr,
} from "../engine/dsp/types";
import { type TracedAnalogDrift, traceAnalogDrift } from "./analogDrift";

export { type TracedAnalogDrift, traceAnalogDrift };

export function portScalar(port: PortExpr): Expr {
  return port.kind === "stereo" ? port.mono : port;
}

export function portStereo(
  _ctx: ModuleTraceContext,
  port: PortExpr
): { l: Expr; r: Expr; mono: Expr } {
  if (port.kind === "stereo") return { l: port.l, r: port.r, mono: port.mono };
  return { l: port, r: port, mono: port };
}

export function tracePolyBlep(dsp: DspTemplateTag, t: Expr, dt: Expr, preInvDt?: Expr): SignalExpr {
  const invDt = preInvDt ?? dsp`1 / max(1e-9, ${dt})`;
  const w0 = dsp`${t} * ${invDt} - 1`;
  const head = dsp`-1 * (${w0} * ${w0})`;
  const w1 = dsp`(${t} - 1) * ${invDt} + 1`;
  const tail = dsp`${w1} * ${w1}`;
  const raw = dsp`${t} < ${dt} ? ${head} : (${t} > 1 - ${dt} ? ${tail} : 0)`;
  return dsp`${dt} <= 0 ? 0 : ${raw}`;
}

export function traceBandlimitedOscWave(
  dsp: DspTemplateTag,
  wave: DspArg,
  phase: Expr,
  dt: Expr
): SignalExpr {
  const b = getBuilderForDsp(dsp);
  const makeSaw = () => dsp`2 * ${phase} - 1 - ${tracePolyBlep(dsp, phase, dt)}`;
  const makeSquare = () => {
    const invDt = dsp`1 / max(1e-9, ${dt})`;
    const shifted = dsp`(${phase} + 0.5) % 1`;
    const sqBase = dsp`${phase} < 0.5 ? 1 : -1`;
    return dsp`${sqBase} + ${tracePolyBlep(dsp, phase, dt, invDt)} - ${tracePolyBlep(dsp, shifted, dt, invDt)}`;
  };
  const makeTri = () => dsp`1 - 4 * abs(${phase} - 0.5)`;
  const makeSine = () => dsp`sinTurns(${phase})`;

  if (typeof wave === "number") {
    if (wave < 0.5) return makeSine();
    if (wave < 1.5) return makeSaw();
    return wave < 2.5 ? makeSquare() : makeTri();
  }
  if (b && !wave.poly) {
    return b.emitLazyGtS1(b.constExpr(0.5, false), wave, makeSine, () =>
      b.emitLazyGtS1(b.constExpr(1.5, false), wave, makeSaw, () =>
        b.emitLazyGtS1(b.constExpr(2.5, false), wave, makeSquare, makeTri)
      )
    );
  }
  const sine = makeSine();
  const saw = makeSaw();
  const square = makeSquare();
  const tri = makeTri();
  return dsp`${wave} < 0.5 ? ${sine} : (${wave} < 1.5 ? ${saw} : (${wave} < 2.5 ? ${square} : ${tri}))`;
}

export function traceBandlimitedNamedWave(
  dsp: DspTemplateTag,
  mode: string | undefined,
  rawPhase: Expr,
  dt: Expr
): SignalExpr {
  const t = dsp`${rawPhase} % 1`;
  const step = dsp`clamp(abs(${dt}), 0, 0.48)`;
  if (mode === "Saw") return dsp`2 * ${t} - 1 - ${tracePolyBlep(dsp, t, step)}`;
  if (mode === "Square") {
    const invDt = dsp`1 / max(1e-9, ${step})`;
    const shifted = dsp`(${t} + 0.5) % 1`;
    const base = dsp`${t} < 0.5 ? 1 : -1`;
    return dsp`${base} + ${tracePolyBlep(dsp, t, step, invDt)} - ${tracePolyBlep(dsp, shifted, step, invDt)}`;
  }
  if (mode === "Triangle") return dsp`1 - 4 * abs(${t} - 0.5)`;
  return dsp`sinTurns(${t})`;
}

export function traceShapeAnalogOsc(
  dsp: DspTemplateTag,
  sample: Expr,
  warmth: Expr,
  analogOn?: Expr
): SignalExpr {
  const b = getBuilderForDsp(dsp);
  const makeShaped = () => {
    const bowed = dsp`${sample} + 0.22 * ${warmth} * (${sample} * ${sample} - 0.34)`;
    const drive = dsp`1 + 1.15 * ${warmth}`;
    const asym = dsp`0.09 * ${warmth}`;
    return dsp`(tanh(${bowed} * ${drive} + ${asym}) - ${asym}) / tanh(${drive})`;
  };
  const evalWarmth = (): SignalExpr => {
    if (b && !warmth.poly) {
      return b.emitLazyGtS1(warmth, b.constExpr(0, false), makeShaped, () => sample);
    }
    const shaped = makeShaped();
    return dsp`${warmth} <= 0 ? ${sample} : ${shaped}`;
  };
  if (!analogOn) return evalWarmth();
  if (b && !analogOn.poly) {
    return b.emitLazyGtS1(analogOn, b.constExpr(0.5, false), evalWarmth, () => sample);
  }
  const warm = evalWarmth();
  return dsp`${analogOn} > 0.5 ? ${warm} : ${sample}`;
}

function traceFilterDriveInput(
  ctx: ModuleTraceContext,
  input: DspArg,
  drive: Expr,
  bias: Expr
): Expr {
  const { dsp } = ctx;
  const b = ctx.builder;
  const makeSat = () => {
    const bScaled = dsp`${bias} * 0.65`;
    const driveGain = dsp`1 + 8 * ${drive} * ${drive}`;
    return dsp`(tanh(${driveGain} * ${input} + ${bScaled}) - tanh(${bScaled})) * (1 + 0.45 * ${drive})`;
  };
  if (!drive.poly && !bias.poly) {
    let driveOrBiasS1!: Expr;
    b.beginSampleSegment(false, () => {
      driveOrBiasS1 = dsp`abs(${drive}) + abs(${bias})`;
    });
    return b.emitLazyGtS1(driveOrBiasS1, b.constExpr(1e-12, false), makeSat, () => input);
  }
  const sat = makeSat();
  return dsp`(abs(${drive}) < 1e-12 ? (abs(${bias}) < 1e-12 ? ${input} : ${sat}) : ${sat})`;
}

export function traceFilterCell(
  ctx: ModuleTraceContext,
  tagPrefix: string,
  args: {
    input: DspArg;
    cv: DspArg;
    pitch: DspArg;
    cutoff: Expr;
    res: Expr;
    mode: Expr;
    drive: Expr;
    bias: Expr;
    amount: DspArg;
    analog?: LiveAnalogExprs;
    copySalt?: number;
    bindCutProp?: string | null;
  }
) {
  const { dsp, sr } = ctx;
  const drift = traceAnalogDrift(ctx, `${tagPrefix}:ana`, true, args.analog, args.copySalt ?? 0);
  const { analog } = drift;

  const initSt = ctx.state(`${tagPrefix}:cutInit`, 0, null);
  const cutSt = ctx.state(`${tagPrefix}:cut`, 0, args.bindCutProp ?? null);
  const slew = 1 - Math.exp(-480 / sr);

  const trackOct = dsp`((${args.pitch} - 60) / 12) * ${analog.track}`;
  const target = dsp`clamp(${args.cutoff} * exp2(${args.cv} * 5 * ${args.amount} + ${trackOct}), 20, ${sr * 0.43})`;
  const prevCut = dsp`${initSt.read()} < 0.5 ? ${args.cutoff} : ${cutSt.read()}`;
  initSt.write(1);
  const baseCut = dsp`${prevCut} + ${slew} * (${target} - ${prevCut})`;
  cutSt.write(baseCut);

  const x = traceFilterDriveInput(ctx, args.input, args.drive, args.bias);
  const b = ctx.builder;
  const halfS1 = b.constExpr(0.5, false);
  const effCut = b.emitLazyGtS1(
    analog.on,
    halfS1,
    () => dsp`clamp(${baseCut} * ${drift.cutoffFactor}, 20, ${sr * 0.45})`,
    () => baseCut
  );
  const effRes = b.emitLazyGtS1(
    analog.on,
    halfS1,
    () => dsp`clamp(${args.res} + ${drift.resOffset}, 0, 1)`,
    () => args.res
  );
  const circuit = b.emitLazyGtS1(
    analog.on,
    halfS1,
    () => analog.circuit,
    () => -1
  );

  return {
    ...emitSvfZdf(ctx, `${tagPrefix}:svf`, {
      x,
      cutHz: effCut,
      res: effRes,
      mode: args.mode,
      circuit,
      warmth: analog.warmth,
    }),
    cutSt,
    analog,
  };
}

export function traceDelayHeadDrift(
  ctx: ModuleTraceContext,
  tagPrefix: string,
  lag: Expr,
  typeExpr: Expr,
  ageExpr: Expr,
  offset = 0
): Expr {
  const { dsp, sr } = ctx;
  const wowSt = ctx.state(`${tagPrefix}:wow`, offset, null);
  const flutSt = ctx.state(`${tagPrefix}:flut`, offset, null);
  if (!typeExpr.poly) {
    const b = ctx.builder;
    const half = b.constExpr(0.5, false);
    const oneHalf = b.constExpr(1.5, false);
    const stepTape = () => {
      const nextWow = dsp`(${wowSt.read()} + ${0.47 / sr}) % 1`;
      const nextFlut = dsp`(${flutSt.read()} + ${6.27 / sr}) % 1`;
      wowSt.write(nextWow);
      flutSt.write(nextFlut);
      return dsp`min(0.018 * ${lag}, ${0.003 * sr}) * ${ageExpr} * (sinTurns(${nextWow}) + 0.12 * sinTurns(${nextFlut}))`;
    };
    return b.emitLazyGtS1(
      typeExpr,
      half,
      () => b.emitLazyGtS1(oneHalf, typeExpr, stepTape, () => 0),
      () => 0
    );
  }
  const isTape = dsp`abs(${typeExpr} - 1) < 0.5 ? 1 : 0`;
  const nextWow = dsp`${isTape} > 0.5 ? (${wowSt.read()} + ${0.47 / sr}) % 1 : ${wowSt.read()}`;
  const nextFlut = dsp`${isTape} > 0.5 ? (${flutSt.read()} + ${6.27 / sr}) % 1 : ${flutSt.read()}`;
  wowSt.write(nextWow);
  flutSt.write(nextFlut);
  const mod = dsp`min(0.018 * ${lag}, ${0.003 * sr}) * ${ageExpr} * (sinTurns(${nextWow}) + 0.12 * sinTurns(${nextFlut}))`;
  return dsp`${isTape} > 0.5 ? ${mod} : 0`;
}

function tracePolyDelayHeadColor(
  ctx: ModuleTraceContext,
  states: {
    lowSt: ReturnType<ModuleTraceContext["state"]>;
    clockSt: ReturnType<ModuleTraceContext["state"]>;
    heldSt: ReturnType<ModuleTraceContext["state"]>;
    smoothSt: ReturnType<ModuleTraceContext["state"]>;
  },
  v: Expr,
  lag: Expr,
  typeExpr: Expr,
  ageExpr: Expr
): Expr {
  const { dsp, sr } = ctx;
  const { lowSt, clockSt, heldSt, smoothSt } = states;
  const isClean = dsp`${typeExpr} < 0.5 ? 1 : 0`;
  const isTape = dsp`abs(${typeExpr} - 1) < 0.5 ? 1 : 0`;
  const tapeAlpha = dsp`1 - exp(${(-2 * Math.PI) / sr} * (15500 - 13200 * ${ageExpr}))`;
  const bbdClock = dsp`min(${sr}, ((4096 - 3072 * ${ageExpr}) * ${sr}) / max(1, ${lag}))`;
  const bbdK = dsp`1 - exp(${(-2 * Math.PI) / sr} * min(15000, 0.35 * ${bbdClock}))`;
  const alpha = dsp`${isTape} > 0.5 ? ${tapeAlpha} : ${bbdK}`;
  const prevLow = lowSt.read();
  const nextLow = dsp`${isClean} > 0.5 ? ${prevLow} : (${prevLow} + ${alpha} * (${v} - ${prevLow}))`;
  lowSt.write(nextLow);
  const tapeGain = dsp`1 + 2.8 * ${ageExpr}`;
  const invTapeGain = dsp`1 / ${tapeGain}`;
  const tapeOut = dsp`tanh(${nextLow} * ${tapeGain}) * ${invTapeGain}`;
  const nextClkRaw = dsp`${clockSt.read()} + ${bbdClock} / ${sr}`;
  const sampleTrig = dsp`${nextClkRaw} >= 1 ? 1 : 0`;
  clockSt.write(
    dsp`${isClean} > 0.5 ? ${clockSt.read()} : (${isTape} > 0.5 ? ${clockSt.read()} : (${sampleTrig} > 0.5 ? ${nextClkRaw} - 1 : ${nextClkRaw}))`
  );
  const bbdGain = dsp`1 + ${ageExpr}`;
  const invBbdGain = dsp`1 / ${bbdGain}`;
  const nextHeld = dsp`${sampleTrig} > 0.5 ? tanh(${bbdGain} * ${nextLow}) * ${invBbdGain} : ${heldSt.read()}`;
  heldSt.write(dsp`${typeExpr} > 1.5 ? ${nextHeld} : ${heldSt.read()}`);
  const prevSm = smoothSt.read();
  const nextSm = dsp`${prevSm} + ${bbdK} * (${nextHeld} - ${prevSm})`;
  smoothSt.write(dsp`${typeExpr} > 1.5 ? ${nextSm} : ${prevSm}`);
  return dsp`${isClean} > 0.5 ? ${v} : (${isTape} > 0.5 ? ${tapeOut} : ${nextSm})`;
}

export function traceDelayHeadColor(
  ctx: ModuleTraceContext,
  tagPrefix: string,
  v: Expr,
  lag: Expr,
  typeExpr: Expr,
  ageExpr: Expr
): Expr {
  const { dsp, sr } = ctx;
  const lowSt = ctx.state(`${tagPrefix}:low`, 0, null);
  const clockSt = ctx.state(`${tagPrefix}:clk`, 0, null);
  const heldSt = ctx.state(`${tagPrefix}:held`, 0, null);
  const smoothSt = ctx.state(`${tagPrefix}:sm`, 0, null);
  if (typeExpr.poly) {
    return tracePolyDelayHeadColor(
      ctx,
      { lowSt, clockSt, heldSt, smoothSt },
      v,
      lag,
      typeExpr,
      ageExpr
    );
  }
  const b = ctx.builder;
  const half = b.constExpr(0.5, false);
  const oneHalf = b.constExpr(1.5, false);
  const runTape = () => {
    const tapeAlpha = dsp`1 - exp(${(-2 * Math.PI) / sr} * (15500 - 13200 * ${ageExpr}))`;
    const prevLow = lowSt.read();
    const nextLow = dsp`${prevLow} + ${tapeAlpha} * (${v} - ${prevLow})`;
    lowSt.write(nextLow);
    const tapeGain = dsp`1 + 2.8 * ${ageExpr}`;
    const invTapeGain = dsp`1 / ${tapeGain}`;
    return dsp`tanh(${nextLow} * ${tapeGain}) * ${invTapeGain}`;
  };
  const runBbd = () => {
    const bbdClock = dsp`min(${sr}, ((4096 - 3072 * ${ageExpr}) * ${sr}) / max(1, ${lag}))`;
    const bbdK = dsp`1 - exp(${(-2 * Math.PI) / sr} * min(15000, 0.35 * ${bbdClock}))`;
    const prevLow = lowSt.read();
    const nextLow = dsp`${prevLow} + ${bbdK} * (${v} - ${prevLow})`;
    lowSt.write(nextLow);
    const nextClkRaw = dsp`${clockSt.read()} + ${bbdClock} / ${sr}`;
    const sampleTrig = dsp`${nextClkRaw} >= 1 ? 1 : 0`;
    clockSt.write(dsp`${sampleTrig} > 0.5 ? ${nextClkRaw} - 1 : ${nextClkRaw}`);
    const bbdGain = dsp`1 + ${ageExpr}`;
    const invBbdGain = dsp`1 / ${bbdGain}`;
    const nextHeld = dsp`${sampleTrig} > 0.5 ? tanh(${bbdGain} * ${nextLow}) * ${invBbdGain} : ${heldSt.read()}`;
    heldSt.write(nextHeld);
    const prevSm = smoothSt.read();
    const nextSm = dsp`${prevSm} + ${bbdK} * (${nextHeld} - ${prevSm})`;
    smoothSt.write(nextSm);
    return nextSm;
  };
  return b.emitLazyGtS1(
    typeExpr,
    half,
    () => b.emitLazyGtS1(oneHalf, typeExpr, runTape, runBbd),
    () => v
  );
}
