import { OP_STATE_READ_S1 } from "../engine/dsp/ops";
import {
  emitSeqAxisShared,
  emitSeqTimerShared,
  emitVoiceAllocatePoly,
} from "../engine/dsp/solversRouting";
import type { Expr, ModuleTraceContext, StateBuffer } from "../engine/dsp/types";
import { traceTranceGate } from "../modules/digitalFx";
import { portScalar, portStereo } from "../modules/dspHelpers";

export { traceSteps } from "./seqStepTraces";

export interface SeqConfig {
  rate?: string;
  yRate?: string;
  swing?: boolean;
  loop?: boolean;
  ratio?: number[];
  offset?: number[];
  length?: number;
  size?: number;
  count?: number;
  direction?: string;
  yDirection?: string;
  mode?: string;
  kind?: string;
  reverse?: boolean;
  bipolar?: boolean;
  relative?: boolean;
  order?: string;
  latch?: boolean;
  retrigger?: boolean;
  steal?: string;
  gate?: number[];
  mask?: number[];
  velocity?: number[];
  chance?: number[];
  ratchet?: number[];
  pitch?: number[];
  cv?: number[];
  curve?: number[];
  a?: number[];
  b?: number[];
  accent?: number[];
  slide?: number[];
}

export function asShared(ctx: ModuleTraceContext, expr: Expr): Expr {
  return expr.poly ? ctx.builder.emitExtractLane(expr, 0) : expr;
}

export function readTransport(ctx: ModuleTraceContext, offset: number): Expr {
  const b = ctx.builder;
  const dst = b.allocReg(false);
  b.emitOp(OP_STATE_READ_S1, ctx.transportSlot(), offset, dst);
  return b.makeExpr(false, dst);
}

export function syncSeqTable(
  ctx: ModuleTraceContext,
  tag: string,
  values: readonly number[]
): StateBuffer {
  const snap = Float64Array.from(values);
  const buf = ctx.stateBuffer(tag, snap.length, snap, true);
  let synced = false;
  ctx.onBeforeBlock(({ kernel }) => {
    if (synced) return;
    synced = true;
    const view = kernel.stateSlotView(buf.slot);
    view.set(snap.subarray(0, view.length));
  });
  return buf;
}

export interface TimerResult {
  tick: Expr;
  restart: Expr;
  index: Expr;
  phase: Expr;
  samples: Expr;
}

export function traceTimer(
  ctx: ModuleTraceContext,
  times: Readonly<Record<string, number>>,
  tag: string,
  key = "Clock",
  resetKey = "Reset",
  rateProp: "rate" | "yRate" = "rate",
  launchExpr?: Expr
): TimerResult {
  const q = ctx.n.seq as SeqConfig;
  const zero = ctx.builder.constExpr(0, false);
  const rateKey = q[rateProp] ?? "1/16";
  const fixedSpan = times[rateKey] || 0;
  const isBeat = rateKey === "Beat";
  const stBuf = ctx.stateBuffer(tag, 10, undefined, true);
  const extConnected = Boolean(ctx.connected[key]);
  const clkIn = extConnected ? asShared(ctx, portScalar(ctx.r[key])) : zero;
  const clkPeriod = extConnected ? asShared(ctx, ctx.inputPeriod(key)) : zero;
  const rstIn = ctx.r[resetKey] ? asShared(ctx, portScalar(ctx.r[resetKey])) : zero;
  return emitSeqTimerShared(ctx, {
    stateSlot: stBuf.slot,
    fixedSpan,
    isBeat,
    useSwing: Boolean(q.swing),
    useLoop: Boolean(q.loop),
    extConnected,
    clkIn,
    clkPeriod,
    rstIn,
    launchIn: launchExpr ?? zero,
  });
}

export function traceProjectClock(
  ctx: ModuleTraceContext,
  times: Readonly<Record<string, number>>
): void {
  const { dsp, n, builder } = ctx;
  const q = n.seq as SeqConfig;
  const epochSt = ctx.sharedState("bcEp", -1e9, null);
  const turnSt = ctx.sharedState("bcTn", -1e9, null);
  const beatSt = ctx.sharedState("bcBt", -1e9, null);

  let a!: TimerResult;
  let pulse!: Expr;
  let barPulse!: Expr;
  let beatPulse!: Expr;
  let barPeriod!: Expr;
  let beatPeriod!: Expr;
  let ramp!: Expr;
  let isRun!: Expr;
  let rstPulse!: Expr;

  builder.beginSampleSegment(false, () => {
    a = traceTimer(ctx, times, "bcTmr");
    const running = readTransport(ctx, 0);
    const time = readTransport(ctx, q.swing ? 1 : 2);
    const bar = readTransport(ctx, 3);
    const beatSpan = readTransport(ctx, 4);
    const unit = readTransport(ctx, 5);
    const epoch = readTransport(ctx, 6);
    const turn = readTransport(ctx, 8);
    ramp = readTransport(ctx, 9);

    const beatIdx = dsp`floor(${time} / max(1e-6, ${beatSpan}) + 1e-9)`;
    isRun = dsp`${running} > 0.5 ? 1 : 0`;
    rstPulse = dsp`${isRun} > 0.5 ? (abs(${epochSt.read()} - ${epoch}) > 0.5 ? 1 : 0) : 0`;
    barPulse = dsp`${isRun} > 0.5 ? (${rstPulse} > 0.5 ? 1 : (abs(${turnSt.read()} - ${turn}) > 0.5 ? 1 : 0)) : 0`;
    beatPulse = dsp`${isRun} > 0.5 ? (${rstPulse} > 0.5 ? 1 : (abs(${beatSt.read()} - ${beatIdx}) > 0.5 ? 1 : 0)) : 0`;
    pulse = dsp`${isRun} > 0.5 ? (${a.tick} > 0.5 ? 1 : 0) : 0`;
    barPeriod = dsp`${bar} * ${unit}`;
    beatPeriod = dsp`${beatSpan} * ${unit}`;

    epochSt.write(epoch);
    turnSt.write(turn);
    beatSt.write(beatIdx);
  });

  ctx.setOutput("Pulse", pulse, { period: a.samples });
  ctx.setOutput("Bar", barPulse, { period: barPeriod });
  ctx.setOutput("Beat", beatPulse, { period: beatPeriod });
  ctx.setOutput("Position", a.index);
  ctx.setOutput("Phase", a.phase);
  ctx.setOutput("Ramp", ramp);
  ctx.setOutput("Running", isRun);
  ctx.setOutput("Reset", rstPulse);
}

export function traceDivider(
  ctx: ModuleTraceContext,
  times: Readonly<Record<string, number>>
): void {
  const { dsp, n, sr, builder } = ctx;
  const q = n.seq as { ratio: number[]; offset: number[] };
  const countsBuf = ctx.stateBuffer("divCnt", 8, undefined, true);
  const lightsBuf = ctx.stateBuffer("divLgt", 8, undefined, true);
  ctx.bindState("lights", lightsBuf, { get: (s) => s });

  const outs: Array<{ val: Expr; period: Expr }> = [];
  builder.beginSampleSegment(false, () => {
    const a = traceTimer(ctx, times, "divTmr");
    const running = readTransport(ctx, 0);
    for (let i = 0; i < 8; i++) {
      const f = q.ratio[i];
      const mult = f > 0 ? f : -1 / f;
      const off = q.offset[i];
      const x = dsp`floor((${a.index} + ${a.phase}) * ${mult} - ${off} + 1e-9)`;
      const prevCnt = countsBuf.readScalar(i);
      const changed = dsp`${a.restart} > 0.5 ? 1 : (abs(${prevCnt} - ${x}) > 0.5 ? 1 : 0)`;
      const valid = dsp`${running} > 0.5 ? (${a.index} >= 0 ? (${x} >= 0 ? ${changed} : 0) : 0) : 0`;
      countsBuf.writeScalar(i, x);
      const prevLgt = lightsBuf.readScalar(i);
      lightsBuf.writeScalar(i, dsp`${valid} > 0.5 ? ${sr * 0.065} : max(0, ${prevLgt} - 1)`);
      outs.push({ val: valid, period: dsp`${a.samples} / ${mult}` });
    }
  });

  for (let i = 0; i < 8; i++) {
    ctx.setOutput("P" + (i + 1), outs[i].val, { period: outs[i].period });
  }
}

export function traceTranceGateSeq(
  ctx: ModuleTraceContext,
  times: Readonly<Record<string, number>>,
  directions: readonly string[]
): void {
  const { dsp, n, builder } = ctx;
  const q = n.seq as { length: number; direction: string; gate: number[]; velocity: number[] };
  const gateTbl = syncSeqTable(ctx, "tgGate", q.gate);
  const velTbl = syncSeqTable(ctx, "tgVel", q.velocity);
  const axBuf = ctx.stateBuffer("tgAx", 6, undefined, true);
  const dir = Math.max(0, directions.indexOf(q.direction));

  let idx!: Expr;
  let stepPhase!: Expr;
  let stepActive!: Expr;
  let vel!: Expr;

  builder.beginSampleSegment(false, () => {
    const zero = builder.constExpr(0, false);
    const a = traceTimer(ctx, times, "tgTmr");
    const running = readTransport(ctx, 0);
    const ax = emitSeqAxisShared(ctx, {
      stateSlot: axBuf.slot,
      gateSlot: gateTbl.slot,
      rowOffset: 0,
      len: q.length,
      dir,
      addrMode: 0,
      clocked: Boolean(ctx.connected.Clock),
      addr: zero,
      advance: dsp`${running} > 0.5 ? ${a.tick} : 0`,
      reset: dsp`${running} > 0.5 ? ${a.restart} : 0`,
    });
    idx = dsp`${ax.index} % ${q.length}`;
    const g = gateTbl.readAt(idx);
    vel = velTbl.readAt(idx);
    const tied = dsp`abs(${g} - 2) < 0.1 ? 1 : 0`;
    stepPhase = dsp`${tied} > 0.5 ? 0 : ${a.phase}`;
    const onStep = dsp`(abs(${g} - 1) < 0.1 ? 1 : ${tied}) > 0.5 ? 1 : 0`;
    stepActive = dsp`${running} > 0.5 ? ${onStep} : 0`;
  });

  traceTranceGate(ctx, { index: idx, phase: stepPhase, active: stepActive, level: vel });
}

export function traceSeqSwitchOut(ctx: ModuleTraceContext, cellIdx: Expr): void {
  const { dsp, n, p, r, sr } = ctx;
  const q = n.seq as { kind: string; count: number; reverse: boolean };
  const stereo = q.kind === "stereo";
  const smooth = !["integer", "trigger", "gate"].includes(q.kind);
  const weightsBuf = ctx.stateBuffer("swWgt", 8, undefined, true);
  const fade = smooth
    ? dsp`1 / max(1, ${asShared(ctx, p.Fade)} * ${sr * 0.001})`
    : ctx.builder.constExpr(1, false);

  let sumV: Expr = ctx.builder.constExpr(0, false);
  let sumL: Expr = sumV;
  let sumR: Expr = sumV;

  for (let j = 0; j < q.count; j++) {
    const delta = dsp`abs(${cellIdx} - ${j}) < 0.5 ? ${fade} : -${fade}`;
    const w = dsp`clamp(${weightsBuf.readScalar(j)} + ${delta}, 0, 1)`;
    weightsBuf.writeScalar(j, w);
    if (q.reverse) {
      if (stereo) {
        const pair = portStereo(ctx, r.In);
        ctx.setStereoOutput(
          "Out" + (j + 1),
          dsp`${asShared(ctx, pair.l)} * ${w}`,
          dsp`${asShared(ctx, pair.r)} * ${w}`
        );
      } else {
        ctx.setOutput("Out" + (j + 1), dsp`${asShared(ctx, portScalar(r.In))} * ${w}`);
      }
    } else if (stereo) {
      const pair = portStereo(ctx, r["In" + (j + 1)]);
      sumL = dsp`${sumL} + ${asShared(ctx, pair.l)} * ${w}`;
      sumR = dsp`${sumR} + ${asShared(ctx, pair.r)} * ${w}`;
    } else {
      sumV = dsp`${sumV} + ${asShared(ctx, portScalar(r["In" + (j + 1)]))} * ${w}`;
    }
  }
  if (!q.reverse) {
    if (stereo) ctx.setStereoOutput("Out", sumL, sumR);
    else ctx.setOutput("Out", sumV);
  }
}

export function traceCvSeqOut(
  ctx: ModuleTraceContext,
  cellIdx: Expr,
  hit: Expr,
  phase: Expr,
  hasAddr: boolean
): void {
  const { dsp, n, p, sr } = ctx;
  const q = n.seq as { cv: number[]; curve: number[]; bipolar: boolean };
  const cvTbl = syncSeqTable(ctx, "cvVal", q.cv);
  const crvTbl = syncSeqTable(ctx, "cvCrv", q.curve);
  const initSt = ctx.sharedState("cvInit", 0, null);
  const fromSt = ctx.sharedState("cvFrom", 0, null);
  const curSt = ctx.sharedState("cvCur", 0, null);
  const zSt = ctx.sharedState("z", 0);

  const targetCv = cvTbl.readAt(cellIdx);
  const curveMode = crvTbl.readAt(cellIdx);
  const isFirst = dsp`${initSt.read()} < 0.5 ? 1 : 0`;
  initSt.write(1);
  const latch = dsp`(${hit} + ${isFirst}) > 0.5 ? 1 : 0`;
  const prevCv = dsp`${isFirst} > 0.5 ? ${targetCv} : ${curSt.read()}`;
  const fromVal = dsp`${latch} > 0.5 ? ${prevCv} : ${fromSt.read()}`;
  const curVal = dsp`${latch} > 0.5 ? ${targetCv} : ${curSt.read()}`;
  fromSt.write(fromVal);
  curSt.write(curVal);

  const t = hasAddr ? ctx.builder.constExpr(1, false) : phase;
  const u = dsp`abs(${curveMode} - 1) < 0.1 ? ${t} : (abs(${curveMode} - 2) < 0.1 ? ${t} * ${t} * (3 - 2 * ${t}) : 1)`;
  const v = dsp`${fromVal} + (${targetCv} - ${fromVal}) * ${u}`;
  const gain = asShared(ctx, p.Gain);
  const smooth = asShared(ctx, p.Smooth);
  const scaled = q.bipolar ? dsp`${v} * ${gain}` : dsp`(${v} + 1) * 0.5 * ${gain}`;
  const nextZ = dsp`${zSt.read()} + (${scaled} - ${zSt.read()}) / max(1, ${sr * 0.001} * ${smooth})`;
  zSt.write(nextZ);
  ctx.setOutput("Out", nextZ);
}

export function traceAllocator(ctx: ModuleTraceContext, steals: readonly string[]): void {
  const { dsp, n, builder } = ctx;
  const unison = Math.max(1, ctx.unison);
  const capacity = Math.max(1, Math.floor(ctx.activeLanes / unison));
  const stealMode = Math.max(0, steals.indexOf((n.seq as { steal: string }).steal));
  const inSlot = ctx.inputPacketSlot("In", 70);
  const poolBuf = ctx.stateBuffer("allocPool", 164, undefined, true);

  ctx.bindState("pool", poolBuf, {
    get: (s) =>
      Array.from({ length: capacity }, (_, j) => {
        const b = 4 + j * 5;
        return {
          pitch: s[b] ?? 60,
          vel: s[b + 1] ?? 0,
          start: s[b + 2] ?? -1,
          gate: s[b + 3] ?? 0,
          trigger: s[b + 4] ?? 0,
        };
      }),
  });

  if (ctx.poly) {
    const res = emitVoiceAllocatePoly(ctx, {
      poolSlot: poolBuf.slot,
      eventSlot: inSlot,
      capacity,
      unison,
      stealMode,
    });
    ctx.setOutput("Pitch", res.pitch);
    ctx.setOutput("Velocity", res.vel);
    ctx.setOutput("Gate", res.gate, { attack: res.trig });
    ctx.setOutput("Trigger", res.trig);
    return;
  }

  builder.beginSampleSegment(true, () => {
    emitVoiceAllocatePoly(ctx, {
      poolSlot: poolBuf.slot,
      eventSlot: inSlot,
      capacity,
      unison,
      stealMode,
    });
  });

  let pitch!: Expr;
  let vel!: Expr;
  let gate!: Expr;
  let trig!: Expr;
  builder.beginSampleSegment(false, () => {
    const slotIdx = dsp`clamp(floor(${ctx.extShared("host.slot")}), 0, ${capacity - 1})`;
    const base = dsp`4 + ${slotIdx} * 5`;
    pitch = poolBuf.readAt(base, 0, 164);
    vel = poolBuf.readAt(dsp`${base} + 1`, 0, 164);
    gate = poolBuf.readAt(dsp`${base} + 3`, 0, 164);
    trig = poolBuf.readAt(dsp`${base} + 4`, 0, 164);
  });
  ctx.setOutput("Pitch", pitch);
  ctx.setOutput("Velocity", vel);
  ctx.setOutput("Gate", gate, { attack: trig });
  ctx.setOutput("Trigger", trig);
}
