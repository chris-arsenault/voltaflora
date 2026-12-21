import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition, Parameter } from "../engine/model";
import {
  portScalar,
  traceAnalogDrift,
  traceBandlimitedOscWave,
  traceFilterCell,
  traceShapeAnalogOsc,
} from "./dspHelpers";
import { filterPlot } from "./tone";

const continuous = ["audio", "cv", "pitch", "gate", "trigger", "velocity"];
const gateTypes = ["trigger", "gate"];
const pct = (v = 0.5): Parameter => [0, 1, v, "%"];

function traceAdsr(
  ctx: ModuleTraceContext,
  tag: string,
  gateInput: Expr,
  attack: Expr,
  decay: Expr,
  sustain: Expr,
  release: Expr
): Expr {
  const { dsp, sr } = ctx;
  const aSt = ctx.state(`${tag}_a`, 0);
  const bSt = ctx.state(`${tag}_b`, 0);
  const zSt = ctx.state(`${tag}_z`, 0);
  const high = dsp`${gateInput} > 0 ? 1 : 0`;
  const prevHigh = dsp`${zSt.read()} > 0 ? 1 : 0`;
  const atkFlag = ctx.inputAttack("Gate");
  const retrig = dsp`${high} > 0.5 ? ((${prevHigh} < 0.5 ? 1 : 0) + (${atkFlag} > 0.5 ? 1 : 0) > 0.5 ? 1 : 0) : 0`;

  const a0 = aSt.read();
  const b0 = dsp`${retrig} > 0.5 ? 1 : ${bSt.read()}`;
  const relA = dsp`${a0} * (1 - min(1, 5000 / (${release} * ${sr})))`;
  const atkRaw = dsp`${a0} + 1000 / (${attack} * ${sr})`;
  const atkDone = dsp`${atkRaw} >= 1 ? 1 : 0`;
  const atkA = dsp`${atkDone} > 0.5 ? 1 : ${atkRaw}`;
  const atkB = dsp`${atkDone} > 0.5 ? 0 : 1`;
  const decA = dsp`${a0} + (${sustain} - ${a0}) * min(1, 5000 / (${decay} * ${sr}))`;

  const nextA = dsp`${high} < 0.5 ? ${relA} : (${b0} > 0.5 ? ${atkA} : ${decA})`;
  const nextB = dsp`${high} < 0.5 ? ${b0} : (${b0} > 0.5 ? ${atkB} : 0)`;
  aSt.write(nextA);
  bSt.write(nextB);
  zSt.write(gateInput);
  return nextA;
}

function traceSingleVoiceOsc(
  ctx: ModuleTraceContext,
  idx: 1 | 2 | 3,
  basePitch: Expr,
  fm: Expr,
  driftPitch: Expr,
  freePhase: Expr,
  analogOn: Expr,
  warmth: Expr
): Expr {
  const { dsp, p, sr, builder: b } = ctx;
  const aSt = ctx.state(`a${idx}`, (idx - 1) * 0.17);
  const initSt = ctx.state(`init${idx}`, 0, null);
  const tune = p["Tune" + idx];
  const fine = p["Fine" + idx];
  const wave = p["Wave" + idx];
  const level = p["Level" + idx];
  const semi = dsp`${basePitch} + ${tune} + ${fine} / 100 + 12 * ${fm} + ${driftPitch}`;
  const step = dsp`min(0.46, (440 * exp2((${semi} - 69) / 12)) / ${sr})`;
  const basePh = b.emitLazyGtS1(
    analogOn,
    b.constExpr(0.5, false),
    () => {
      const prev = initSt.read();
      initSt.write(1);
      const cur = aSt.read();
      return dsp`${prev} < 0.5 ? (${cur} + ${freePhase} + ${(idx - 1) * 0.31}) % 1 : ${cur}`;
    },
    () => aSt.read()
  );
  const nextPh = dsp`(${basePh} + ${step}) % 1`;
  aSt.write(nextPh);
  const raw = traceBandlimitedOscWave(dsp, wave, nextPh, step);
  return dsp`${traceShapeAnalogOsc(dsp, raw, warmth, analogOn)} * ${level}`;
}

function traceOsc3(ctx: ModuleTraceContext): void {
  const { dsp, r } = ctx;
  const drift = traceAnalogDrift(ctx, "osc3Ana", false);
  const { analog } = drift;
  const pitch = portScalar(r.Pitch);
  const fm = portScalar(r.FM);
  const o1 = traceSingleVoiceOsc(
    ctx,
    1,
    pitch,
    fm,
    drift.pitchSemi,
    drift.freePhase,
    analog.on,
    analog.warmth
  );
  const o2 = traceSingleVoiceOsc(
    ctx,
    2,
    pitch,
    fm,
    drift.pitchSemi,
    drift.freePhase,
    analog.on,
    analog.warmth
  );
  const o3 = traceSingleVoiceOsc(
    ctx,
    3,
    pitch,
    fm,
    drift.pitchSemi,
    drift.freePhase,
    analog.on,
    analog.warmth
  );
  ctx.setOutput("Out", dsp`clamp((${o1} + ${o2} + ${o3}) * 0.58, -4, 4)`);
}

function traceEnvVca(ctx: ModuleTraceContext): void {
  const { dsp, p, r } = ctx;
  const gate = portScalar(r.Gate);
  const env = traceAdsr(ctx, "ev", gate, p.Attack, p.Decay, p.Sustain, p.Release);
  const velSt = ctx.state("vel", 1);
  const prevG = ctx.state("evPrevG", 0);
  const high = dsp`${gate} > 0 ? 1 : 0`;
  const retrig = dsp`${high} > 0.5 ? ((${prevG.read()} < 0.5 ? 1 : 0) + (${ctx.inputAttack("Gate")} > 0.5 ? 1 : 0) > 0.5 ? 1 : 0) : 0`;
  const velIn = ctx.connected.Vel
    ? dsp`clamp(${portScalar(r.Vel)}, 0, 1)`
    : ctx.builder.constExpr(1);
  const velHeld = dsp`${retrig} > 0.5 ? ${velIn} : ${velSt.read()}`;
  velSt.write(velHeld);
  prevG.write(high);

  const velScale = dsp`lerp(1, ${velHeld}, ${p.VelAmt})`;
  const gain = dsp`${env} * ${p.Level} * ${velScale}`;
  ctx.setOutput("Env", env);
  ctx.setOutput("Out", dsp`clamp(${portScalar(r.In)} * ${gain}, -8, 8)`);
}

function traceEnvFilter(ctx: ModuleTraceContext): void {
  const { dsp, p, r } = ctx;
  const env = traceAdsr(ctx, "ef", portScalar(r.Gate), p.Attack, p.Decay, p.Sustain, p.Release);
  const pitch = r.Pitch ? portScalar(r.Pitch) : ctx.builder.constExpr(60);
  const keyCv = dsp`((${pitch} - 60) / 60) * ${p.Key}`;
  const modCv = dsp`${env} * ${p.EnvAmt} + ${portScalar(r.CV)} + ${keyCv}`;
  const res = traceFilterCell(ctx, "eflt", {
    input: portScalar(r.In),
    cv: modCv,
    pitch,
    cutoff: p.Cutoff,
    res: p.Res,
    mode: p.Mode,
    drive: ctx.builder.constExpr(0),
    bias: ctx.builder.constExpr(0),
    amount: 1,
    bindCutProp: "cut",
  });
  ctx.setOutput("Out", res.out);
  ctx.setOutput("Env", env);
}

function traceFadeLfo(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const phSt = ctx.state("ph", 0);
  const rstSt = ctx.state("rst", 0);
  const ageSt = ctx.state("age", 0);
  const fadeSt = ctx.state("fade", 0);
  const gSt = ctx.state("gPrev", 0);

  const rstHigh = dsp`${portScalar(r.Reset)} > 0 ? 1 : 0`;
  const rstEdge = dsp`${rstHigh} > 0.5 ? (${rstSt.read()} < 0.5 ? 1 : 0) : 0`;
  rstSt.write(rstHigh);

  const gateConn = Boolean(ctx.connected.Gate);
  const gHigh = gateConn ? dsp`${portScalar(r.Gate)} > 0 ? 1 : 0` : ctx.builder.constExpr(1);
  const gEdge = gateConn
    ? dsp`${gHigh} > 0.5 ? (${gSt.read()} < 0.5 ? 1 : 0) : 0`
    : ctx.builder.constExpr(0);
  gSt.write(gHigh);

  const nextPh = dsp`((${rstEdge} > 0.5 ? 0 : ${phSt.read()}) + ${p.Rate} / ${sr}) % 1`;
  phSt.write(nextPh);

  const wave = traceBandlimitedOscWave(dsp, p.Wave, nextPh, dsp`min(0.45, ${p.Rate} / ${sr})`);

  let fadeEnv: Expr;
  if (!gateConn) {
    fadeEnv = ctx.builder.constExpr(1);
  } else {
    const nextAge = dsp`${gEdge} > 0.5 ? 0 : (${gHigh} > 0.5 ? ${ageSt.read()} + 1000 / ${sr} : 0)`;
    ageSt.write(nextAge);
    const delayDone = dsp`${nextAge} >= ${p.Delay} ? 1 : 0`;
    const rise = dsp`min(1, ${fadeSt.read()} + 1000 / max(1, ${p.Fade} * ${sr}))`;
    const fall = dsp`${fadeSt.read()} * (1 - min(1, 5000 / (120 * ${sr})))`;
    const nextFade = dsp`${gEdge} > 0.5 ? 0 : (${gHigh} > 0.5 ? (${delayDone} > 0.5 ? ${rise} : 0) : ${fall})`;
    fadeSt.write(nextFade);
    fadeEnv = nextFade;
  }

  ctx.setOutput("Out", dsp`${wave} * ${fadeEnv} * ${p.Depth}`);
}

export const comboModules: Record<string, ModuleDefinition> = {
  osc3: {
    name: "3× Oscillator",
    color: "#8ce4b4",
    pitched: true,
    defaults: { Pitch: 48 },
    inputs: { Pitch: ["pitch"], FM: continuous },
    outputs: { Out: "audio" },
    params: {
      Wave1: [0, 3, 1, "wave", 1],
      Tune1: [-24, 24, 0, "st", 1],
      Fine1: [-100, 100, 0, "ct"],
      Level1: pct(0.7),
      Wave2: [0, 3, 1, "wave", 1],
      Tune2: [-24, 24, 0, "st", 1],
      Fine2: [-100, 100, 7, "ct"],
      Level2: pct(0.5),
      Wave3: [0, 3, 2, "wave", 1],
      Tune3: [-24, 24, -12, "st", 1],
      Fine3: [-100, 100, -5, "ct"],
      Level3: pct(0.35),
    },
    description:
      "Three pre-summed oscillators with independent wave, semitone tuning, fine detune and mix level. Supports analog drift and local unison.",
    trace: traceOsc3,
  },
  envvca: {
    name: "Env VCA",
    color: "#fc96b6",
    defaults: { Vel: 1 },
    inputs: { In: continuous, Gate: gateTypes, Vel: ["velocity", "cv"] },
    outputs: { Out: "audio", Env: "cv" },
    params: {
      Attack: [1, 1500, 8, "ms", 0, "log"],
      Decay: [10, 2500, 220, "ms", 0, "log"],
      Sustain: pct(0.55),
      Release: [5, 3000, 180, "ms", 0, "log"],
      Level: pct(0.8),
      VelAmt: pct(0.65),
    },
    description:
      "Amplitude ADSR envelope and VCA in one module with built-in velocity sensitivity and an Env CV output tap.",
    trace: traceEnvVca,
  },
  envfilter: {
    name: "Filter + Env",
    color: "#c3a1ff",
    defaults: { Pitch: 60 },
    inputs: { In: continuous, Gate: gateTypes, Pitch: ["pitch"], CV: continuous },
    outputs: { Out: "audio", Env: "cv" },
    params: {
      Cutoff: [35, 16000, 620, "Hz", 0, "log"],
      Res: pct(0.35),
      Mode: [0, 5, 0, "filterMode", 1],
      EnvAmt: [-1, 1, 0.55, "%"],
      Key: pct(0.35),
      Attack: [1, 1500, 6, "ms", 0, "log"],
      Decay: [10, 2500, 320, "ms", 0, "log"],
      Sustain: pct(0.25),
      Release: [5, 3000, 220, "ms", 0, "log"],
    },
    render: filterPlot,
    description:
      "Multimode filter with dedicated bipolar cutoff ADSR envelope, pitch keytracking, analog circuit emulation, and Env CV tap.",
    trace: traceEnvFilter,
  },
  fadelfo: {
    name: "Delayed LFO",
    color: "#c3a1ff",
    inputs: { Gate: gateTypes, Reset: gateTypes },
    outputs: { Out: "cv" },
    params: {
      Wave: [0, 3, 0, "wave", 1],
      Rate: [0.1, 20, 5.2, "Hz", 0, "log"],
      Delay: [0, 2000, 220, "ms"],
      Fade: [5, 3000, 480, "ms", 0, "log"],
      Depth: pct(0.5),
    },
    description:
      "Modulation LFO with gate-triggered delay and smooth fade-in for expressive vibrato, tremolo and swells.",
    trace: traceFadeLfo,
  },
};
