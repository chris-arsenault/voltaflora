import { allocDelayRing, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { portScalar } from "./dspHelpers";
import { type FxPlotContext, makeStereoFx } from "./fxShared";
import { traceSeededRng } from "./seededRng";
import { cycles } from "./synthesis";

const GATE = ["trigger", "gate"];

export const CORRUPT_MODES = ["BitFlip", "StuckBit", "PacketLoss", "Underrun", "Mixed"] as const;

const BIT_WEIGHTS = [2048, 512, 128, 32] as const;

function traceBitDamage(
  dsp: DspTemplateTag,
  sample: Expr,
  mask: Expr,
  bitSel: Expr,
  stuckMode: Expr,
  stuckVal: Expr
): Expr {
  let q: Expr = dsp`round(clamp(${sample}, -1, 1) * 2048) + 2048`;
  for (let i = 0; i < BIT_WEIGHTS.length; i++) {
    const w = BIT_WEIGHTS[i];
    const thresh = (3 - i) * 0.24;
    const bit: Expr = dsp`floor(${q} / ${w}) % 2`;
    const flipOn: Expr = dsp`${mask} > ${thresh} ? (floor(${bitSel} * ${1 + i * 3.7}) % 2 > 0.5 ? 1 : 0) : 0`;
    const flipped: Expr = dsp`1 - ${bit}`;
    const targetBit: Expr = dsp`${stuckMode} > 0.5 ? ${stuckVal} : ${flipped}`;
    q = dsp`${flipOn} > 0.5 ? ${q} + (${targetBit} - ${bit}) * ${w} : ${q}`;
  }
  return dsp`clamp((${q} - 2048) / 2048, -1, 1)`;
}

function traceCorruptWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr } = ctx;
  const ringL = allocDelayRing(ctx, "crpL", 0.16);
  const ringR = allocDelayRing(ctx, "crpR", 0.16);

  const trigZSt = ctx.state("crpTrZ", 0, null);
  const clkSt = ctx.state("crpClk", 0, null);
  const remSt = ctx.state("crpRem", 0, null);
  const envSt = ctx.state("crpEnv", 0, null);
  const subSt = ctx.state("crpSub", 0, null);
  const selSt = ctx.state("crpSel", 1, null);
  const stkSt = ctx.state("crpStk", 0, null);
  const undLenSt = ctx.state("crpULen", 256, null);
  const undPhSt = ctx.state("crpUPh", 0, null);

  emitDelayWrite(ctx, ringL, inL);
  emitDelayWrite(ctx, ringR, inR);

  const trigHigh = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
  const trigEdge = dsp`${trigHigh} > 0.5 ? (${trigZSt.read()} < 0.5 ? 1 : 0) : 0`;
  trigZSt.write(trigHigh);

  const clkNext = dsp`${clkSt.read()} + (8 + 56 * ${p.Rate}) / ${sr}`;
  const clkTick = dsp`${clkNext} >= 1 ? 1 : 0`;
  clkSt.write(dsp`${clkTick} > 0.5 ? ${clkNext} - floor(${clkNext}) : ${clkNext}`);

  const rem0 = remSt.read();
  const advance = dsp`(${trigEdge} + ${clkTick}) > 0.5 ? 1 : 0`;
  const rng = traceSeededRng(ctx, "crpRng", p.Seed, advance);

  const idle = dsp`${rem0} <= 0.5 ? 1 : 0`;
  const autoFire = dsp`${clkTick} > 0.5 ? (${idle} > 0.5 ? (${rng.u1} < ${p.Rate} * ${p.Rate} * 0.72 ? 1 : 0) : 0) : 0`;
  const launch = dsp`(${trigEdge} + ${autoFire}) > 0.5 ? 1 : 0`;

  const burstSmp = dsp`max(16, round(${sr} * ${p.Burst} * 0.001 * (0.55 + 0.9 * ${rng.u2})))`;
  const rem = dsp`${launch} > 0.5 ? ${burstSmp} : max(0, ${rem0} - 1)`;
  remSt.write(rem);

  const active = dsp`${rem} > 0.5 ? 1 : 0`;
  const subPicked = dsp`${p.Mode} < 3.5 ? round(${p.Mode}) : min(3, floor(${rng.u3} * 4))`;
  const subMode = dsp`${launch} > 0.5 ? ${subPicked} : ${subSt.read()}`;
  const bitSel = dsp`${launch} > 0.5 ? 1 + floor(${rng.u4} * 15) : ${selSt.read()}`;
  const stuckVal = dsp`${launch} > 0.5 ? (${rng.u2} > 0.5 ? 1 : 0) : ${stkSt.read()}`;
  const undLen = dsp`${launch} > 0.5 ? clamp(round(${sr} * (0.002 + 0.016 * ${p.Mask} * ${rng.u4})), 32, ${Math.floor(ringL.cap * 0.4)}) : ${undLenSt.read()}`;
  subSt.write(subMode);
  selSt.write(bitSel);
  stkSt.write(stuckVal);
  undLenSt.write(undLen);

  const undPh = dsp`${launch} > 0.5 ? 0 : (${undPhSt.read()} + 1) % max(32, ${undLen})`;
  undPhSt.write(undPh);

  const isStuck = dsp`abs(${subMode} - 1) < 0.5 ? 1 : 0`;
  const isDrop = dsp`abs(${subMode} - 2) < 0.5 ? 1 : 0`;
  const isUnd = dsp`${subMode} > 2.5 ? 1 : 0`;

  const bitL = traceBitDamage(dsp, inL, p.Mask, bitSel, isStuck, stuckVal);
  const bitR = traceBitDamage(dsp, inR, p.Mask, bitSel, isStuck, stuckVal);

  const staleLag = dsp`clamp(round(${sr} * (0.015 + 0.045 * ${p.Mask})), 8, ${ringL.cap - 6})`;
  const subL = emitDelayRead(ctx, ringL, staleLag, 2);
  const subR = emitDelayRead(ctx, ringR, staleLag, 2);
  const dropL = dsp`${stuckVal} > 0.5 ? 0 : ${subL}`;
  const dropR = dsp`${stuckVal} > 0.5 ? 0 : ${subR}`;

  const undLag = dsp`clamp(2 + ${undPh}, 2, ${ringL.cap - 6})`;
  const undL = emitDelayRead(ctx, ringL, undLag, 2);
  const undR = emitDelayRead(ctx, ringR, undLag, 2);

  const faultL = dsp`${isUnd} > 0.5 ? ${undL} : (${isDrop} > 0.5 ? ${dropL} : ${bitL})`;
  const faultR = dsp`${isUnd} > 0.5 ? ${undR} : (${isDrop} > 0.5 ? ${dropR} : ${bitR})`;

  const recStep = dsp`${p.Recovery} < 1 ? 1 : min(1, 1000 / (${sr} * ${p.Recovery}))`;
  const envPrev = envSt.read();
  const env = dsp`${active} > 0.5 ? 1 : max(0, ${envPrev} - ${recStep})`;
  envSt.write(env);

  return {
    l: dsp`lerp(${inL}, ${faultL}, ${env})`,
    r: dsp`lerp(${inR}, ${faultR}, ${env})`,
  };
}

function corruptPlot({ p, c, w, h }: FxPlotContext): void {
  const mode = Math.round(p.Mode);
  const cols = 16;
  const step = (w - 18) / cols;
  for (let i = 0; i < cols; i++) {
    const hash = Math.sin((i + 1) * 12.9898 + p.Seed * 0.13) * 43758.5453;
    const u = hash - Math.floor(hash);
    const bad = u < p.Rate;
    c.fillStyle = bad ? "#ff7ca8" : "#6b8892";
    const bh = bad ? h * (0.15 + 0.55 * p.Mask) : h * 0.34;
    c.fillRect(9 + i * step, h * 0.72 - bh, Math.max(2, step - 2), bh);
  }
  c.font = "11px monospace";
  c.fillStyle = "#ffc8dc";
  c.fillText(`${CORRUPT_MODES[mode] ?? "BitFlip"}  ${Math.round(p.Rate * 100)}%`, 9, h - 7);
}

function traceGlitchClock(ctx: ModuleTraceContext, rstEdge: Expr): Expr {
  const { dsp, p, r, sr, n, connected } = ctx;
  const clkZSt = ctx.state("glClkZ", 0, null);
  const phSt = ctx.state("glPh", 0, null);

  if (connected.Clock) {
    const high = dsp`${portScalar(r.Clock)} > 0 ? 1 : 0`;
    const edge = dsp`${high} > 0.5 ? (${clkZSt.read()} < 0.5 ? 1 : 0) : 0`;
    clkZSt.write(high);
    return edge;
  }
  const basePh = dsp`${rstEdge} > 0.5 ? 0 : ${phSt.read()}`;
  const step =
    n.sync !== false
      ? dsp`${cycles[n.division ?? 7] ?? 8} * ${ctx.extShared("host.delta")}`
      : dsp`1000 / max(10, ${p.Duration} * ${sr})`;
  const next = dsp`${basePh} + ${step}`;
  const tick = dsp`${next} >= 1 ? 1 : 0`;
  phSt.write(dsp`${tick} > 0.5 ? ${next} - floor(${next}) : ${next}`);
  return tick;
}

function traceGlitch(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const trigZSt = ctx.state("glTrZ", 0, null);
  const rstZSt = ctx.state("glRsZ", 0, null);
  const remSt = ctx.state("glRem", 0, null);
  const tgtIntSt = ctx.state("glTInt", 0, null);
  const tgtASt = ctx.state("glTA", 0, null);
  const tgtBSt = ctx.state("glTB", 0, null);
  const intSt = ctx.state("glInt", 0, null);
  const aSt = ctx.state("glA", 0, null);
  const bSt = ctx.state("glB", 0, null);
  const recSt = ctx.state("glRec", 0, null);

  const trigHigh = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
  const trigEdge = dsp`${trigHigh} > 0.5 ? (${trigZSt.read()} < 0.5 ? 1 : 0) : 0`;
  trigZSt.write(trigHigh);

  const rstHigh = dsp`${portScalar(r.Reset)} > 0 ? 1 : 0`;
  const rstEdge = dsp`${rstHigh} > 0.5 ? (${rstZSt.read()} < 0.5 ? 1 : 0) : 0`;
  rstZSt.write(rstHigh);

  const tick = traceGlitchClock(ctx, rstEdge);
  const advance = dsp`(${tick} + ${trigEdge}) > 0.5 ? 1 : 0`;
  const rng = traceSeededRng(ctx, "glRng", p.Seed, advance, rstEdge);

  const rem0 = remSt.read();
  const idle = dsp`${rem0} <= 0.5 ? 1 : 0`;
  const autoLaunch = dsp`${tick} > 0.5 ? (${idle} > 0.5 ? (${rng.u1} < ${p.Density} ? 1 : 0) : 0) : 0`;
  const launch = dsp`(${trigEdge} + ${autoLaunch}) > 0.5 ? 1 : 0`;

  const durSmp = dsp`max(16, round(${sr} * ${p.Duration} * 0.001 * (0.65 + 0.7 * ${rng.u2})))`;
  const rem = dsp`${rstEdge} > 0.5 ? 0 : (${launch} > 0.5 ? ${durSmp} : max(0, ${rem0} - 1))`;
  remSt.write(rem);

  const active = dsp`${rem} > 0.5 ? 1 : 0`;
  const justEnded = dsp`${rem0} > 0.5 ? (${rem} <= 0.5 ? 1 : 0) : 0`;

  const newInt = dsp`(0.45 + 0.55 * ${rng.u2}) * ${p.Severity}`;
  const newA = dsp`(${rng.u3} * 2 - 1) * ${p.Severity}`;
  const rawB = dsp`(${rng.u4} * 2 - 1) * ${p.Severity}`;
  const newB = dsp`lerp(${rawB}, ${newA}, ${p.Correlation})`;

  const tgtInt = dsp`${launch} > 0.5 ? ${newInt} : ${tgtIntSt.read()}`;
  const tgtA = dsp`${launch} > 0.5 ? ${newA} : ${tgtASt.read()}`;
  const tgtB = dsp`${launch} > 0.5 ? ${newB} : ${tgtBSt.read()}`;
  tgtIntSt.write(tgtInt);
  tgtASt.write(tgtA);
  tgtBSt.write(tgtB);

  const atkAlpha = 1 - Math.exp(-1 / (sr * 0.002));
  const relAlpha = dsp`${p.Recovery} < 1 ? 1 : 1 - exp(-1 / max(1, ${sr} * ${p.Recovery} * 0.001 * 0.35))`;
  const alpha = dsp`${active} > 0.5 ? ${atkAlpha} : ${relAlpha}`;

  const dstInt = dsp`${active} > 0.5 ? ${tgtInt} : 0`;
  const dstA = dsp`${active} > 0.5 ? ${tgtA} : 0`;
  const dstB = dsp`${active} > 0.5 ? ${tgtB} : 0`;

  const curInt = dsp`${intSt.read()} + (${dstInt} - ${intSt.read()}) * ${alpha}`;
  const curA = dsp`${aSt.read()} + (${dstA} - ${aSt.read()}) * ${alpha}`;
  const curB = dsp`${bSt.read()} + (${dstB} - ${bSt.read()}) * ${alpha}`;

  const outInt = dsp`abs(${curInt}) < 0.0002 ? 0 : ${curInt}`;
  const outA = dsp`abs(${curA}) < 0.0002 ? 0 : ${curA}`;
  const outB = dsp`abs(${curB}) < 0.0002 ? 0 : ${curB}`;
  intSt.write(outInt);
  aSt.write(outA);
  bSt.write(outB);

  const recDecay = dsp`1 - 1 / max(1, ${sr} * max(12, ${p.Recovery}) * 0.001)`;
  const recVal = dsp`${launch} > 0.5 ? 0 : (${justEnded} > 0.5 ? 1 : ${recSt.read()} * ${recDecay})`;
  const outRec = dsp`${recVal} < 0.0005 ? 0 : ${recVal}`;
  recSt.write(outRec);

  ctx.setOutput("Gate", active);
  ctx.setOutput("Intensity", outInt);
  ctx.setOutput("A", outA);
  ctx.setOutput("B", outB);
  ctx.setOutput("Recover", outRec);
}

export const glitchModules: Record<string, ModuleDefinition> = {
  corrupt: makeStereoFx({
    name: "Data Corruptor",
    color: "#ff7ca8",
    description:
      "Seeded digital malfunction simulator: bit flips, stuck bits, packet loss and buffer underrun bursts with controllable recovery and external Trigger.",
    extraInputs: { Trigger: GATE },
    params: {
      Mode: [0, 4, 4, "corruptMode", 1],
      Rate: [0, 1, 0.28, "%"],
      Mask: [0, 1, 0.55, "%"],
      Burst: [2, 250, 28, "ms", 0, "log"],
      Recovery: [0, 250, 18, "ms"],
      Seed: [1, 65535, 137, "", 1],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.05,
    render: corruptPlot,
    traceWet: traceCorruptWet,
  }),
  glitch: {
    name: "Glitch Controller",
    color: "#ffbc86",
    description:
      "Seeded coordinator for temporary correlated modulation excursions. Fires Gate, Intensity, correlated A/B CV bursts and Recover, then returns cleanly to zero.",
    inputs: { Clock: GATE, Trigger: GATE, Reset: GATE },
    outputs: { Gate: "gate", Intensity: "cv", A: "cv", B: "cv", Recover: "cv" },
    params: {
      Density: [0, 1, 0.32, "%"],
      Severity: [0, 1, 0.65, "%"],
      Duration: [10, 1000, 140, "ms", 0, "log"],
      Correlation: [0, 1, 0.6, "%"],
      Recovery: [0, 300, 45, "ms"],
      Seed: [1, 65535, 137, "", 1],
    },
    trace: traceGlitch,
  },
};
