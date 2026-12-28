import type { DspKernelHandle } from "../../audio/wasmInstance";
import { createLaneReader } from "../../sequencing/automation";
import { count } from "../../sequencing/rhythm";
import type { VoiceHost } from "../voiceHost";
import type { Lane, Patch, Signal } from "../model";
import type { TracedGraphRuntime } from "./runtime";
import { resolveSampleLockPlus1 } from "../../audio/slabRegistry";
import { num } from "./packets";
import type { CompiledProgramTape, SignalRegMeta } from "./types";

export const MAX_STREAM_FRAMES = 128;
const EVENT_PACKET_OFFSETS = [0, 1, 2, 3, 4, 5, 37] as const;

export interface FrameHostInputs {
  readonly transport10?: Float64Array;
  readonly phaseBuf: Float64Array;
  readonly clipPhaseBuf: Float64Array;
  readonly editFlag: number;
  readonly baseFamilyClock: number;
  readonly kitLBuf?: Float64Array | null;
  readonly kitRBuf?: Float64Array | null;
  readonly drBuf?: Float64Array | null;
  readonly busInBuf?: Float64Array | null;
  readonly fxLBuf?: Float64Array | null;
  readonly fxRBuf?: Float64Array | null;
  readonly instPairsBuf?: Array<Float64Array | null>;
  readonly instStereoFlags?: readonly boolean[];
  readonly instSilentFlags?: readonly boolean[];
  readonly fxGainBufs?: ReadonlyArray<Float64Array | null>;
  readonly globalSnapshots?: ReadonlyMap<string, Float64Array>;
}

export interface ExtEvalContext {
  readonly frames: number;
  readonly mode: number;
  readonly autoSpan: number;
  readonly hostIn: FrameHostInputs;
  readonly stacks: VoiceHost[];
  readonly globalBank?: Record<string, Signal>;
  readonly voiceSnap: Float64Array;
  readonly voiceStride: number;
}

type ExtColumnWriter = (
  dst: Float64Array,
  col: number,
  stride: number,
  frames: number,
  ctx: ExtEvalContext
) => void;

export const VOICE_SNAP_FIELDS = 15;
export const VOICE_KEY_INDEX: Readonly<Record<string, number>> = {
  "note.Pitch": 0,
  "note.Velocity": 1,
  "note.Gate": 2,
  "note.Trigger": 3,
  "note.Slur": 4,
  "note.Staccato": 5,
  "note.Accent": 6,
  "note.Pressure": 7,
  "note.Timbre": 8,
  "note.Bend": 9,
  "note.__attack": 10,
  "note.__started": 11,
  "note.__sampleLockPlus1": 12,
  "note.__active": 13,
  "note.Volume": 14,
};

export function captureVoiceFrame(
  dst: Float64Array,
  frameBase: number,
  lane: number,
  host: VoiceHost
): void {
  const b = host.performance.bus;
  const off = frameBase + lane * VOICE_SNAP_FIELDS;
  dst[off] = b.Pitch.v;
  dst[off + 1] = b.Velocity.v;
  dst[off + 2] = b.Gate.v;
  dst[off + 3] = b.Trigger.v;
  dst[off + 4] = b.Slur.v;
  dst[off + 5] = b.Staccato.v;
  dst[off + 6] = b.Accent.v;
  dst[off + 7] = b.Pressure.v;
  dst[off + 8] = b.Timbre.v;
  dst[off + 9] = b.Bend.v;
  dst[off + 10] = host.attack ? 1 : 0;
  dst[off + 11] = host.started ?? 0;
  dst[off + 12] = resolveSampleLockPlus1(host.sampleLock);
  dst[off + 13] = host.idle ? 0 : 1;
  dst[off + 14] = b.Volume.v;
}

function fillConstColumn(
  dst: Float64Array,
  col: number,
  stride: number,
  frames: number,
  val: number
): void {
  for (let f = 0, out = col; f < frames; f++, out += stride) dst[out] = val;
}

function copyBufColumn(
  dst: Float64Array,
  col: number,
  stride: number,
  frames: number,
  src: Float64Array | null | undefined,
  fallback = 0
): void {
  if (!src) {
    fillConstColumn(dst, col, stride, frames, fallback);
    return;
  }
  for (let f = 0, out = col; f < frames; f++, out += stride) dst[out] = src[f];
}

function makeStridedBufColumnWriter(
  selectBuf: (h: FrameHostInputs) => Float64Array | null | undefined,
  srcStride: number,
  srcOffset: number,
  fallback: number
): ExtColumnWriter {
  return (dst, col, stride, frames, c) => {
    const src = selectBuf(c.hostIn);
    if (!src) {
      fillConstColumn(dst, col, stride, frames, fallback);
      return;
    }
    for (
      let f = 0, out = col, sOff = srcOffset;
      f < frames;
      f++, out += stride, sOff += srcStride
    ) {
      dst[out] = src[sOff];
    }
  };
}

function makeVoiceSnapColumnWriter(fieldOffset: number): ExtColumnWriter {
  return (dst, col, stride, frames, c) => {
    const vs = c.voiceSnap;
    const vStride = c.voiceStride;
    for (
      let f = 0, out = col, vOff = fieldOffset;
      f < frames;
      f++, out += stride, vOff += vStride
    ) {
      dst[out] = vs[vOff];
    }
  };
}

const DIRECT_HOST_COLUMN_WRITERS: Readonly<Record<string, ExtColumnWriter>> = {
  "host.phase": (dst, col, stride, frames, c) =>
    copyBufColumn(dst, col, stride, frames, c.hostIn.phaseBuf),
  "host.edit": (dst, col, stride, frames, c) =>
    fillConstColumn(dst, col, stride, frames, c.hostIn.editFlag),
  "host.familyClock": (dst, col, stride, frames, c) => {
    let clk = c.hostIn.baseFamilyClock + 1;
    for (let f = 0, out = col; f < frames; f++, out += stride, clk++) dst[out] = clk;
  },
  "host.kitL": (dst, col, stride, frames, c) =>
    copyBufColumn(dst, col, stride, frames, c.hostIn.kitLBuf),
  "host.kitR": (dst, col, stride, frames, c) =>
    copyBufColumn(dst, col, stride, frames, c.hostIn.kitRBuf),
  "host.dr0": makeStridedBufColumnWriter((h) => h.drBuf, 3, 0, 9),
  "host.dr1": makeStridedBufColumnWriter((h) => h.drBuf, 3, 1, 9),
  "host.dr2": makeStridedBufColumnWriter((h) => h.drBuf, 3, 2, 9),
  "host.busL": (dst, col, stride, frames, c) =>
    copyBufColumn(dst, col, stride, frames, c.hostIn.busInBuf),
  "host.busR": (dst, col, stride, frames, c) =>
    copyBufColumn(dst, col, stride, frames, c.hostIn.busInBuf),
  "host.fxL": (dst, col, stride, frames, c) =>
    copyBufColumn(dst, col, stride, frames, c.hostIn.fxLBuf),
  "host.fxR": (dst, col, stride, frames, c) =>
    copyBufColumn(dst, col, stride, frames, c.hostIn.fxRBuf),
  "host.note": makeVoiceSnapColumnWriter(0),
  "host.vel": makeVoiceSnapColumnWriter(1),
  "host.gate": makeVoiceSnapColumnWriter(2),
  "host.sampleLockPlus1": makeVoiceSnapColumnWriter(12),
};

function resolveHostColumnWriter(key: string): ExtColumnWriter | null {
  if (Object.hasOwn(DIRECT_HOST_COLUMN_WRITERS, key)) return DIRECT_HOST_COLUMN_WRITERS[key];
  const silentMatch = /^host\.instSilent([0-3])$/.exec(key);
  if (silentMatch) {
    const idx = Number(silentMatch[1]);
    return (dst, col, stride, frames, c) =>
      fillConstColumn(dst, col, stride, frames, c.hostIn.instSilentFlags?.[idx] ? 1 : 0);
  }
  const fxGainMatch = /^host\.fxGain([ABC])$/.exec(key);
  if (fxGainMatch) {
    const idx = fxGainMatch[1].charCodeAt(0) - 65;
    return (dst, col, stride, frames, c) => {
      const buf = c.hostIn.fxGainBufs?.[idx];
      if (buf) copyBufColumn(dst, col, stride, frames, buf);
      else fillConstColumn(dst, col, stride, frames, 1);
    };
  }
  const instMatch = /^host\.inst(L|R|Stereo)([0-3])$/.exec(key);
  if (!instMatch) return null;
  const kind = instMatch[1];
  const idx = Number(instMatch[2]);
  if (kind === "Stereo") {
    return (dst, col, stride, frames, c) =>
      fillConstColumn(dst, col, stride, frames, c.hostIn.instStereoFlags?.[idx] ? 1 : 0);
  }
  const ch = kind === "R" ? 1 : 0;
  return makeStridedBufColumnWriter((h) => h.instPairsBuf?.[idx], 2, ch, 0);
}

function readEventPacketFieldFallback(cell: Record<string, unknown>, idx: number): number {
  switch (idx) {
    case 0:
      return num(cell.v);
    case 1:
      return num(cell.id);
    case 2:
      return cell.changed ? 1 : 0;
    case 3:
      return num(cell.frame ?? cell.time);
    case 4:
      return num(cell.count) | 0;
    case 5:
      return num(cell.pitch, 60);
    default:
      return num(cell.vel);
  }
}

function addGlobalSignalWriters(
  key: string,
  info: SignalRegMeta,
  triples: number[],
  writers: ExtColumnWriter[]
): void {
  triples.push(0, info.reg, 0);
  writers.push((dst, col, stride, frames, c) => {
    const snap = c.hostIn.globalSnapshots?.get(key);
    if (snap) copyBufColumn(dst, col, stride, frames, snap);
    else fillConstColumn(dst, col, stride, frames, num(c.globalBank?.[key]?.v));
  });
  if (info.packetSlot === undefined) return;
  const pktKey = `${key}:pkt`;
  const pktLen = EVENT_PACKET_OFFSETS.length;
  for (let idx = 0; idx < pktLen; idx++) {
    const pktOff = EVENT_PACKET_OFFSETS[idx];
    triples.push(2, info.packetSlot, pktOff);
    writers.push((dst, col, stride, frames, c) => {
      const snap = c.hostIn.globalSnapshots?.get(pktKey);
      if (snap) {
        for (let f = 0, out = col, sOff = idx; f < frames; f++, out += stride, sOff += pktLen) {
          dst[out] = snap[sOff];
        }
      } else {
        const cell = (c.globalBank?.[key] ?? {}) as unknown as Record<string, unknown>;
        fillConstColumn(dst, col, stride, frames, readEventPacketFieldFallback(cell, idx));
      }
    });
  }
}

function addVoiceNoteWriters(
  key: string,
  info: SignalRegMeta,
  activeLanes: number,
  triples: number[],
  writers: ExtColumnWriter[]
): void {
  const fieldIdx = VOICE_KEY_INDEX[key];
  if (fieldIdx === undefined) return;
  for (let lane = 0; lane < activeLanes; lane++) {
    triples.push(1, info.reg, lane);
    writers.push(makeVoiceSnapColumnWriter(lane * VOICE_SNAP_FIELDS + fieldIdx));
  }
}

function isGlobalExtSignalKey(key: string, info: SignalRegMeta, hasGlobalBank: boolean): boolean {
  if (!hasGlobalBank || info.poly || key.includes("__")) return false;
  return /^(pad\d+|mainHeld|inst[2-4]Held)$/.test(key.split(".")[0]);
}

function addSignalRegExtWriters(
  key: string,
  info: SignalRegMeta,
  activeLanes: number,
  hasGlobalBank: boolean,
  triples: number[],
  writers: ExtColumnWriter[],
  referencedGlobals: string[]
): void {
  if (key.startsWith("host.") && !info.poly) {
    const writer = resolveHostColumnWriter(key);
    if (!writer) return;
    triples.push(0, info.reg, 0);
    writers.push(writer);
    return;
  }
  if (key.startsWith("note.") && info.poly) {
    addVoiceNoteWriters(key, info, activeLanes, triples, writers);
    return;
  }
  if (isGlobalExtSignalKey(key, info, hasGlobalBank)) {
    referencedGlobals.push(key);
    addGlobalSignalWriters(key, info, triples, writers);
  }
}

export interface CompiledExtPlan {
  readonly mode: number;
  readonly targetCount: number;
  readonly triples: Uint32Array;
  readonly writers: readonly ExtColumnWriter[];
  readonly referencedGlobals: readonly string[];
}

export function buildExtStreamPlan(
  tape: CompiledProgramTape,
  track: Patch,
  activeLanes: number,
  mode: number,
  hasGlobalBank: boolean
): CompiledExtPlan {
  const triples: number[] = [];
  const writers: ExtColumnWriter[] = [];
  const referencedGlobals: string[] = [];

  if (tape.transportSlot >= 0) {
    for (let k = 0; k < 10; k++) {
      triples.push(2, tape.transportSlot, k);
      writers.push(makeStridedBufColumnWriter((h) => h.transport10, 10, k, 0));
    }
  }
  for (const [key, info] of tape.signalRegs) {
    addSignalRegExtWriters(
      key,
      info,
      activeLanes,
      hasGlobalBank,
      triples,
      writers,
      referencedGlobals
    );
  }
  for (const lane of (track.lanes?.[mode] ?? []).filter((l: Lane) => l.on)) {
    const paramSlot = tape.paramSlots.get(lane.dest);
    if (paramSlot === undefined) continue;
    const reader = createLaneReader(lane);
    const dest = lane.dest;
    triples.push(3, paramSlot, 1);
    writers.push((dst, col, stride, frames, c) => {
      const cp = c.hostIn.clipPhaseBuf;
      const span = c.autoSpan;
      let lastV = 0;
      for (let f = 0, out = col; f < frames; f++, out += stride) {
        lastV = reader(cp[f], span);
        dst[out] = lastV;
      }
      for (let k = 0; k < c.stacks.length; k++) c.stacks[k].baselines[dest] = lastV;
    });
  }
  return {
    mode,
    targetCount: writers.length,
    triples: new Uint32Array(triples),
    writers,
    referencedGlobals,
  };
}

export function installExtPlan(
  runtime: TracedGraphRuntime,
  tape: CompiledProgramTape,
  track: Patch,
  plan: CompiledExtPlan
): void {
  const k = runtime.ensureKernel();
  for (const group of track.lanes ?? []) {
    for (const l of group) {
      const slot = tape.paramSlots.get(l.dest);
      if (slot !== undefined) k.setBaseline(slot, false, 0);
    }
  }
  k.configureExtStream(plan.triples, MAX_STREAM_FRAMES);
}

export function writeExtStreamFrames(
  kernel: DspKernelHandle,
  plan: CompiledExtPlan,
  ctx: ExtEvalContext
): void {
  const stride = plan.targetCount;
  const frames = ctx.frames;
  if (stride === 0 || frames <= 0) {
    kernel.setExtFrames(0);
    return;
  }
  const view = kernel.extStreamView(frames);
  const writers = plan.writers;
  for (let w = 0; w < stride; w++) writers[w](view, w, stride, frames, ctx);
  kernel.setExtFrames(frames);
}

export function automationSpanForTrack(
  g: { meter?: number[]; bars?: number },
  mode: number
): number {
  const span = count(g);
  return mode ? span : span * (g.bars || 1);
}
