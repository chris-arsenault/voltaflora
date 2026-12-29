import type { Control, KnobRamp, MusicalControl, SwapPayload, SwapScope } from "../audio/protocol";
import { blankRack, prepare } from "../documents/documents";
import { describe, readDocument } from "../documents/recipe";
import { consoleTrack } from "../engine/consoleSplit";
import type { Session } from "../engine/model";
import {
  buildDrumsPayload,
  buildInstNotesPayload,
  buildSequencePayload,
  collectControls,
} from "../engine/synthHelpers";
import type { FxBus, InstrumentSlot, Quantize } from "../engine/synthTypes";
import { extractInstrument } from "../library/instrumentRack";
import { ensureKit } from "../library/kit";
import { instrumentCount } from "../library/multiInstrument";
import type { KnobOwner } from "../rig/baseline";
import * as diff from "../rig/diff";
import type { BenchKind, ProjectRig } from "../rig/model";
import * as sched from "../rig/scheduler";
import { identity } from "../sequencing/music";
import { warmBanks } from "../editor/history";
import { publisher } from "../editor/playback";
import { studioState } from "../editor/state";
import { playbackSequence } from "./patternStrip";

export type SwapOpts = { fade: number; quantize: Quantize; live: boolean };
export type BatchOut = { musical: MusicalControl[]; ramps: KnobRamp[]; controls: Control[] };
export type BatchKnobPlan = {
  baked: Partial<Record<KnobOwner, Record<string, number>>>;
  remaining: Record<string, number>;
};

export function normalizeSessionForWorklet(session: Session): void {
  ensureKit(session);
  for (const track of [session, ...(session.layers ?? [])]) {
    for (const ns of track.notes) identity(ns);
  }
}

export function applyKnobOverrides(
  session: Session,
  overrides?: Readonly<Record<string, number>>
): void {
  if (!overrides) return;
  const entries = Object.entries(overrides);
  if (!entries.length) return;
  const targets = collectControls(session);
  for (const [addr, raw] of entries) {
    const target = targets.get(addr);
    if (target) target.node.p[target.key] = Math.max(0, Math.min(1, raw));
  }
}

function sendLiveSwap(next: Session, payload: SwapPayload, live: boolean): Session {
  normalizeSessionForWorklet(next);
  studioState.g = next;
  if (live && studioState.work) {
    const programs = publisher.compileDelta(studioState.work, playbackSequence(next));
    studioState.work.port.postMessage({
      swap: Object.keys(programs).length ? { ...payload, programs } : payload,
    });
    warmBanks();
  }
  return next;
}

export function applyCombinedInstSwap(
  idx: number,
  patchDoc: string | undefined,
  notesDoc: string | undefined,
  opts: SwapOpts,
  knobOverrides?: Readonly<Record<string, number>>
): Session {
  const { alternate, bank } = studioState;
  let next = studioState.g;
  if (patchDoc) next = prepare(next, readDocument(patchDoc), alternate, bank, null, idx).g;
  if (notesDoc) next = prepare(next, readDocument(notesDoc), alternate, bank, null, idx).g;
  applyKnobOverrides(next, knobOverrides);
  normalizeSessionForWorklet(next);
  const payload: SwapPayload = {
    scope: `inst${idx}` as SwapScope,
    fade: opts.fade,
    quantize: opts.quantize,
    ...(patchDoc ? { instPatch: extractInstrument(next, idx) } : {}),
    ...(notesDoc ? { instNotes: buildInstNotesPayload(next, idx) } : {}),
  };
  return sendLiveSwap(next, payload, opts.live);
}

export function applyCombinedDrumsSwap(
  beatDoc: string | undefined,
  kitDoc: string | undefined,
  opts: SwapOpts
): Session {
  const { alternate, bank } = studioState;
  let next = studioState.g;
  if (beatDoc) next = prepare(next, readDocument(beatDoc), alternate, bank).g;
  if (kitDoc) next = prepare(next, readDocument(kitDoc), alternate, bank).g;
  normalizeSessionForWorklet(next);
  return sendLiveSwap(
    next,
    { scope: "drums", fade: opts.fade, quantize: opts.quantize, drums: buildDrumsPayload(next) },
    opts.live
  );
}

export function applyFxSwap(
  bus: FxBus,
  fxDoc: string,
  opts: SwapOpts,
  knobOverrides?: Readonly<Record<string, number>>
): Session {
  const { alternate, bank } = studioState;
  const next = prepare(studioState.g, readDocument(fxDoc), alternate, bank, null, null, {
    kind: "send",
    bus,
  }).g;
  applyKnobOverrides(next, knobOverrides);
  const { nodes, wires, mods, lanes } = consoleTrack(next);
  const fxConsole = structuredClone({ nodes, wires, mods, lanes });
  return sendLiveSwap(
    next,
    { scope: `fx${bus}` as SwapScope, fade: opts.fade, quantize: opts.quantize, fxConsole },
    opts.live
  );
}

export function applySequenceSwap(sketchDoc: string, opts: SwapOpts): Session {
  const { alternate, bank } = studioState;
  const next = prepare(studioState.g, readDocument(sketchDoc), alternate, bank).g;
  normalizeSessionForWorklet(next);
  return sendLiveSwap(
    next,
    {
      scope: "sequence",
      fade: opts.fade,
      quantize: opts.quantize,
      sequence: buildSequencePayload(next),
    },
    opts.live
  );
}

export function applySingleBenchSwap(
  kind: BenchKind,
  docText: string,
  targetKey: string,
  opts: SwapOpts
): Session {
  if (kind === "patch" || kind === "notes") {
    const idx = Number(targetKey.replace("inst", "")) - 1;
    return applyCombinedInstSwap(
      idx,
      kind === "patch" ? docText : undefined,
      kind === "notes" ? docText : undefined,
      opts
    );
  }
  if (kind === "fx") return applyFxSwap(targetKey.slice(2) as FxBus, docText, opts);
  if (kind === "sketch") return applySequenceSwap(docText, opts);
  return applyCombinedDrumsSwap(
    kind === "drums" ? docText : undefined,
    kind === "kit" ? docText : undefined,
    opts
  );
}

export function resolveSeqSubDoc(
  kind: "notes" | "drums",
  ref: string | null,
  seqId: string,
  rig: ProjectRig,
  baseline: diff.RigBaseline,
  slot = 1
): string {
  if (ref === "$base" || (ref === null && seqId === "$base")) {
    return kind === "drums" ? baseline.drums.beat : baseline.inst[slot as InstrumentSlot]!.notes;
  }
  if (ref !== null) return rig.bench[kind][ref];
  const s = prepare(blankRack(), readDocument(rig.bench.sketch[seqId])).g;
  if (kind === "drums") return describe(s, "drums");
  if (slot <= instrumentCount(s)) return describe(s, "notes", undefined, null, "A", slot - 1);
  return describe(Object.assign(blankRack(), { bars: s.bars, meter: [...s.meter] }), "notes");
}

function collectSwappedOwners(actions: readonly diff.DiffAction[]): Set<KnobOwner> {
  const swapped = new Set<KnobOwner>();
  for (const a of actions) {
    if (a.kind === "inst" && a.patch) swapped.add(diff.instOwner(a.slot));
    if (a.kind === "fx") swapped.add(diff.fxOwner(a.bus));
  }
  return swapped;
}

export function partitionBatchKnobs(actions: readonly diff.DiffAction[]): BatchKnobPlan {
  const swapped = collectSwappedOwners(actions);
  const baked: BatchKnobPlan["baked"] = {};
  const remaining: Record<string, number> = {};
  for (const a of actions) {
    if (a.kind !== "set") continue;
    for (const [addr, val] of Object.entries(a.values)) {
      const owner = a.owners?.[addr];
      if (owner && swapped.has(owner)) {
        const bucket = baked[owner] ?? {};
        bucket[addr] = val;
        baked[owner] = bucket;
      } else {
        remaining[addr] = val;
      }
    }
  }
  return { baked, remaining };
}

export function buildSwapDiffAction(
  kind: BenchKind,
  id: string,
  targetKey: string,
  liveStage: diff.RigStageState,
  ctx: diff.RigContext
): diff.DiffAction {
  if (kind === "patch" || kind === "notes") {
    const slot = Number(targetKey.replace("inst", "")) as InstrumentSlot;
    return kind === "patch"
      ? { kind: "inst", slot, patch: id }
      : { kind: "inst", slot, notes: id, sequence: liveStage.sequence };
  }
  if (kind === "fx") return { kind: "fx", bus: targetKey.slice(2) as FxBus, id };
  if (kind === "drums") return { kind: "drums", beat: id, sequence: liveStage.sequence };
  if (kind === "kit") return { kind: "drums", kit: id };
  return { kind: "sequence", id, bars: ctx.meta.sketch[id]?.bars ?? studioState.g.bars };
}

function clearInstBenchRef(
  liveStage: diff.RigStageState,
  instCount: number,
  kind: "patch" | "notes",
  id: string
): void {
  for (const s of diff.slotsOf(instCount)) {
    const entry = liveStage.inst[s];
    if (!entry) continue;
    if (kind === "patch" && entry.patch === id) entry.patch = "$base";
    if (kind === "notes" && entry.notes === id) entry.notes = null;
  }
}

function clearFxBenchRef(liveStage: diff.RigStageState, id: string): void {
  for (const bus of diff.FX_BUSES) if (liveStage.fx[bus] === id) liveStage.fx[bus] = "$base";
}

export function clearBenchRefInStage(
  liveStage: diff.RigStageState,
  instCount: number,
  kind: BenchKind,
  id: string
): void {
  if (kind === "patch" || kind === "notes")
    return clearInstBenchRef(liveStage, instCount, kind, id);
  if (kind === "fx") return clearFxBenchRef(liveStage, id);
  if (kind === "drums" && liveStage.drums.beat === id) liveStage.drums.beat = null;
  else if (kind === "kit" && liveStage.drums.kit === id) liveStage.drums.kit = "$base";
  else if (kind === "sketch" && liveStage.sequence === id) liveStage.sequence = "$base";
}

export function resolveKitDoc(
  kitRef: string | undefined,
  rig: ProjectRig,
  baseline: diff.RigBaseline
): string | undefined {
  if (!kitRef) return undefined;
  if (kitRef !== "$base") return rig.bench.kit[kitRef];
  return baseline.drums.kit ?? describe(blankRack(), "kit");
}

export function execTimingAction(
  a: Extract<diff.DiffAction, { kind: "tempo" | "loop" | "transpose" }>,
  q: Quantize,
  m: MusicalControl[]
): void {
  if (a.kind === "tempo") {
    studioState.g.bpm = a.bpm;
    for (const l of studioState.g.layers) l.bpm = a.bpm;
    m.push({ kind: "tempo", bpm: a.bpm, quantize: sched.toMusicalQuantize(q) });
    return;
  }
  if (a.kind === "loop") {
    if (a.bars === null) delete studioState.g.loop;
    else {
      if (a.bars[0] < 1 || a.bars[1] > studioState.g.bars) {
        throw Error(
          `Loop [${a.bars[0]}, ${a.bars[1]}] exceeds song length (${studioState.g.bars}).`
        );
      }
      studioState.g.loop = [a.bars[0] - 1, a.bars[1]];
    }
    const loop: [number, number] | null = studioState.g.loop
      ? [studioState.g.loop[0], studioState.g.loop[1]]
      : null;
    m.push({ kind: "loop", loop, quantize: sched.toLoopQuantize(q) });
    return;
  }
  const inst = a.slot !== "all" ? { instrument: a.slot - 1 } : {};
  m.push({
    kind: "transpose",
    semitones: a.semitones,
    ...inst,
    quantize: sched.toMusicalQuantize(q),
  });
}

function pushPendingKeys(
  pending: MusicalControl[],
  liveStage: diff.RigStageState,
  slots: readonly InstrumentSlot[],
  includeResets: boolean
): void {
  for (const s of slots) {
    const k = liveStage.key[s] ?? null;
    if (!k && !includeResets) continue;
    pending.push({
      kind: "key",
      instrument: s - 1,
      key: k ? { root: k.root, scale: k.scale } : null,
      quantize: "immediate",
    });
  }
}

function pushPendingTransposes(
  pending: MusicalControl[],
  liveStage: diff.RigStageState,
  slots: readonly InstrumentSlot[],
  includeResets: boolean
): void {
  for (const s of slots) {
    const semi = liveStage.transpose[s] ?? 0;
    if (semi === 0 && !includeResets) continue;
    pending.push({ kind: "transpose", instrument: s - 1, semitones: semi, quantize: "immediate" });
  }
}

export function replayPendingMusical(
  liveStage: diff.RigStageState | null,
  baseline: diff.RigBaseline | null,
  includeResets = false
): void {
  if (!studioState.work || !liveStage || !baseline) return;
  const slots = diff.slotsOf(baseline.instCount);
  const pending: MusicalControl[] = [];
  pushPendingKeys(pending, liveStage, slots, includeResets);
  pushPendingTransposes(pending, liveStage, slots, includeResets);
  if (pending.length) studioState.work.port.postMessage({ musical: pending });
}

export function execKnobsAction(values: Record<string, number>, fade: number, out: BatchOut): void {
  const targets = collectControls(studioState.g);
  for (const [addr, raw] of Object.entries(values)) {
    const t = targets.get(addr);
    if (!t) continue;
    const val = Math.max(0, Math.min(1, raw));
    t.node.p[t.key] = val;
    if (fade > 0) out.ramps.push([t.index, t.node.id, t.key, val, fade]);
    else out.controls.push([t.index, "control", t.node.id, t.key, val]);
  }
}
