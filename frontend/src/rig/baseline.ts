import { describe, readDocument } from "../documents/recipe";
import type { Lane, ModuleNode, Note, Patch, Session } from "../engine/model";
import type { FxBus, InstrumentSlot } from "../engine/synthTypes";
import { extractInstrument } from "../library/instrumentRack";
import { resolveTrackSourceKey, type KeySpec, type ResolvedKey } from "../sequencing/keyMap";
import { q } from "../sequencing/music";
import { count } from "../sequencing/rhythm";
import type { ProjectBench, RigPatch } from "./model";

export const FX_BUSES: readonly FxBus[] = ["A", "B", "C"];
export type PatternSpec = number | number[] | null;
export type LoopSpec = [number, number] | null;
export type KnobOwner = "console" | "inst1" | "inst2" | "inst3" | "inst4" | "fxA" | "fxB" | "fxC";

export interface SketchMeta {
  bars: number;
  tempo: number;
  loop: LoopSpec;
  instPatterns: Partial<Record<InstrumentSlot, number[] | null>>;
  instKeys: Partial<Record<InstrumentSlot, ResolvedKey>>;
  drumPattern: number[] | null;
}

export interface RigBaseline {
  instCount: number;
  bars: number;
  inst: Partial<
    Record<
      InstrumentSlot,
      { patch: string; notes: string; pattern: number[] | null; sourceKey: ResolvedKey }
    >
  >;
  drums: { beat: string; kit: string | null; pattern: number[] | null };
  fx: Record<FxBus, string>;
  sequence: string;
  tempo: number;
  loop: LoopSpec;
  knobs: Record<KnobOwner, Record<string, number>>;
}

export interface BenchMeta {
  sketch: Record<string, SketchMeta>;
  notesKeys: Record<string, ResolvedKey>;
  patchKnobs: Record<string, Record<string, number>>;
  fxKnobs: Record<string, Record<string, number>>;
}

export interface RigContext {
  base: RigBaseline;
  meta: BenchMeta;
}

export interface RigStageState {
  tempo: number;
  key: Partial<Record<InstrumentSlot, ResolvedKey | null>>;
  transpose: Partial<Record<InstrumentSlot, number>>;
  loop: LoopSpec;
  sequence: string;
  bars: number;
  inst: Partial<
    Record<InstrumentSlot, { patch: string; notes: string | null; pattern: PatternSpec }>
  >;
  drums: { beat: string | null; kit: string; pattern: PatternSpec };
  fx: Record<FxBus, string>;
  knobs: Record<string, number>;
  knobOwners: Record<string, KnobOwner>;
}

export const slotsOf = (n: number): InstrumentSlot[] =>
  Array.from({ length: n }, (_, i) => (i + 1) as InstrumentSlot);
export const instOwner = (slot: InstrumentSlot): KnobOwner => `inst${slot}` as KnobOwner;
export const fxOwner = (bus: FxBus): KnobOwner => `fx${bus}` as KnobOwner;
export const clonePattern = (p: PatternSpec): PatternSpec => (Array.isArray(p) ? [...p] : p);
export const cloneLoop = (loop: LoopSpec): LoopSpec => (loop ? [loop[0], loop[1]] : null);

const prefixKnobs = (knobs: Readonly<Record<string, number>>, slot: InstrumentSlot) =>
  slot === 1
    ? { ...knobs }
    : Object.fromEntries(Object.entries(knobs).map(([k, v]) => [`${slot}/${k}`, v]));

export const slotKnobs = (s: InstrumentSlot, id: string, ctx: RigContext) =>
  id === "$base"
    ? { ...ctx.base.knobs[instOwner(s)] }
    : prefixKnobs(ctx.meta.patchKnobs[id] ?? {}, s);

export const fxKnobs = (bus: FxBus, id: string, ctx: RigContext) =>
  id === "$base" ? { ...ctx.base.knobs[fxOwner(bus)] } : { ...(ctx.meta.fxKnobs[id] ?? {}) };

function assignOwnedKnobs(
  knobs: Record<string, number>,
  owners: Record<string, KnobOwner>,
  owner: KnobOwner,
  entries: Readonly<Record<string, number>>
): void {
  for (const [k, v] of Object.entries(entries)) {
    knobs[k] = v;
    owners[k] = owner;
  }
}

export function buildDefaultKnobs(state: Pick<RigStageState, "inst" | "fx">, ctx: RigContext) {
  const knobs: Record<string, number> = {};
  const owners: Record<string, KnobOwner> = {};
  assignOwnedKnobs(knobs, owners, "console", ctx.base.knobs.console);
  for (const s of slotsOf(ctx.base.instCount)) {
    assignOwnedKnobs(
      knobs,
      owners,
      instOwner(s),
      slotKnobs(s, state.inst[s]?.patch ?? "$base", ctx)
    );
  }
  for (const bus of FX_BUSES) {
    assignOwnedKnobs(knobs, owners, fxOwner(bus), fxKnobs(bus, state.fx[bus], ctx));
  }
  return { knobs, owners };
}

export function createBaseStage(ctx: RigContext): RigStageState {
  const { base } = ctx;
  const slots = slotsOf(base.instCount);
  const inst = Object.fromEntries(
    slots.map((s) => [
      s,
      { patch: "$base", notes: null, pattern: clonePattern(base.inst[s]!.pattern) },
    ])
  ) as RigStageState["inst"];
  const key = Object.fromEntries(slots.map((s) => [s, null])) as RigStageState["key"];
  const transpose = Object.fromEntries(slots.map((s) => [s, 0])) as RigStageState["transpose"];
  const stage: RigStageState = {
    tempo: base.tempo,
    key,
    transpose,
    loop: cloneLoop(base.loop),
    sequence: "$base",
    bars: base.bars,
    inst,
    drums: { beat: null, kit: "$base", pattern: clonePattern(base.drums.pattern) },
    fx: { A: "$base", B: "$base", C: "$base" },
    knobs: {},
    knobOwners: {},
  };
  const defaults = buildDefaultKnobs(stage, ctx);
  stage.knobs = defaults.knobs;
  stage.knobOwners = defaults.owners;
  return stage;
}

const CONSOLE_TYPES = new Set(
  "strips summer master sendin sendout out kit instout fxin fxout".split(" ")
);
const KNOB_OWNERS = "console inst1 inst2 inst3 inst4 fxA fxB fxC".split(" ") as KnobOwner[];

export const toPublicLoop = (loop: Session["loop"]): LoopSpec =>
  loop ? [loop[0] + 1, loop[1]] : null;

const orderOf = (p?: { order?: number[] }): number[] | null => (p?.order ? [...p.order] : null);

function nodeOwnerOnMain(node: ModuleNode): KnobOwner {
  const send = node.section === "A" || node.section === "B" || node.section === "C";
  if (send && node.t !== "sendin" && node.t !== "sendout") return fxOwner(node.section as FxBus);
  return CONSOLE_TYPES.has(node.t) ? "console" : "inst1";
}

function walkKnobs(
  nodes: readonly ModuleNode[] | undefined,
  lanes: readonly (readonly Lane[])[] | undefined,
  visit: (node: ModuleNode, dest: string, val: number) => void,
  skipNode?: (node: ModuleNode) => boolean
): void {
  const auto = new Set((lanes?.[0] ?? []).filter((l) => l.on).map((l) => l.dest));
  for (const node of nodes ?? []) {
    if (skipNode?.(node)) continue;
    for (const [k, v] of Object.entries(node.p)) {
      const dest = `${node.id}.${k}`;
      if (!auto.has(dest) && typeof v === "number") visit(node, dest, v);
    }
  }
}

function collectBaseKnobs(session: Session): Record<KnobOwner, Record<string, number>> {
  const byOwner = Object.fromEntries(KNOB_OWNERS.map((k) => [k, {}])) as Record<
    KnobOwner,
    Record<string, number>
  >;
  [session, ...(session.layers ?? [])].forEach((track, idx) => {
    const prefix = idx ? `${idx + 1}/` : "";
    walkKnobs(track.nodes, track.lanes, (node, dest, val) => {
      const owner = idx === 0 ? nodeOwnerOnMain(node) : instOwner((idx + 1) as InstrumentSlot);
      byOwner[owner][prefix + dest] = val;
    });
  });
  return byOwner;
}

export function buildBaseline(session: Session): RigBaseline {
  const instCount = 1 + (session.layers?.length ?? 0);
  const inst = Object.fromEntries(
    slotsOf(instCount).map((slot) => {
      const idx = slot - 1;
      const tr = idx === 0 ? session : session.layers[idx - 1];
      return [
        slot,
        {
          patch: describe(extractInstrument(session, idx) as Session, "patch"),
          notes: describe(session, "notes", undefined, null, "A", idx),
          pattern: orderOf(tr.patterns),
          sourceKey: resolveTrackSourceKey(tr),
        },
      ];
    })
  ) as RigBaseline["inst"];
  const fx = Object.fromEntries(
    FX_BUSES.map((bus) => [
      bus,
      describe(session, "fx", undefined, null, "A", 0, { kind: "send", bus }),
    ])
  ) as Record<FxBus, string>;
  return {
    instCount,
    bars: session.bars,
    inst,
    drums: {
      beat: describe(session, "drums"),
      kit: session.kit ? describe(session, "kit") : null,
      pattern: orderOf(session.drumPatterns),
    },
    fx,
    sequence: describe(session, "sketch"),
    tempo: session.bpm,
    loop: toPublicLoop(session.loop),
    knobs: collectBaseKnobs(session),
  };
}

type DocTrack = {
  key?: ResolvedKey;
  gen?: { root?: number; scale?: string };
  notes?: Note[];
  patterns?: { order?: number[]; bank?: Record<string, Note[]> };
};

type SketchDoc = {
  bars?: number;
  meter?: number[];
  bpm?: number;
  loop?: [number, number];
  notes?: DocTrack;
  tracks?: DocTrack[];
  drums?: { drumPatterns?: { order?: number[] } };
};

function expandPatternNotes(
  patterns: NonNullable<DocTrack["patterns"]>,
  bars: number,
  meter?: number[]
): Note[] {
  const barLen = count({ meter: meter ?? [4, 4] });
  const order = patterns.order ?? [];
  const bank = patterns.bank ?? {};
  const out: Note[] = [];
  for (let i = 0; i < bars; i++) {
    const pat = order[i];
    if (!pat) continue;
    for (const n of bank[pat] ?? []) {
      if (n[0] < barLen) out.push([q(n[0] + i * barLen), n[1], n[2], n[3]]);
    }
  }
  return out;
}

function resolveDocTrackKey(tr: DocTrack | undefined, bars: number, meter?: number[]): ResolvedKey {
  if (!tr) return resolveTrackSourceKey({});
  let flatNotes: Note[] = [];
  if (tr.notes) flatNotes = tr.notes;
  else if (tr.patterns) flatNotes = expandPatternNotes(tr.patterns, bars, meter);
  return resolveTrackSourceKey({ key: tr.key, gen: tr.gen, notes: [flatNotes] });
}

function extractSketchMeta(docText: string, instCount: number): SketchMeta {
  const s = (readDocument(docText) as { sketch: SketchDoc }).sketch;
  const bars = s.bars ?? 1;
  const trackFor = (slot: InstrumentSlot) => (slot === 1 ? s.notes : s.tracks?.[slot - 2]);
  const instPatterns = Object.fromEntries(
    slotsOf(instCount).map((slot) => [slot, orderOf(trackFor(slot)?.patterns)])
  ) as SketchMeta["instPatterns"];
  const instKeys = Object.fromEntries(
    slotsOf(instCount).map((slot) => [slot, resolveDocTrackKey(trackFor(slot), bars, s.meter)])
  ) as SketchMeta["instKeys"];
  return {
    bars,
    tempo: s.bpm ?? 120,
    loop: toPublicLoop(s.loop),
    instPatterns,
    instKeys,
    drumPattern: orderOf(s.drums?.drumPatterns),
  };
}

function extractNotesKey(docText: string): ResolvedKey {
  const doc = readDocument(docText) as { notes?: DocTrack; bars?: number; meter?: number[] };
  return resolveDocTrackKey(doc.notes, doc.bars ?? 1, doc.meter);
}

function collectBenchKnobs(
  text: string,
  field: "patch" | "fx",
  skipNode: (node: ModuleNode) => boolean
): Record<string, number> {
  const out: Record<string, number> = {};
  const target = (readDocument(text) as Record<string, Patch | undefined>)[field];
  walkKnobs(target?.nodes, target?.lanes, (_n, dest, val) => (out[dest] = val), skipNode);
  return out;
}

export function buildBenchMeta(bench: ProjectBench, instCount: number): BenchMeta {
  const mapRec = <T>(rec: Record<string, string>, fn: (t: string) => T) =>
    Object.fromEntries(Object.entries(rec).map(([id, text]) => [id, fn(text)]));
  const skipPatchConsole = (node: ModuleNode) => CONSOLE_TYPES.has(node.t) || Boolean(node.section);
  const skipFxConsole = (node: ModuleNode) => CONSOLE_TYPES.has(node.t);
  return {
    sketch: mapRec(bench.sketch, (t) => extractSketchMeta(t, instCount)),
    notesKeys: mapRec(bench.notes, extractNotesKey),
    patchKnobs: mapRec(bench.patch, (t) => collectBenchKnobs(t, "patch", skipPatchConsole)),
    fxKnobs: mapRec(bench.fx, (t) => collectBenchKnobs(t, "fx", skipFxConsole)),
  };
}

function isSlotKeyMap(
  key: RigPatch["key"]
): key is Partial<Record<InstrumentSlot, KeySpec | null>> {
  return (
    typeof key === "object" &&
    key !== null &&
    !Object.hasOwn(key, "root") &&
    !Object.hasOwn(key, "scale")
  );
}

export function assertPatchSlots(patch: RigPatch, instCount: number): void {
  const keys = [
    ...Object.keys(patch.inst ?? {}),
    ...(typeof patch.transpose === "object" && patch.transpose ? Object.keys(patch.transpose) : []),
    ...(isSlotKeyMap(patch.key) ? Object.keys(patch.key) : []),
  ];
  for (const key of keys) {
    if (Number(key) > instCount) {
      throw Error(`Instrument slot ${key} is not present in this project.`);
    }
  }
}
