import { emitModalBank, emitShiftLfsr } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";

const gate = ["gate", "trigger"];
const unit = (v: number) => [0, 1, v, "%"];
const ms = (v: number) => [0.5, 8000, v, "ms", 0, "log"];
const seed = [1, 65535, 137, "", 1];
const RATIOS = [1, 2.756, 5.404, 8.933];

function shapePlot(x: number, bend: number): number {
  if (bend === 0) return x;
  return bend > 0 ? x ** (1 + 3 * bend) : 1 - (1 - x) ** (1 - 3 * bend);
}

function traceSlopeBendCurve(ctx: ModuleTraceContext, prog1: Expr): Expr {
  const { dsp, p } = ctx;
  if (!p.Bend.poly) {
    const b = ctx.builder;
    let absBendS1!: Expr;
    b.beginSampleSegment(false, () => {
      absBendS1 = dsp`abs(${p.Bend})`;
    });
    return b.emitLazyGtS1(
      absBendS1,
      b.constExpr(1e-12, false),
      () =>
        b.emitLazyGtS1(
          p.Bend,
          b.constExpr(0, false),
          () => dsp`pow(max(0, ${prog1}), 1 + 3 * ${p.Bend})`,
          () => dsp`1 - pow(max(0, 1 - ${prog1}), 1 - 3 * ${p.Bend})`
        ),
      () => prog1
    );
  }
  const qPos = dsp`pow(max(0, ${prog1}), 1 + 3 * ${p.Bend})`;
  const qNeg = dsp`1 - pow(max(0, 1 - ${prog1}), 1 - 3 * ${p.Bend})`;
  return dsp`abs(${p.Bend}) < 1e-12 ? ${prog1} : (${p.Bend} > 0 ? ${qPos} : ${qNeg})`;
}

function traceSlope(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const step = 1000 / sr;
  const short = Math.max(1, Math.round(0.001 * sr));

  const levelSt = ctx.state("level", 0);
  const stageSt = ctx.state("stage", 0);
  const startSt = ctx.state("start", 0);
  const progSt = ctx.state("progress", 0);
  const beganSt = ctx.state("began", 0);
  const zSt = ctx.state("z", 0);
  const eorSt = ctx.state("eor", 0, null);
  const eocSt = ctx.state("eoc", 0, null);

  const riseHigh = dsp`${portScalar(r.Trig)} > 0 ? 1 : 0`;
  const riseEdge = dsp`${riseHigh} > 0.5 ? (${zSt.read()} < 0.5 ? 1 : 0) : 0`;
  zSt.write(riseHigh);

  const prevStage = stageSt.read();
  const prevLevel = levelSt.read();
  const cycleStart = dsp`${p.Cycle} > 0.5 ? (${prevStage} < 0.5 ? 1 : 0) : 0`;
  const fire = dsp`(${riseEdge} + ${cycleStart}) > 0.5 ? 1 : 0`;

  const stg0 = dsp`${fire} > 0.5 ? 1 : ${prevStage}`;
  const start0 = dsp`${fire} > 0.5 ? ${prevLevel} : ${startSt.read()}`;
  const prog0 = dsp`${fire} > 0.5 ? 0 : ${progSt.read()}`;
  beganSt.write(dsp`${fire} > 0.5 ? ${ctx.extShared("host.familyClock")} : ${beganSt.read()}`);
  startSt.write(start0);

  // Active stage (stg0 == 1 or 2)
  const isUp = dsp`abs(${stg0} - 1) < 0.5 ? 1 : 0`;
  const dur = dsp`${isUp} > 0.5 ? ${p.Rise} : ${p.Fall}`;
  const prog1 = dsp`min(1, ${prog0} + ${step} / ${dur})`;
  const q = traceSlopeBendCurve(ctx, prog1);
  const actLevel = dsp`${isUp} > 0.5 ? lerp(${start0}, 1, ${q}) : 1 - ${q}`;
  const hitDone = dsp`${prog1} >= 1 ? 1 : 0`;
  const actNextProg = dsp`${hitDone} > 0.5 ? 0 : ${prog1}`;
  const actNextStg = dsp`${hitDone} > 0.5 ? (${isUp} > 0.5 ? 2 : 0) : ${stg0}`;

  // Idle slew branch (stg0 == 0)
  const diff = dsp`clamp(${portScalar(r.In)}, -1, 1) - ${prevLevel}`;
  const absDiff = dsp`abs(${diff})`;
  const slewRate = dsp`${step} / (${diff} > 0 ? ${p.Rise} : ${p.Fall})`;
  const deltaMag = dsp`min(${absDiff}, ${slewRate} * max(0.03, 1 + ${p.Bend} * (1 - 2 * ${absDiff})))`;
  const slewLevel = dsp`${prevLevel} + (${diff} < 0 ? -${deltaMag} : (${diff} > 0 ? ${deltaMag} : 0))`;

  const active = dsp`${stg0} > 0.5 ? 1 : 0`;
  const nextLevel = dsp`${active} > 0.5 ? ${actLevel} : ${slewLevel}`;
  const nextProg = dsp`${active} > 0.5 ? ${actNextProg} : ${prog0}`;
  const nextStage = dsp`${active} > 0.5 ? ${actNextStg} : 0`;

  const eorCur = dsp`${active} > 0.5 ? (${hitDone} > 0.5 ? (${isUp} > 0.5 ? ${short} : ${eorSt.read()}) : ${eorSt.read()}) : ${eorSt.read()}`;
  const eocCur = dsp`${active} > 0.5 ? (${hitDone} > 0.5 ? (${isUp} < 0.5 ? ${short} : ${eocSt.read()}) : ${eocSt.read()}) : ${eocSt.read()}`;

  levelSt.write(nextLevel);
  progSt.write(nextProg);
  stageSt.write(nextStage);

  ctx.setOutput("Out", nextLevel);
  ctx.setOutput("Inv", dsp`-${nextLevel}`);
  ctx.setOutput("EOR", dsp`${eorCur} > 0.5 ? 1 : 0`);
  ctx.setOutput("EOC", dsp`${eocCur} > 0.5 ? 1 : 0`);

  eorSt.write(dsp`max(0, ${eorCur} - 1)`);
  eocSt.write(dsp`max(0, ${eocCur} - 1)`);
}

function traceTuring(ctx: ModuleTraceContext): void {
  const { dsp, p, r, connected } = ctx;
  const st = ctx.stateBuffer("tur", 8);
  ctx.bindState("bits", st, ["cell", 3]);
  const [rawCv, gateOut, stepOut, wordOut] = emitShiftLfsr(ctx, st, {
    mode: 0,
    extClk: Boolean(connected.Clock),
    clk: portScalar(r.Clock),
    rst: portScalar(r.Reset),
    rateOrToggle: p.Rate,
    len: p.Length,
    changeOrProb: p.Change,
    seed: p.Seed,
  });
  ctx.setOutput("CV", dsp`${rawCv} * ${p.Range}`);
  ctx.setOutput("Gate", gateOut);
  ctx.setOutput("Step", stepOut);
  ctx.setOutput("Word", wordOut);
}

function traceBernoulli(ctx: ModuleTraceContext): void {
  const { dsp, p, r } = ctx;
  const st = ctx.stateBuffer("bern", 8);
  ctx.bindState("choice", st, ["flag", 3]);
  ctx.bindState("chance", st, ["cell", 4, 0.5]);
  ctx.bindState("z", st, ["flag", 5]);
  ctx.bindState("probability", st, ["bernoulliOdds"]);

  const [outA, outB] = emitShiftLfsr(ctx, st, {
    mode: 1,
    extClk: true,
    clk: portScalar(r.In),
    rst: 0,
    rateOrToggle: p.Toggle,
    len: 8,
    changeOrProb: dsp`clamp(${p.Chance} + ${portScalar(r.CV)}, 0, 1)`,
    seed: p.Seed,
  });
  ctx.setOutput("A", outA);
  ctx.setOutput("B", outB);
}

function traceBurst(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const pulseSamples = Math.max(1, Math.round(sr * 0.002));
  const minInterval = pulseSamples * 2;
  const maxInterval = sr * 2;

  const highSt = ctx.state("brHigh", 0);
  const remSt = ctx.state("brRem", 0);
  const totSt = ctx.state("brTot", 1);
  const idxSt = ctx.state("brIdx", 0);
  const timerSt = ctx.state("brTmr", 0);
  const intervalSt = ctx.state("brInt", minInterval);
  const pulseSt = ctx.state("brPls", 0);
  const endSt = ctx.state("brEnd", 0);
  const rampSt = ctx.state("brRmp", 0);

  const high = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
  const edge = dsp`${high} > 0.5 ? (${highSt.read()} < 0.5 ? 1 : 0) : 0`;
  highSt.write(high);

  const rateCv = ctx.connected.Rate
    ? dsp`clamp(${portScalar(r.Rate)}, -2, 2)`
    : ctx.builder.constExpr(0);
  const baseInterval = dsp`clamp((${p.Time} * exp2(-${rateCv}) * ${sr}) / 1000, ${minInterval}, ${maxInterval})`;
  const count = dsp`max(1, round(${p.Count}))`;

  const rem0 = remSt.read();
  const timerDec = dsp`${timerSt.read()} - 1`;
  const due = dsp`${edge} < 0.5 ? (${rem0} > 0.5 ? (${timerDec} <= 0 ? 1 : 0) : 0) : 0`;
  const nextPulse = dsp`${due} > 0.5 ? (${rem0} > 1.5 ? 1 : 0) : 0`;
  const fireEnd = dsp`${due} > 0.5 ? (${rem0} <= 1.5 ? 1 : 0) : 0`;

  const accelFactor = dsp`exp2(-0.55 * ${p.Accel})`;
  const scaledInterval = dsp`clamp(${intervalSt.read()} * ${accelFactor}, ${minInterval}, ${maxInterval})`;

  const tot = dsp`${edge} > 0.5 ? ${count} : ${totSt.read()}`;
  const idx = dsp`${edge} > 0.5 ? 0 : (${nextPulse} > 0.5 ? ${idxSt.read()} + 1 : ${idxSt.read()})`;
  const rem = dsp`${edge} > 0.5 ? ${count} : (${nextPulse} > 0.5 ? ${rem0} - 1 : (${fireEnd} > 0.5 ? 0 : ${rem0}))`;
  const interval = dsp`${edge} > 0.5 ? ${baseInterval} : (${nextPulse} > 0.5 ? ${scaledInterval} : ${intervalSt.read()})`;
  const timer = dsp`${edge} > 0.5 ? ${baseInterval} : (${nextPulse} > 0.5 ? ${scaledInterval} : (${fireEnd} > 0.5 ? 0 : (${rem0} > 0.5 ? ${timerDec} : 0)))`;

  totSt.write(tot);
  idxSt.write(idx);
  remSt.write(rem);
  intervalSt.write(interval);
  timerSt.write(timer);

  const fired = dsp`${edge} > 0.5 ? 1 : ${nextPulse}`;
  const u = dsp`${tot} > 1.5 ? clamp(${idx} / (${tot} - 1), 0, 1) : 1`;
  const rampTarget = dsp`${p.Slope} >= 0 ? lerp(1, ${u}, ${p.Slope}) : lerp(1, 1 - ${u}, -${p.Slope})`;
  const rampVal = dsp`${fired} > 0.5 ? ${rampTarget} : ${rampSt.read()}`;
  rampSt.write(rampVal);

  const pulseCur = dsp`${fired} > 0.5 ? ${pulseSamples} : max(0, ${pulseSt.read()} - 1)`;
  const endCur = dsp`${fireEnd} > 0.5 ? ${pulseSamples} : max(0, ${endSt.read()} - 1)`;
  pulseSt.write(pulseCur);
  endSt.write(endCur);

  ctx.setOutput("Pulse", dsp`${pulseCur} > 0.5 ? 1 : 0`);
  ctx.setOutput("Ramp", rampVal);
  ctx.setOutput("End", dsp`${endCur} > 0.5 ? 1 : 0`);
}

function traceResonator(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const modalSt = ctx.stateBuffer("resModes", 24);
  ctx.bindState("re", modalSt, ["cells", 0, 4]);
  ctx.bindState("im", modalSt, ["cells", 4, 8]);

  const zSt = ctx.state("z", 0);
  const burstSt = ctx.state("burst", 0, null);
  const rngSt = ctx.state("resRng", 0, null);

  const note = dsp`clamp(${portScalar(r.Pitch)} + ${p.Tune}, 0, 127)`;
  ctx.tick16([note, p.Shape, p.Ring, p.Damp], () => {
    const f = dsp`440 * exp2((${note} - 69) / 12)`;
    for (let j = 0; j < 4; j++) {
      const mult =
        j === 0 ? ctx.builder.constExpr(1) : dsp`${1 + j} + ${p.Shape} * ${RATIOS[j] - 1 - j}`;
      const turns = dsp`min(0.465, (${f} * ${mult}) / ${sr})`;
      const radius = dsp`exp((${-Math.log(1000)} * (1 + ${p.Damp} * ${j * j})) / (${sr} * ${p.Ring}))`;
      modalSt.writeScalar(8 + j, dsp`${radius} * cosTurns(${turns})`);
      modalSt.writeScalar(12 + j, dsp`${radius} * sinTurns(${turns})`);
      modalSt.writeScalar(16 + j, 1);
      modalSt.writeScalar(20 + j, 1 / (1 + j * 0.6));
    }
  });

  const hit = dsp`${portScalar(r.Strike)} > 0 ? 1 : 0`;
  const atk = ctx.inputAttack("Strike");
  const retrig = dsp`${hit} > 0.5 ? ((${zSt.read()} < 0.5 ? 1 : 0) + (${atk} > 0.5 ? 1 : 0) > 0.5 ? 1 : 0) : 0`;
  zSt.write(hit);

  const burst = dsp`${retrig} > 0.5 ? 1 : ${burstSt.read()}`;
  const noise = rngSt.noise();
  const input = portScalar(r.In);
  const burstActive = dsp`${burst} > 1e-4 ? 1 : 0`;
  const excite = dsp`${input} * 0.026 + (${burstActive} > 0.5 ? ${noise} * ${burst} * 0.3 : 0)`;
  burstSt.write(dsp`${burstActive} > 0.5 ? ${burst} * ${1 - 500 / sr} : ${burst}`);

  const { sumIm: wet } = emitModalBank(ctx, modalSt, 4, excite, 0);
  ctx.setOutput("Out", dsp`lerp(${input}, tanh(${wet} * 0.68), ${p.Mix})`);
}

function blocks({ c, w, h, live, p }: Record<string, any>) {
  const bits = live?.bits ?? 0;
  const step = (w - 16) / p.Length;
  for (let j = 0; j < p.Length; j++) {
    const on = bits & (1 << (p.Length - 1 - j));
    c.globalAlpha = on ? 0.9 : 0.14;
    c.fillRect(8 + step * j, h * 0.16, Math.max(2, step - 3), h * 0.39);
  }
  c.globalAlpha = 1;
  if (live?.ports.Step.flash) {
    c.fillStyle = "white";
    c.fillRect(w - step - 8, h * 0.59, step - 3, 2);
  }
  c.font = "11px monospace";
  c.fillStyle = "#ffdc81";
  const flipText =
    p.Change === 0 ? "LOCKED" : p.Change === 1 ? "INVERT" : Math.round(p.Change * 100) + "% flip";
  c.fillText(`${p.Length} steps   ${flipText}`, 9, h * 0.85);
}

function toss({ c, w, h, p, live, dot }: Record<string, any>) {
  const width = w - 20;
  const prob = live?.probability ?? p.Chance;
  c.fillStyle = "#ffbf87";
  c.fillRect(10, h * 0.32, width * prob, h * 0.15);
  c.fillStyle = "#89d4f3";
  c.fillRect(10 + width * prob, h * 0.32, width * (1 - prob), h * 0.15);
  c.font = "bold 11px monospace";
  for (const [i, key] of ["A", "B"].entries()) {
    const x = i ? w - 76 : 10;
    const cell = live?.ports[key];
    c.fillStyle = cell?.flash || cell?.value ? "white" : i ? "#89d4f3" : "#ffbf87";
    const label = p.Toggle ? (i ? "Stay" : "Flip") : key;
    c.fillText(`${label} ${Math.round(100 * (i ? 1 - prob : prob))}%`, x, h * 0.77);
  }
  if (live?.choice != null) {
    const side = live.choice ? "A" : "B";
    c.fillStyle = "white";
    c.fillText("Last " + side, 10, h * 0.21);
    if (live.ports[side].flash || live.ports[side].value) {
      dot(w - 13, h * 0.16, 3, live.choice ? "#ffbf87" : "#89d4f3");
    }
  }
}

function contour({ line, p, c, w, h, live, dot }: Record<string, any>) {
  const apex = p.Rise / (p.Rise + p.Fall);
  const voices = live?.voices || [];
  const v = voices[0];
  const slew = v?.stage === "Slew";
  const y = (x: number) => (slew ? 0.5 - 0.38 * x : 0.86 - 0.73 * x);
  if (!slew) {
    line(
      (x: number) =>
        y(x <= apex ? shapePlot(x / apex, p.Bend) : 1 - shapePlot((x - apex) / (1 - apex), p.Bend)),
      "#8ce4b4",
      1.8,
      true
    );
  } else {
    c.fillStyle = "#92dcb955";
    c.fillRect(0, h / 2, w, 1);
  }
  if (!v) return;
  const x = clamp(
    slew ? 0.5 : v.stage === "Rise" ? apex * v.progress : apex + (1 - apex) * v.progress
  );
  c.fillStyle = "#8ce4b4";
  c.font = "11px monospace";
  c.fillText(v.stage + "  " + v.level.toFixed(2), 8, h - 5);
  c.fillRect(0, h * y(v.level), w, 1);
  dot(w * x, h * y(v.level), 3, "white");
}

function modes({ p, c, h, w, live }: Record<string, any>) {
  for (let j = 0; j < 4; j++) {
    const x = w * (0.08 + (0.82 * (j + p.Shape * (RATIOS[j] - 1 - j))) / 8);
    const height = (h * 0.68) / (1 + p.Damp * j * 0.4);
    if (live) {
      const amplitude = clamp((Math.log10(1e-5 + live.energy[j]) + 4) / 4);
      c.fillStyle = "#e3adff36";
      c.fillRect(x - 5, h * 0.88 - height, 10, height);
      c.fillStyle = "#e3adff";
      c.fillRect(x - 3, h * (0.88 - 0.68 * amplitude), 6, h * 0.68 * amplitude);
      continue;
    }
    c.fillRect(x, h * 0.88 - height, 2, height);
    c.globalAlpha = 0.2;
    c.fillRect(x - 3, h * 0.88 - height, 8, height);
    c.globalAlpha = 1;
  }
  c.font = "11px monospace";
  c.fillText(p.Ring.toFixed(2) + " s", w - 58, 15);
}

export const rackInstruments = {
  slope: {
    name: "Function",
    color: "#8ce4b4",
    inputs: { Trig: gate, In: ["cv", "velocity", "gate", "trigger", "audio"] },
    outputs: { Out: "cv", Inv: "cv", EOR: "trigger", EOC: "trigger" },
    params: { Rise: ms(35), Fall: ms(375), Bend: [-1, 1, 0, ""], Cycle: [0, 1, 0, "switch", 1] },
    description:
      "Trigger a rise and fall, enable Cycle for an LFO, or slew In while idle. EOR and EOC pulse at the peak and end.",
    trace: traceSlope,
    render: contour,
  },
  turing: {
    name: "Shift register",
    color: "#ffdc81",
    inputs: { Clock: gate, Reset: gate },
    outputs: { CV: "cv", Gate: "gate", Step: "trigger", Word: "integer" },
    params: {
      Length: [2, 16, 8, "", 1],
      Change: unit(0.16),
      Rate: [0.05, 40, 4, "Hz", 0, "log"],
      Range: unit(0.65),
      Seed: seed,
    },
    description:
      "Loop a seeded bit pattern. Change sets the chance of flipping each returned bit. Zero locks it. External Clock overrides Rate. Feed CV into a quantizer.",
    trace: traceTuring,
    render: blocks,
  },
  bernoulli: {
    name: "Bernoulli gate",
    color: "#ffbc86",
    inputs: { In: gate, CV: ["cv", "velocity"] },
    outputs: { A: "gate", B: "gate" },
    params: { Chance: unit(0.5), Toggle: [0, 1, 0, "switch", 1], Seed: seed },
    description:
      "Route each incoming gate to A or B. Chance plus CV sets the probability of A. Toggle mode uses that probability to switch sides.",
    trace: traceBernoulli,
    render: toss,
  },
  burst: {
    name: "Burst",
    color: "#ffbc86",
    inputs: { Trigger: gate, Rate: ["cv", "velocity"] },
    outputs: { Pulse: "trigger", Ramp: "cv", End: "trigger" },
    params: {
      Count: [1, 16, 4, "", 1],
      Time: [15, 600, 80, "ms", 0, "log"],
      Accel: [-1, 1, 0, "%"],
      Slope: [-1, 1, 0.5, "%"],
    },
    description:
      "Fire a roll of pulses from a single Trigger. Accel speeds up or slows down spacing, Ramp sweeps CV across the roll, and End triggers on the beat after the burst.",
    trace: traceBurst,
  },
  resonator: {
    name: "Modal Resonator",
    color: "#e3adff",
    pitched: true,
    defaults: { Pitch: 48 },
    inputs: { In: ["audio"], Pitch: ["pitch"], Strike: gate },
    outputs: { Out: "audio" },
    params: {
      Tune: [-24, 24, 0, "st"],
      Shape: unit(0.33),
      Ring: [0.045, 9, 1.45, "s", 0, "log"],
      Damp: unit(0.32),
      Mix: unit(0.72),
    },
    description:
      "Drive four tuned modes with audio or a Strike pulse. Shape stretches harmonics toward bell-like ratios. Ring sets decay to −60 dB.",
    trace: traceResonator,
    render: modes,
  },
};
