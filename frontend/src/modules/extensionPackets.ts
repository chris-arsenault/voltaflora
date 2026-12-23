import { SPECTRUM_BINS, SPECTRUM_PACKET_LEN, SPECTRUM_SIZE } from "../audio/spectrum";
import { REDUCE_COUNT_POS, REDUCE_SUM } from "../audio/wasmAbi";
import {
  OP_STATE_INDEX_READ_S1,
  OP_STATE_INDEX_READ_V4,
  OP_STATE_READ_S1,
} from "../engine/dsp/ops";
import { emitEventTransformShared, emitFramePushShared, emitSpectrum } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { portScalar } from "./dspHelpers";

const analysisInput = ["audio", "stereo", "cv", "pitch", "gate", "trigger", "velocity"];
const gate = ["trigger", "gate"];

export function asSharedExpr(ctx: ModuleTraceContext, expr: Expr): Expr {
  return expr.poly ? ctx.builder.emitExtractLane(expr, 0) : expr;
}

function analysisMonoInput(ctx: ModuleTraceContext, port: string): Expr {
  const scalar = portScalar(ctx.r[port]);
  if (!scalar.poly) return scalar;
  const sum = ctx.reduceVoices(scalar, REDUCE_SUM);
  const activeCount = ctx.reduceVoices(ctx.extVoice("note.__active"), REDUCE_COUNT_POS);
  let out!: Expr;
  ctx.builder.beginSampleSegment(false, () => {
    out = ctx.dsp`${sum} / sqrt(max(1, ${activeCount}))`;
  });
  return out;
}

export function readSharedSlotScalar(ctx: ModuleTraceContext, slot: number, offset: number): Expr {
  const b = ctx.builder;
  const dst = b.allocReg(false);
  b.beginSampleSegment(false, () => {
    b.emitOp(OP_STATE_READ_S1, slot, offset, dst);
  });
  return b.makeExpr(false, dst);
}

export function readSharedSlotAt(
  ctx: ModuleTraceContext,
  slot: number,
  idx: Expr,
  baseOff: number,
  maxLen: number
): Expr {
  const b = ctx.builder;
  const dst = b.allocReg(idx.poly);
  b.beginSampleSegment(idx.poly, () => {
    b.emitOp(
      idx.poly ? OP_STATE_INDEX_READ_V4 : OP_STATE_INDEX_READ_S1,
      slot,
      baseOff,
      maxLen,
      idx.reg,
      dst
    );
  });
  return b.makeExpr(idx.poly, dst);
}

function addPacket(
  name: string,
  description: string,
  inputs: Record<string, string[]>,
  outputs: Record<string, string>,
  params: Record<string, unknown>,
  trace: (ctx: ModuleTraceContext) => void
) {
  return {
    name,
    description,
    inputs,
    outputs,
    params,
    color: "#9ad9e4",
    trace,
  };
}

function traceEventEncoder(ctx: ModuleTraceContext): void {
  const { dsp, r, builder } = ctx;
  const pkt = ctx.stateBuffer("evPkt", 70, undefined, true);
  const aSt = ctx.sharedState("a", 0);
  const bSt = ctx.sharedState("b", 0);
  const zSt = ctx.sharedState("z", 0);
  const xSt = ctx.sharedState("x", 0);
  const ySt = ctx.sharedState("y", 0);
  const onS1 = asSharedExpr(ctx, portScalar(r.On));
  const pitchS1 = asSharedExpr(ctx, portScalar(r.Pitch));
  const velS1 = asSharedExpr(ctx, portScalar(r.Vel));

  let highOut!: Expr;
  builder.beginSampleSegment(false, () => {
    const high = dsp`${onS1} > 0 ? 1 : 0`;
    const prevZ = dsp`${zSt.read()} > 0.5 ? 1 : 0`;
    const changed = dsp`abs(${high} - ${prevZ}) > 0.5 ? 1 : 0`;
    const rise = dsp`${high} > 0.5 ? (${prevZ} < 0.5 ? 1 : 0) : 0`;
    const nextId = dsp`${rise} > 0.5 ? ${bSt.read()} + 1 : ${bSt.read()}`;
    const nextPitch = dsp`${rise} > 0.5 ? ${pitchS1} : ${xSt.read()}`;
    const nextVel = dsp`${rise} > 0.5 ? ${velS1} : ${ySt.read()}`;
    const curFrame = aSt.read();
    const nextFrame = dsp`${changed} > 0.5 ? ${curFrame} : ${pkt.readScalar(3)}`;

    bSt.write(nextId);
    xSt.write(nextPitch);
    ySt.write(nextVel);
    aSt.write(dsp`${curFrame} + 1`);
    zSt.write(high);
    pkt.writeScalar(0, high);
    pkt.writeScalar(1, nextId);
    pkt.writeScalar(2, changed);
    pkt.writeScalar(3, nextFrame);
    pkt.writeScalar(4, 0);
    pkt.writeScalar(5, nextPitch);
    pkt.writeScalar(37, nextVel);
    highOut = high;
  });
  ctx.setOutput("Event", highOut, { packetSlot: pkt.slot });
}

function traceEventUnpack(ctx: ModuleTraceContext): void {
  const { dsp, r, builder } = ctx;
  const inSlot = ctx.inputPacketSlot("In", 70);
  const pSt = ctx.sharedState("unpP", 0, null);
  const vSt = ctx.sharedState("unpV", 0, null);
  const onS1 = asSharedExpr(ctx, portScalar(r.In));

  let nextP!: Expr;
  let nextV!: Expr;
  builder.beginSampleSegment(false, () => {
    const inPitch = readSharedSlotScalar(ctx, inSlot, 5);
    const inVel = readSharedSlotScalar(ctx, inSlot, 37);
    nextP = dsp`${onS1} != 0 ? ${inPitch} : ${pSt.read()}`;
    nextV = dsp`${onS1} != 0 ? ${inVel} : ${vSt.read()}`;
    pSt.write(nextP);
    vSt.write(nextV);
  });
  ctx.setOutput("On", onS1);
  ctx.setOutput("Pitch", nextP);
  ctx.setOutput("Vel", nextV);
}

function latestFrameSample(ctx: ModuleTraceContext): Expr {
  const slot = ctx.inputPacketSlot("Frame", 258);
  const head = readSharedSlotScalar(ctx, slot, 0);
  const index = ctx.dsp`${head} > 0 ? ${head} - 1 : 255`;
  return readSharedSlotAt(ctx, slot, index, 1, 256);
}

function traceSpectrum(ctx: ModuleTraceContext, sample: Expr) {
  const ring = ctx.stateBuffer("spectrumRing", SPECTRUM_SIZE + 1, undefined, true);
  const packet = ctx.stateBuffer("spectrumPacket", SPECTRUM_PACKET_LEN, undefined, true);
  let value!: Expr;
  ctx.builder.beginSampleSegment(false, () => {
    value = emitSpectrum(ctx, ring, packet, sample);
  });
  return { slot: packet.slot, value };
}

export const packetExtensions: Record<string, Record<string, unknown>> = {
  buffer: addPacket(
    "Frame",
    "Capture 256 samples into a frame (auto-sums stereo and polyphonic voices). Optional—Spectrum and Bin Level also accept audio directly.",
    { In: analysisInput },
    { Frame: "buffer" },
    {},
    (ctx) => {
      const frameBuf = ctx.stateBuffer("frmPkt", 258, undefined, true);
      ctx.bindState("a", frameBuf, ["cell", 0]);
      const inS1 = analysisMonoInput(ctx, "In");
      let out!: Expr;
      ctx.builder.beginSampleSegment(false, () => {
        out = emitFramePushShared(ctx, frameBuf, inS1);
      });
      ctx.setOutput("Frame", out, { packetSlot: frameBuf.slot });
    }
  ),
  spectrum: {
    ...addPacket(
      "Spectrum",
      "Frequency-reassigned spectrum from audio, stereo, CV or a Frame. Polyphonic inputs are auto-summed.",
      { In: analysisInput, Frame: ["buffer"] },
      { Bins: "spectrum" },
      {},
      (ctx) => {
        const sample = ctx.connected.Frame ? latestFrameSample(ctx) : analysisMonoInput(ctx, "In");
        const packet = traceSpectrum(ctx, sample);
        ctx.setOutput("Bins", packet.value, { packetSlot: packet.slot });
      }
    ),
    requires: { Frame: { size: 256, hop: 256, channels: 1 } },
  },
  band: addPacket(
    "Bin Level",
    "Extract one reassigned frequency bin as CV. Bin 1 is one FFT interval above DC.",
    { In: analysisInput, Bins: ["spectrum"] },
    { Level: "cv" },
    { Bin: [1, SPECTRUM_BINS - 1, 38, "", 1, "log"] },
    (ctx) => {
      const slot = ctx.connected.Bins
        ? ctx.inputPacketSlot("Bins", SPECTRUM_PACKET_LEN)
        : traceSpectrum(ctx, analysisMonoInput(ctx, "In")).slot;
      ctx.setOutput("Level", readSharedSlotAt(ctx, slot, ctx.p.Bin, 0, SPECTRUM_BINS));
    }
  ),
  chordread: addPacket(
    "Chord Reader",
    "Read an indexed active pitch and chord size.",
    { Notes: ["notes"] },
    { Pitch: "pitch", Count: "integer" },
    { Index: [1, 32, 1, "", 1] },
    (ctx) => {
      const { dsp, p, r } = ctx;
      const inSlot = ctx.inputPacketSlot("Notes", 97);
      const count = portScalar(r.Notes);
      const pitchAt = readSharedSlotAt(ctx, inSlot, dsp`${p.Index} - 1`, 1, 32);
      ctx.setOutput("Count", count);
      ctx.setOutput("Pitch", dsp`${p.Index} <= ${count} ? ${pitchAt} : 48`);
    }
  ),
  event: addPacket(
    "Event Encoder",
    "Latch a note on each rising edge. A falling edge ends that note. Select this stream in Generate.",
    { On: gate, Pitch: ["pitch"], Vel: ["velocity"] },
    { Event: "event" },
    {},
    traceEventEncoder
  ),
  eventmap: addPacket(
    "Note Transform",
    "Transpose, scale velocity and filter incoming notes. Controls are sampled at onset.",
    { In: ["event"] },
    { Event: "event" },
    { Transpose: [-36, 36, 0, "st", 1], Gain: [0, 2, 1, "×"], Minimum: [0, 1, 0, "%"] },
    (ctx) => {
      const { p } = ctx;
      const inSlot = ctx.inputPacketSlot("In", 70);
      const outBuf = ctx.stateBuffer("evmPkt", 70, undefined, true);
      const trS1 = asSharedExpr(ctx, p.Transpose);
      const gnS1 = asSharedExpr(ctx, p.Gain);
      const mnS1 = asSharedExpr(ctx, p.Minimum);
      let outGate!: Expr;
      ctx.builder.beginSampleSegment(false, () => {
        outGate = emitEventTransformShared(ctx, {
          inSlot,
          outSlot: outBuf.slot,
          transpose: trS1,
          gain: gnS1,
          minVel: mnS1,
        });
      });
      ctx.setOutput("Event", outGate, { packetSlot: outBuf.slot });
    }
  ),
  unpack: addPacket(
    "Event Decoder",
    "Latch pitch and velocity from incoming events.",
    { In: ["event"] },
    { On: "trigger", Pitch: "pitch", Vel: "velocity" },
    {},
    traceEventUnpack
  ),
};
