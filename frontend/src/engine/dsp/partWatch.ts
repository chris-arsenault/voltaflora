import type { Engine } from "../engine";
import { polyPort, type resolve } from "../voices";
import { type ExtEvalContext, VOICE_KEY_INDEX, VOICE_SNAP_FIELDS } from "./partExtStream";
import type { CompiledProgramTape, SignalRegMeta } from "./types";

export {
  buildEndSyncPlan,
  type CompiledEndSyncPlan,
  syncBlockEndState,
  syncBlockEndStateWithPlan,
} from "./partEndSync";
export {
  automationSpanForTrack,
  buildExtStreamPlan,
  captureVoiceFrame,
  type CompiledExtPlan,
  type ExtEvalContext,
  type FrameHostInputs,
  installExtPlan,
  VOICE_SNAP_FIELDS,
  writeExtStreamFrames,
} from "./partExtStream";

type WatchApplier = (src: Float64Array, base: number, frame: number, ctx: ExtEvalContext) => void;

export interface WatchColMeta {
  readonly colL: number;
  readonly colR: number;
  readonly colChanged: number;
  readonly colPitch: number;
  readonly colVel: number;
  readonly colExcite: number;
}

export const watchCellCols = new WeakMap<object, WatchColMeta>();

export interface CompiledWatchPlan {
  readonly key: string;
  readonly targetCount: number;
  readonly triples: Uint32Array;
  readonly appliers: readonly WatchApplier[];
  readonly fallbackReplacers: readonly ((frame: number, ctx: ExtEvalContext) => void)[];
  readonly tailColsByLane: readonly Int32Array[];
}

function addStereoOrScalarWatch(
  cell: Record<string, unknown>,
  info: SignalRegMeta,
  kind: number,
  sub: number,
  triples: number[],
  appliers: WatchApplier[]
): void {
  if (info.regR === undefined) {
    const col = appliers.length;
    triples.push(kind, info.reg, sub);
    appliers.push((src, base) => {
      cell.v = src[base + col];
    });
    return;
  }
  const colL = appliers.length;
  const colR = colL + 1;
  triples.push(kind, info.reg, sub, kind, info.regR, sub);
  const hasMono = info.regMono !== undefined;
  if (hasMono) triples.push(kind, info.regMono!, sub);
  appliers.push(
    (src, base) => {
      const l = src[base + colL];
      const r = src[base + colR];
      cell.l = l;
      cell.r = r;
      cell.v = hasMono ? src[base + colR + 1] : (l + r) * 0.5;
    },
    () => {}
  );
  if (hasMono) appliers.push(() => {});
}

function addPacketWatchFields(
  cell: Record<string, unknown>,
  domain: string,
  packetSlot: number,
  triples: number[],
  appliers: WatchApplier[]
): { colChanged: number; colPitch: number; colVel: number; colExcite: number } {
  const pktStart = appliers.length;
  if (domain === "event") {
    triples.push(2, packetSlot, 2, 2, packetSlot, 5, 2, packetSlot, 37);
    appliers.push(
      (src, base) => {
        cell.changed = src[base + pktStart] > 0.5;
        cell.pitch = src[base + pktStart + 1];
        cell.vel = src[base + pktStart + 2];
      },
      () => {},
      () => {}
    );
    return {
      colChanged: pktStart,
      colPitch: pktStart + 1,
      colVel: pktStart + 2,
      colExcite: -1,
    };
  }
  if (domain === "excitation") {
    let d = cell.data as Float32Array | undefined;
    if (!d) {
      d = new Float32Array(32);
      cell.data = d;
    }
    const targetData = d;
    for (let j = 0; j < 32; j++) triples.push(2, packetSlot, 1 + j);
    appliers.push((src, base) => {
      for (let j = 0; j < 32; j++) targetData[j] = src[base + pktStart + j];
    });
    for (let j = 1; j < 32; j++) appliers.push(() => {});
    return { colChanged: -1, colPitch: -1, colVel: -1, colExcite: pktStart };
  }
  return { colChanged: -1, colPitch: -1, colVel: -1, colExcite: -1 };
}

function appendTailWatchColumns(
  tailLaneCols: number[][] | null,
  isPoly: boolean,
  lane: number,
  startCol: number,
  endCol: number
): void {
  if (!tailLaneCols) return;
  if (isPoly) {
    for (let c = startCol; c < endCol; c++) tailLaneCols[lane].push(c);
    return;
  }
  for (const row of tailLaneCols) {
    for (let c = startCol; c < endCol; c++) row.push(c);
  }
}

function addSingleLaneWasmWatch(
  cell: Record<string, unknown>,
  domain: string,
  info: SignalRegMeta,
  lane: number,
  triples: number[],
  appliers: WatchApplier[],
  tailLaneCols: number[][] | null
): void {
  const kind = info.poly ? 1 : 0;
  const sub = info.poly ? lane : 0;
  const startCol = appliers.length;
  addStereoOrScalarWatch(cell, info, kind, sub, triples, appliers);
  const colR = info.regR === undefined ? -1 : startCol + 1;
  appendTailWatchColumns(tailLaneCols, info.poly, lane, startCol, appliers.length);

  if (info.selectedSlot !== undefined) {
    const sCol = appliers.length;
    triples.push(2, info.selectedSlot, 0);
    appliers.push((src, base) => {
      cell.selected = src[base + sCol];
    });
  }

  const pktCols =
    info.packetSlot !== undefined
      ? addPacketWatchFields(cell, domain, info.packetSlot, triples, appliers)
      : { colChanged: -1, colPitch: -1, colVel: -1, colExcite: -1 };
  watchCellCols.set(cell, { colL: startCol, colR, ...pktCols });
}

function addWasmSignalWatch(
  key: string,
  domain: string,
  info: SignalRegMeta,
  stacks: Engine[],
  triples: number[],
  appliers: WatchApplier[],
  tailLaneCols: number[][] | null
): void {
  const countLanes = info.poly ? stacks.length : 1;
  for (let lane = 0; lane < countLanes; lane++) {
    const cell = stacks[lane].signals[key] as unknown as Record<string, unknown>;
    addSingleLaneWasmWatch(cell, domain, info, lane, triples, appliers, tailLaneCols);
  }
}

function addPolySinkTailWatches(
  tape: CompiledProgramTape,
  stacks: Engine[],
  triples: number[],
  appliers: WatchApplier[],
  laneCols: number[][]
): void {
  if (tape.polySinkLReg < 0 || tape.polySinkRReg < 0) return;
  for (let lane = 0; lane < stacks.length; lane++) {
    const host = stacks[lane];
    const colL = appliers.length;
    laneCols[lane].push(colL, colL + 1);
    triples.push(1, tape.polySinkLReg, lane, 1, tape.polySinkRReg, lane);
    appliers.push(
      (src, base) => {
        host.l = src[base + colL];
        host.r = src[base + colL + 1];
      },
      () => {}
    );
  }
}

function addFallbackSignalWatch(
  key: string,
  stacks: Engine[],
  poly: ReturnType<typeof resolve> | undefined,
  fallbackReplacers: Array<(frame: number, ctx: ExtEvalContext) => void>
): void {
  if (key.startsWith("note.")) {
    const fIdx = VOICE_KEY_INDEX[key];
    if (fIdx === undefined) return;
    const countLanes = poly && polyPort(poly, key) ? stacks.length : 1;
    fallbackReplacers.push((f, ctx) => {
      const fBase = f * ctx.voiceStride;
      for (let lane = 0; lane < countLanes; lane++) {
        stacks[lane].signals[key].v = ctx.voiceSnap[fBase + lane * VOICE_SNAP_FIELDS + fIdx];
      }
    });
    return;
  }
  fallbackReplacers.push((f, ctx) => {
    const snap = ctx.hostIn.globalSnapshots?.get(key);
    if (snap) stacks[0].signals[key].v = snap[f];
  });
}

function collectWatchedKeys(
  tailKeys: readonly string[],
  needTail: boolean,
  tapKey: string | undefined,
  visualPorts: ReadonlyArray<{ key: string; poly: boolean }> | undefined
): Set<string> {
  const watchedKeys = new Set<string>();
  if (needTail) {
    for (const tk of tailKeys) watchedKeys.add(tk);
  }
  if (tapKey) watchedKeys.add(tapKey);
  if (visualPorts) {
    for (const vp of visualPorts) watchedKeys.add(vp.key);
  }
  return watchedKeys;
}

export function buildWatchStreamPlan(
  tape: CompiledProgramTape,
  stacks: Engine[],
  outputs: Record<string, string>,
  poly: ReturnType<typeof resolve> | undefined,
  tailKeys: readonly string[],
  needTail: boolean,
  tapKey: string | undefined,
  visualPorts: ReadonlyArray<{ key: string; poly: boolean }> | undefined
): CompiledWatchPlan {
  const triples: number[] = [];
  const appliers: WatchApplier[] = [];
  const fallbackReplacers: Array<(frame: number, ctx: ExtEvalContext) => void> = [];
  const watchedKeys = collectWatchedKeys(tailKeys, needTail, tapKey, visualPorts);
  const tailSet = needTail ? new Set(tailKeys) : null;
  const laneCols: number[][] = Array.from({ length: stacks.length }, () => []);

  if (needTail) addPolySinkTailWatches(tape, stacks, triples, appliers, laneCols);

  for (const key of watchedKeys) {
    const info = tape.signalRegs.get(key);
    if (info) {
      addWasmSignalWatch(
        key,
        outputs[key] ?? "cv",
        info,
        stacks,
        triples,
        appliers,
        tailSet?.has(key) ? laneCols : null
      );
    } else {
      addFallbackSignalWatch(key, stacks, poly, fallbackReplacers);
    }
  }

  const visStr = visualPorts ? visualPorts.map((v) => v.key).join(",") : "";
  return {
    key: `${Number(needTail)}|${tapKey ?? ""}|${visStr}`,
    targetCount: appliers.length,
    triples: new Uint32Array(triples),
    appliers,
    fallbackReplacers,
    tailColsByLane: laneCols.map((cols) => new Int32Array(cols)),
  };
}
