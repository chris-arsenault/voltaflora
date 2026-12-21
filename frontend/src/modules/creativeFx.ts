import {
  allocDelayRing,
  emitBiquad,
  emitDelayRead,
  emitDelayWrite,
  emitFdn8,
} from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";
import {
  type FxPlotContext,
  makeStereoFx,
  traceBiquadLowpassCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";
import { divisions } from "./stereoFx";

const GATE = ["trigger", "gate"];
const DIVISION_BEATS = divisions.map((d) => d.beats);
export const SCRATCH_PATTERNS = [
  "Baby",
  "Chirp",
  "Tape Stop",
  "Half-Time",
  "Reverse",
  "Backspin",
] as const;

function divisionParam(label: string): [number, number, number, string, number] {
  return [0, divisions.length - 1, divisions.findIndex((d) => d.label === label), "division", 1];
}

// Pure TS mirror of the WASM scratch lag curve (normalized to cycleSamples) for the live plot.
function scratchLagNorm(pattern: number, u: number, depth: number): number {
  const mode = Math.round(pattern);
  if (mode === 0) return 0.22 * depth * (1 - Math.cos(4 * Math.PI * u));
  if (mode === 1) return 0.18 * depth * (1 - Math.cos(6 * Math.PI * u));
  if (mode === 2) {
    const k = 1 - u;
    return depth * (u - (1 - k * k * k) / 3);
  }
  if (mode === 3) return 0.5 * depth * u;
  if (mode === 4) return 2 * depth * u;
  return 1.9 * depth * u * u;
}

function traceScratchLag(
  ctx: ModuleTraceContext,
  u: Expr,
  pattern: Expr,
  depth: Expr
): { lagNorm: Expr; endFade: Expr } {
  const { dsp } = ctx;
  const baby = dsp`0.22 * ${depth} * (1 - cosTurns(2 * ${u}))`;
  const chirp = dsp`0.18 * ${depth} * (1 - cosTurns(3 * ${u}))`;
  const k = dsp`1 - ${u}`;
  const stop = dsp`${depth} * (${u} - (1 - ${k} * ${k} * ${k}) / 3)`;
  const half = dsp`0.5 * ${depth} * ${u}`;
  const rev = dsp`2 * ${depth} * ${u}`;
  const spin = dsp`1.9 * ${depth} * ${u} * ${u}`;
  const m = dsp`round(${pattern})`;
  const low = dsp`${m} < 0.5 ? ${baby} : (${m} < 1.5 ? ${chirp} : ${stop})`;
  const high = dsp`${m} < 3.5 ? ${half} : (${m} < 4.5 ? ${rev} : ${spin})`;
  const lagNorm = dsp`${m} < 2.5 ? ${low} : ${high}`;
  const edgeFade = dsp`min(1, min(${u} / 0.03, (1 - ${u}) / 0.04))`;
  const endFade = dsp`${m} > 1.5 ? ${edgeFade} : 1`;
  return { lagNorm, endFade };
}

function traceScratchWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const maxCycleSec = 2.0;
  const ringL = allocDelayRing(ctx, "scrL", maxCycleSec * 2.1);
  const ringR = allocDelayRing(ctx, "scrR", maxCycleSec * 2.1);
  const beatsTbl = ctx.stateBuffer("scrDivs", DIVISION_BEATS.length, DIVISION_BEATS, true);

  const phSt = ctx.state("scrPh", 0);
  ctx.bindState("phase", phSt, ["cell", 0]);
  const actSt = ctx.state("scrAct", 0, null);
  const trigSt = ctx.state("scrTrg", 0, null);
  const recSt = ctx.state("scrRec", 0, null);
  const cutSt = ctx.state("scrCut", 1, null);
  const lpCf = traceTickBiquadCoeffs(ctx, "scrLp", [p.Tone], () =>
    traceBiquadLowpassCoeffs(dsp, sr, dsp`1200 * pow(14, ${p.Tone})`, 0.72)
  );

  emitDelayWrite(ctx, ringL, inL);
  emitDelayWrite(ctx, ringR, inR);
  const rec = dsp`min(${ringL.cap - 8}, ${recSt.read()} + 1)`;
  recSt.write(rec);

  const beats = beatsTbl.readAt(p.Division, 0, DIVISION_BEATS.length);
  const bpm = dsp`max(1, ${ctx.extShared("host.bpm")})`;
  const cycleSmp = dsp`clamp((${sr} * ${beats} * 60) / ${bpm}, 256, ${Math.floor(ringL.cap * 0.46)})`;

  const hasTrig = Boolean(connected.Trigger);
  let u: Expr;
  let running: Expr;
  if (hasTrig) {
    const high = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
    const edge = dsp`${high} > 0.5 ? (${trigSt.read()} < 0.5 ? 1 : 0) : 0`;
    trigSt.write(high);
    const wasAct = actSt.read();
    const rawNext = dsp`${phSt.read()} + 1 / ${cycleSmp}`;
    const done = dsp`${rawNext} >= 1 ? 1 : 0`;
    running = dsp`${edge} > 0.5 ? 1 : (${wasAct} > 0.5 ? (${done} > 0.5 ? 0 : 1) : 0)`;
    u = dsp`${edge} > 0.5 ? 0 : (${running} > 0.5 ? ${rawNext} : 0)`;
    actSt.write(running);
  } else {
    running = ctx.builder.constExpr(1);
    u = dsp`(${phSt.read()} + 1 / ${cycleSmp}) % 1`;
  }
  phSt.write(u);

  const { lagNorm, endFade } = traceScratchLag(ctx, u, p.Pattern, p.Depth);
  const rawLag = dsp`2 + ${lagNorm} * ${cycleSmp}`;
  const lag = dsp`clamp(min(${rawLag}, max(2, ${rec} - 2)), 2, ${ringL.cap - 6})`;
  const readL = emitDelayRead(ctx, ringL, lag, 2);
  const readR = emitDelayRead(ctx, ringR, lag, 2);

  const cutTarget = dsp`sinTurns(${u} * 6) >= 0 ? 1 : 1 - ${p.Cut}`;
  const cutAlpha = dsp`min(1, 1000 / (${sr} * 3))`;
  const cutEnv = dsp`${cutSt.read()} + (${cutTarget} - ${cutSt.read()}) * ${cutAlpha}`;
  cutSt.write(cutEnv);

  const gain = dsp`${endFade} * ${cutEnv}`;
  const filtL = emitBiquad(ctx, "scrLpL", dsp`${readL} * ${gain}`, lpCf);
  const filtR = emitBiquad(ctx, "scrLpR", dsp`${readR} * ${gain}`, lpCf);

  return {
    l: dsp`${running} > 0.5 ? ${filtL} : ${inL}`,
    r: dsp`${running} > 0.5 ? ${filtR} : ${inR}`,
  };
}

function scratchPlot({ p, c, w, h, line, live }: FxPlotContext): void {
  const mode = Math.round(p.Pattern);
  const maxLag = mode >= 4 ? 2 : 1;
  line((x: number) => 0.88 - 0.72 * x, "#506468", 1);
  line(
    (x: number) => {
      const lag = scratchLagNorm(mode, x, p.Depth);
      const playPos = clamp(x - lag / maxLag, 0, 1);
      return 0.88 - 0.72 * playPos;
    },
    "#ff9e7d",
    2
  );
  const ph = typeof live?.phase === "number" ? clamp(live.phase, 0, 1) : -1;
  if (ph >= 0) {
    const px = 8 + ph * (w - 16);
    c.strokeStyle = "#fff1c7";
    c.lineWidth = 1.4;
    c.beginPath();
    c.moveTo(px, 6);
    c.lineTo(px, h - 18);
    c.stroke();
  }
  c.font = "11px monospace";
  c.fillStyle = "#ffd9c7";
  const name = SCRATCH_PATTERNS[mode] ?? "Baby";
  const div = divisions[Math.round(p.Division)]?.label ?? "1/2";
  c.fillText(`${name}  ${div}`, 9, h - 7);
}

interface GrainParams {
  ringL: { buf: StateBuffer; cap: number };
  ringR: { buf: StateBuffer; cap: number };
  grainSmp: Expr;
  pitchRatio: Expr;
  pos: Expr;
  spread: Expr;
  density: Expr;
  rng: { noise: () => Expr };
}

function traceSingleGrain(
  ctx: ModuleTraceContext,
  idx: number,
  gp: GrainParams
): { l: Expr; r: Expr } {
  const { dsp } = ctx;
  const phSt = ctx.state(`clPh${idx}`, idx * 0.25, null);
  const posSt = ctx.state(`clPs${idx}`, 0.1, null);
  const panSt = ctx.state(`clPn${idx}`, (idx % 2 ? 1 : -1) * 0.5, null);

  const phNext = dsp`${phSt.read()} + 1 / ${gp.grainSmp}`;
  const wrap = dsp`${phNext} >= 1 ? 1 : 0`;
  const ph = dsp`${wrap} > 0.5 ? ${phNext} - floor(${phNext}) : ${phNext}`;
  phSt.write(ph);

  const candPos = dsp`clamp(${gp.pos} + ${gp.spread} * 0.35 * ${gp.rng.noise()}, 0.01, 0.92)`;
  const gPos = dsp`${wrap} > 0.5 ? ${candPos} : ${posSt.read()}`;
  posSt.write(gPos);

  const basePan = idx % 2 === 0 ? -0.8 : 0.8;
  const candPan = dsp`clamp((${basePan} + 0.35 * ${gp.rng.noise()}) * ${gp.spread}, -1, 1)`;
  const gPan = dsp`${wrap} > 0.5 ? ${candPan} : ${panSt.read()}`;
  panSt.write(gPan);

  const maxRead = gp.ringL.cap - 16;
  const baseLag = dsp`4 + ${gPos} * ${Math.floor(gp.ringL.cap * 0.72)}`;
  const shiftLag = dsp`(1 - ${gp.pitchRatio}) * ${ph} * ${gp.grainSmp}`;
  const lag = dsp`clamp(${baseLag} + ${shiftLag}, 4, ${maxRead})`;
  const hann = dsp`0.5 - 0.5 * cosTurns(${ph})`;
  const win = dsp`pow(max(0, ${hann}), 1 + (1 - ${gp.density}) * 2.5)`;

  const sL = emitDelayRead(ctx, gp.ringL, lag, 2);
  const sR = emitDelayRead(ctx, gp.ringR, lag, 2);
  const gL = dsp`sqrt(0.5 * (1 - ${gPan}))`;
  const gR = dsp`sqrt(0.5 * (1 + ${gPan}))`;
  return { l: dsp`${sL} * ${win} * ${gL}`, r: dsp`${sR} * ${win} * ${gR}` };
}

function traceCloudsWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr } = ctx;
  const ringL = allocDelayRing(ctx, "clRL", 2.0);
  const ringR = allocDelayRing(ctx, "clRR", 2.0);
  const rng = ctx.state("clRng", 0, null);
  const frozen = dsp`(${p.Freeze} > 0.5 ? 1 : 0) + (${portScalar(r.Freeze)} > 0 ? 1 : 0) > 0.5 ? 1 : 0`;
  const holdL = emitDelayRead(ctx, ringL, ringL.cap - 2, 0);
  const holdR = emitDelayRead(ctx, ringR, ringR.cap - 2, 0);
  emitDelayWrite(ctx, ringL, dsp`${frozen} > 0.5 ? ${holdL} : ${inL}`);
  emitDelayWrite(ctx, ringR, dsp`${frozen} > 0.5 ? ${holdR} : ${inR}`);

  const grainSmp = dsp`clamp((${p.Size} * ${sr}) / 1000, 128, ${Math.floor(ringL.cap * 0.45)})`;
  const pitchRatio = dsp`exp2(${p.Pitch} / 12)`;
  const gp: GrainParams = {
    ringL,
    ringR,
    grainSmp,
    pitchRatio,
    pos: p.Position,
    spread: p.Spread,
    density: p.Density,
    rng,
  };
  const g0 = traceSingleGrain(ctx, 0, gp);
  const g1 = traceSingleGrain(ctx, 1, gp);
  const g2 = traceSingleGrain(ctx, 2, gp);
  const g3 = traceSingleGrain(ctx, 3, gp);
  return {
    l: dsp`tanh((${g0.l} + ${g1.l} + ${g2.l} + ${g3.l}) * 0.65)`,
    r: dsp`tanh((${g0.r} + ${g1.r} + ${g2.r} + ${g3.r}) * 0.65)`,
  };
}

function cloudsPlot({ p, c, w, h }: FxPlotContext): void {
  const count = Math.round(4 + p.Density * 12);
  const cx = 14 + p.Position * (w - 28);
  for (let i = 0; i < count; i++) {
    const hash = Math.sin(i * 12.9898) * 43758.5453;
    const f = hash - Math.floor(hash);
    const gx = clamp(cx + (f - 0.5) * p.Spread * w * 0.65, 8, w - 8);
    const gy = h * (0.2 + 0.52 * ((i * 0.37) % 1));
    const rx = Math.max(4, (p.Size / 400) * 26);
    c.fillStyle = p.Freeze > 0.5 ? "rgba(150,235,255,0.45)" : "rgba(182,158,255,0.45)";
    c.beginPath();
    c.ellipse(gx, gy, rx, 5 + p.Density * 4, 0, 0, Math.PI * 2);
    c.fill();
  }
  c.font = "11px monospace";
  c.fillStyle = "#e0d4ff";
  const st = p.Pitch >= 0 ? `+${Math.round(p.Pitch)}` : `${Math.round(p.Pitch)}`;
  c.fillText(`${Math.round(p.Size)} ms  ${st} st${p.Freeze > 0.5 ? "  FREEZE" : ""}`, 9, h - 7);
}

function tracePitchPair(
  ctx: ModuleTraceContext,
  ring: { buf: StateBuffer; cap: number },
  ph: Expr,
  grain: number
): Expr {
  const { dsp } = ctx;
  const p2 = dsp`(${ph} + 0.5) % 1`;
  const w1 = dsp`0.5 - 0.5 * cosTurns(${ph})`;
  const w2 = dsp`0.5 - 0.5 * cosTurns(${p2})`;
  const t1 = emitDelayRead(ctx, ring, dsp`4 + ${ph} * ${grain}`, 2);
  const t2 = emitDelayRead(ctx, ring, dsp`4 + ${p2} * ${grain}`, 2);
  return dsp`${t1} * ${w1} + ${t2} * ${w2}`;
}

function traceShimmerWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const grain = Math.round(sr * 0.075);
  const psL = allocDelayRing(ctx, "shPsL", 0.12);
  const psR = allocDelayRing(ctx, "shPsR", 0.12);
  const phSt = ctx.state("shPh", 0, null);
  const fbLSt = ctx.state("shFbL", 0, null);
  const fbRSt = ctx.state("shFbR", 0, null);
  const lpCf = traceTickBiquadCoeffs(ctx, "shLp", [p.Damp], () =>
    traceBiquadLowpassCoeffs(dsp, sr, dsp`14000 * pow(0.14, ${p.Damp})`, 0.7)
  );

  const feedL = dsp`tanh(${inL} + ${fbLSt.read()} * ${p.Shimmer} * 0.58)`;
  const feedR = dsp`tanh(${inR} + ${fbRSt.read()} * ${p.Shimmer} * 0.58)`;
  const dampAlpha = dsp`clamp(0.08 + ${p.Damp} * 0.62, 0.05, 0.85)`;
  const preMs = dsp`8 + ${p.Size} * 42`;
  const tank = emitFdn8(ctx, "shTank", {
    inL: feedL,
    inR: feedR,
    preMs,
    decayS: p.Decay,
    dampAlpha,
    width: ctx.builder.constExpr(0.85),
  });

  emitDelayWrite(ctx, psL, tank.outL);
  emitDelayWrite(ctx, psR, tank.outR);
  const ratio = dsp`exp2(${p.Shift} / 12)`;
  const inc = dsp`(1 - ${ratio}) / ${grain}`;
  const ph = dsp`((${phSt.read()} + ${inc}) % 1 + 1) % 1`;
  phSt.write(ph);

  const shL = emitBiquad(ctx, "shLpL", tracePitchPair(ctx, psL, ph, grain), lpCf);
  const shR = emitBiquad(ctx, "shLpR", tracePitchPair(ctx, psR, ph, grain), lpCf);
  fbLSt.write(dsp`tanh(${shL})`);
  fbRSt.write(dsp`tanh(${shR})`);

  return {
    l: dsp`${tank.outL} * (1 - ${p.Shimmer} * 0.25) + ${shL} * ${p.Shimmer} * 0.55`,
    r: dsp`${tank.outR} * (1 - ${p.Shimmer} * 0.25) + ${shR} * ${p.Shimmer} * 0.55`,
  };
}

function shimmerPlot({ p, c, h, line }: FxPlotContext): void {
  line((x: number) => 0.85 - 0.7 * Math.exp(-x * (5 - p.Decay * 0.25)), "#9ad9ff", 1.8);
  line(
    (x: number) => 0.85 - 0.65 * p.Shimmer * Math.sin(x * Math.PI) * Math.exp(-x * 1.4),
    "#ffd996",
    1.8
  );
  c.font = "11px monospace";
  c.fillStyle = "#e4f2ff";
  const st = p.Shift >= 0 ? `+${Math.round(p.Shift)}` : `${Math.round(p.Shift)}`;
  c.fillText(`${p.Decay.toFixed(1)} s  ${st} st  ${Math.round(p.Shimmer * 100)}%`, 9, h - 7);
}

export const creativeFxModules: Record<string, ModuleDefinition> = {
  scratch: makeStereoFx({
    name: "DJ Scratch",
    color: "#ff9e7d",
    description:
      "Tempo-synced time-buffer scratcher and tape-stop shaper. Run continuously in sync or patch Trigger for one-shot scratches, chirps, half-time drops and backspins.",
    extraInputs: { Trigger: GATE },
    params: {
      Pattern: [0, SCRATCH_PATTERNS.length - 1, 0, "scratchMode", 1],
      Division: divisionParam("1/2"),
      Depth: [0, 1, 0.8, "%"],
      Cut: [0, 1, 0.25, "%"],
      Tone: [0, 1, 0.85, "%"],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.05,
    render: scratchPlot,
    traceWet: traceScratchWet,
  }),
  clouds: makeStereoFx({
    name: "Granular Cloud",
    color: "#b89eff",
    description:
      "Stereo granular texture synthesizer. Captures live audio into a 2-second buffer and scatters overlapping pitch-shifted, panned grains. Enable Freeze to hold and scrub.",
    extraInputs: { Freeze: GATE },
    params: {
      Position: [0, 1, 0.25, "%"],
      Size: [20, 400, 120, "ms", 0, "log"],
      Density: [0, 1, 0.72, "%"],
      Pitch: [-24, 24, 0, "st"],
      Spread: [0, 1, 0.55, "%"],
      Freeze: [0, 1, 0, "switch", 1],
      Mix: [0, 1, 0.65, "%"],
    },
    withMonoOut: true,
    tailGap: 0.1,
    render: cloudsPlot,
    traceWet: traceCloudsWet,
  }),
  shimmer: makeStereoFx({
    name: "Shimmer Reverb",
    color: "#9ad9ff",
    description:
      "Stereo FDN reverb with a pitch-shifted feedback tank for octave and fifth ambient shimmer tails.",
    params: {
      Size: [0, 1, 0.55, "%"],
      Decay: [0.4, 14, 4.5, "s", 0, "log"],
      Shimmer: [0, 1, 0.55, "%"],
      Shift: [-12, 24, 12, "st", 1],
      Damp: [0, 1, 0.35, "%"],
      Mix: [0, 1, 0.48, "%"],
    },
    withMonoOut: true,
    tailGap: 0.35,
    render: shimmerPlot,
    traceWet: traceShimmerWet,
  }),
};
