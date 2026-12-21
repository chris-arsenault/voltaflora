import { REDUCE_COUNT_POS, REDUCE_MAX, REDUCE_SUM } from "../audio/wasmAbi";
import { emitDelayWrite } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext, TracedModuleFn } from "../engine/dsp/types";
import { scales } from "../engine/values";
import {
  portScalar,
  traceAnalogDrift,
  traceBandlimitedOscWave,
  traceShapeAnalogOsc,
} from "./dspHelpers";
import { traceMonoDelay, traceMonoFilter } from "./tone";

const QUANT_SCALE_TABLE = (() => {
  const flat = new Float64Array(48);
  for (let s = 0; s < 4; s++) {
    const row = scales[s];
    for (let i = 0; i < row.length; i++) flat[s * 12 + i] = row[i];
  }
  return flat;
})();

const QUANT_SCALE_LENS = [7, 7, 5, 12];

function traceEnv(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, n } = ctx;
  const aSt = ctx.state("a", 0);
  const bSt = ctx.state("b", 0);
  const cSt = ctx.state("c", 0);
  const zSt = ctx.state("z", 0);
  const atkFromSt = ctx.state("attackFrom", 0);
  const relFromSt = ctx.state("releaseFrom", 0);
  const progSt = ctx.state("progress", 0);
  const attacksSt = ctx.state("attacks", 0);
  const beganSt = ctx.state("began", 0);
  const stageSt = ctx.state("stageCode", 0, null);
  ctx.bindState("stage", stageSt, ["envelopeStage"]);

  const v = portScalar(r.Gate);
  const high = dsp`${v} > 0 ? 1 : 0`;
  const prevZ = zSt.read();
  const prevHigh = dsp`${prevZ} > 0 ? 1 : 0`;
  const atkFlag = ctx.inputAttack("Gate");
  const retrig = dsp`${high} > 0.5 ? ((${prevHigh} < 0.5 ? 1 : 0) + (${atkFlag} > 0.5 ? 1 : 0) > 0.5 ? 1 : 0) : 0`;

  const a0 = aSt.read();
  const b0 = dsp`${retrig} > 0.5 ? 1 : ${bSt.read()}`;
  const c1 = dsp`${retrig} > 0.5 ? ${p.Gain} : ${cSt.read()}`;
  const atkFrom1 = dsp`${retrig} > 0.5 ? ${a0} : ${atkFromSt.read()}`;
  const prog0 = dsp`${retrig} > 0.5 ? 0 : ${progSt.read()}`;
  const attacks1 = dsp`${retrig} > 0.5 ? ${attacksSt.read()} + 1 : ${attacksSt.read()}`;
  const began1 = dsp`${retrig} > 0.5 ? ${ctx.extShared("host.familyClock")} : ${beganSt.read()}`;

  // Release branch (high < 0.5)
  const relEdge = dsp`${high} < 0.5 ? (${prevHigh} > 0.5 ? 1 : 0) : 0`;
  const relFrom1 = dsp`${relEdge} > 0.5 ? ${a0} : ${relFromSt.read()}`;
  const relProgBase = dsp`${relEdge} > 0.5 ? 0 : ${prog0}`;
  const relA = dsp`${a0} * (1 - min(1, 5000 / (${p.Release} * ${sr})))`;
  const relActive = dsp`${relA} > 0.0001 ? 1 : 0`;
  const relStage = dsp`${relActive} > 0.5 ? 4 : 0`;
  const relProg = dsp`${relActive} > 0.5 ? min(1, ${relProgBase} + 1000 / (${p.Release} * ${sr})) : ${relProgBase}`;

  // Attack branch (high > 0.5 && b0 > 0.5)
  const atkRaw = dsp`${a0} + 1000 / (${p.Attack} * ${sr})`;
  const atkDone = dsp`${atkRaw} >= 1 ? 1 : 0`;
  const atkA = dsp`${atkDone} > 0.5 ? 1 : ${atkRaw}`;
  const atkB = dsp`${atkDone} > 0.5 ? 0 : 1`;
  const atkStage = dsp`${atkDone} > 0.5 ? 2 : 1`;
  const atkProg = dsp`${atkDone} > 0.5 ? 0 : (${atkA} - ${atkFrom1}) / max(1e-9, 1 - ${atkFrom1})`;

  // Decay / Sustain branch (high > 0.5 && b0 < 0.5)
  const decA = dsp`${a0} + (${p.Sustain} - ${a0}) * min(1, 5000 / (${p.Decay} * ${sr}))`;
  const decProg = dsp`min(1, ${prog0} + 1000 / (${p.Decay} * ${sr}))`;
  const decStage = dsp`${decProg} < 1 ? 2 : 3`;

  const nextA = dsp`${high} < 0.5 ? ${relA} : (${b0} > 0.5 ? ${atkA} : ${decA})`;
  const nextB = dsp`${high} < 0.5 ? ${b0} : (${b0} > 0.5 ? ${atkB} : 0)`;
  const nextStage = dsp`${high} < 0.5 ? ${relStage} : (${b0} > 0.5 ? ${atkStage} : ${decStage})`;
  const nextProg = dsp`${high} < 0.5 ? ${relProg} : (${b0} > 0.5 ? ${atkProg} : ${decProg})`;

  aSt.write(nextA);
  bSt.write(nextB);
  cSt.write(c1);
  zSt.write(v);
  atkFromSt.write(atkFrom1);
  relFromSt.write(relFrom1);
  progSt.write(nextProg);
  attacksSt.write(attacks1);
  beganSt.write(began1);
  stageSt.write(nextStage);

  const contour =
    typeof n.contour === "number" && n.contour !== 0 && n.contour !== 1 ? n.contour : 1;
  const shaped = contour !== 1 ? dsp`pow(max(0, ${nextA}), ${contour})` : nextA;
  ctx.setOutput("Env", dsp`${shaped} * ${c1}`);
}

function traceOsc(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, builder: b } = ctx;
  const drift = traceAnalogDrift(ctx, "oscAna", false);
  const { analog } = drift;
  const aSt = ctx.state("a", 0);
  const anaInitSt = ctx.state("analogInit", 0, null);

  const semi = dsp`${portScalar(r.Pitch)} + ${p.Tune} + ${p.Fine} / 100 + 12 * ${portScalar(r.FM)} + ${drift.pitchSemi}`;
  const step = dsp`min(0.46, (440 * exp2((${semi} - 69) / 12)) / ${sr})`;

  const basePh = b.emitLazyGtS1(
    analog.on,
    b.constExpr(0.5, false),
    () => {
      const prevInit = anaInitSt.read();
      anaInitSt.write(1);
      const curPh = aSt.read();
      return dsp`${prevInit} < 0.5 ? (${curPh} + ${drift.freePhase}) % 1 : ${curPh}`;
    },
    () => aSt.read()
  );
  const nextPh = dsp`(${basePh} + ${step}) % 1`;
  aSt.write(nextPh);

  const raw = traceBandlimitedOscWave(dsp, p.Wave, nextPh, step);
  ctx.setOutput("Out", traceShapeAnalogOsc(dsp, raw, analog.warmth, analog.on));
}

export const kernelTraces: Readonly<Record<string, TracedModuleFn>> = {
  eu(ctx) {
    const { dsp, p } = ctx;
    const phase = ctx.extShared("host.phase");
    const scaled = dsp`${phase} * ${p.Steps}`;
    const h = dsp`floor(${scaled})`;
    const hits = dsp`min(${p.Hits}, ${p.Steps})`;
    const active = dsp`((${h} + ${p.Shift}) * ${hits}) % ${p.Steps} < ${hits} ? 1 : 0`;
    const frac = dsp`${scaled} - ${h}`;
    ctx.setOutput("Pulse", dsp`${active} > 0.5 ? (${frac} < 0.025 ? 1 : 0) : 0`);
    ctx.setOutput("Gate", dsp`${active} > 0.5 ? (${frac} < 0.56 ? 1 : 0) : 0`);
  },
  chaos(ctx) {
    const { dsp, p, sr } = ctx;
    const xSt = ctx.state("x", 1);
    const ySt = ctx.state("y", 1);
    const wSt = ctx.state("w", 15);
    const h = dsp`${p.Rate} / ${sr}`;
    const a = xSt.read();
    const b = ySt.read();
    const w = wSt.read();
    const nx = dsp`${a} + 10 * (${b} - ${a}) * ${h}`;
    const ny = dsp`${b} + (${a} * (${p.Orbit} - ${w}) - ${b}) * ${h}`;
    const nw = dsp`${w} + (${a} * ${b} - (8 * ${w}) / 3) * ${h}`;
    xSt.write(nx);
    ySt.write(ny);
    wSt.write(nw);
    ctx.setOutput("X", dsp`clamp(${nx} / 20, -1, 1)`);
    ctx.setOutput("Y", dsp`clamp(${ny} / 25, -1, 1)`);
  },
  hold(ctx) {
    const { dsp, p, r, sr } = ctx;
    const aSt = ctx.state("a", 0);
    const bSt = ctx.state("b", 0);
    const zSt = ctx.state("z", 0);
    const trig = portScalar(r.Trig);
    const sig = portScalar(r.Signal);
    const edge = dsp`${trig} != 0 ? (${zSt.read()} == 0 ? 1 : 0) : 0`;
    const nextB = dsp`${edge} > 0.5 ? ${sig} : ${bSt.read()}`;
    bSt.write(nextB);
    zSt.write(trig);
    const prevA = aSt.read();
    const nextA = dsp`${prevA} + (${nextB} - ${prevA}) / max(1, ${p.Glide} * ${sr} * 0.001)`;
    aSt.write(nextA);
    ctx.setOutput("Out", dsp`${nextA} * ${p.Scale}`);
  },
  quant(ctx) {
    const { dsp, p, r } = ctx;
    const scaleTbl = ctx.stateBuffer("__qScales", 48, QUANT_SCALE_TABLE, true);
    const lenTbl = ctx.stateBuffer("__qLens", 4, QUANT_SCALE_LENS, true);
    const len = lenTbl.readAt(p.Scale, 0, 4);
    const a = dsp`round(${portScalar(r.CV)} * ${len} * 1.5)`;
    const oct = dsp`floor(${a} / ${len})`;
    const deg = dsp`${a} % ${len}`;
    const semi = scaleTbl.readAt(dsp`${p.Scale} * 12 + ${deg}`, 0, 48);
    ctx.setOutput("Pitch", dsp`${p.Root} + 12 * (${p.Octave} + 1 + ${oct}) + ${semi}`);
  },
  clip(ctx) {
    const { dsp, p } = ctx;
    const note = ctx.poly ? ctx.extVoice("note.Pitch") : ctx.extShared("host.note");
    const gate = ctx.poly ? ctx.extVoice("note.Gate") : ctx.extShared("host.gate");
    const vel = ctx.poly ? ctx.extVoice("note.Velocity") : ctx.extShared("host.vel");
    const atk = ctx.poly ? ctx.extVoice("note.__attack") : 0;
    ctx.setOutput("Pitch", dsp`${note} + ${p.Transpose}`);
    ctx.setOutput("Gate", gate, { attack: atk });
    ctx.setOutput("Velocity", vel);
    ctx.setOutput("Kick", dsp`${ctx.extShared("host.dr0")} < 0.002 ? 1 : 0`);
    ctx.setOutput("Snare", dsp`${ctx.extShared("host.dr1")} < 0.002 ? 1 : 0`);
    ctx.setOutput("Hat", dsp`${ctx.extShared("host.dr2")} < 0.002 ? 1 : 0`);
  },
  osc: traceOsc,
  env: traceEnv,
  fold(ctx) {
    const { dsp, p, r } = ctx;
    const x = portScalar(r.In);
    const folded = dsp`1 - abs(((${x} * ${p.Drive} + 1) % 4) - 2)`;
    ctx.setOutput("Out", dsp`lerp(${x}, ${folded}, ${p.Mix})`);
  },
  filter: traceMonoFilter,
  delay: traceMonoDelay,
  mix(ctx) {
    const { dsp, p, r } = ctx;
    const slots = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
    const peakFor = (val: Expr) => {
      const mag = dsp`abs(${val})`;
      return ctx.poly ? ctx.reduceVoices(mag, REDUCE_MAX) : mag;
    };
    let sum: Expr = ctx.builder.constExpr(0);
    for (const k of slots) {
      if (!ctx.connected[k]) continue;
      const ch = dsp`${portScalar(r[k])} * ${p[k]}`;
      ctx.registerMeter(`${ctx.n.id}:${k}`, peakFor(ch));
      sum = dsp`${sum} + ${ch}`;
    }
    const out = dsp`clamp(${sum}, -8, 8)`;
    ctx.registerMeter(`${ctx.n.id}:Out`, peakFor(out));
    ctx.setOutput("Out", out);
  },
  vca(ctx) {
    const { dsp, p, r } = ctx;
    ctx.setOutput("Out", dsp`clamp(${portScalar(r.In)} * ${portScalar(r.CV)} * ${p.Level}, -8, 8)`);
  },
  scope(ctx) {
    const { dsp, p, r } = ctx;
    const x = portScalar(r.In);
    const domain = ctx.upstreamDomains.In;
    const isAudioLike = domain === "audio" || domain === "stereo";
    let rawShared: Expr = x;
    if (x.poly) {
      const act = ctx.extVoice("note.__active");
      const src = ctx.poly && isAudioLike ? dsp`${x} * ${act}` : x;
      const sum = ctx.reduceVoices(src, REDUCE_SUM);
      const activeCount = ctx.reduceVoices(act, REDUCE_COUNT_POS);
      ctx.builder.beginSampleSegment(false, () => {
        rawShared = dsp`${sum} / sqrt(max(1, ${activeCount}))`;
      });
    }
    const zoomShared = p.Zoom.poly ? ctx.builder.emitExtractLane(p.Zoom, 0) : p.Zoom;
    const ring = { buf: ctx.stateBuffer("trace", 513, undefined, true), cap: 512 };
    ctx.builder.beginSampleSegment(false, () => {
      emitDelayWrite(ctx, ring, dsp`${rawShared} * ${zoomShared}`);
    });
    ctx.bindState("a", ring.buf, ["scopeHead"]);
    ctx.bindState("trace", ring.buf, ["snapshot", 1, 513]);
    ctx.setOutput("Thru", ctx.poly ? x : rawShared);
  },
  map(ctx) {
    const { dsp, p, r } = ctx;
    ctx.setOutput("Out", dsp`clamp(${portScalar(r.In)} * ${p.Scale} + ${p.Bias}, -128, 128)`);
  },
  noise(ctx) {
    const { dsp, p } = ctx;
    const rng = ctx.state("__noise_rng", 0, null);
    ctx.setOutput("Out", dsp`${rng.noise()} * ${p.Level}`);
  },
  cmp(ctx) {
    const { dsp, p, r } = ctx;
    ctx.setOutput("Gate", dsp`${portScalar(r.In)} > ${p.Threshold} ? 1 : 0`);
  },
  out(ctx) {
    const { dsp, p, r, hasSpeaker } = ctx;
    const v = dsp`${portScalar(r.In)} * ${portScalar(r.Gain)} * ${p.Level}`;
    const panL = dsp`sqrt(max(0, 1 - ${p.Pan}))`;
    const panR = dsp`sqrt(max(0, 1 + ${p.Pan}))`;
    const l = dsp`${v} * ${panL}`;
    const rCh = dsp`${v} * ${panR}`;
    ctx.setStereoOutput("Pair", l, rCh, v);
    if (!hasSpeaker) ctx.addSink(l, rCh);
  },
};
