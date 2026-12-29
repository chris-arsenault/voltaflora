import { isExpression } from "./expression";
import type { Lane, Mapping, ModuleNode, Session, Wire } from "./model";
import { owner } from "./voices";
import { instrumentView, isConsoleNode } from "../library/instrumentRack";

const CONSOLE_VOICE_SETTINGS = {
  voices: 1,
  unison: 1,
  detune: 10,
  width: 0.68,
  phase: 0.25,
  glide: 0,
  legato: false,
  steal: "Oldest",
};

function hasCrossBoundaryWire(
  wires: readonly Wire[],
  synthIds: ReadonlySet<string>,
  consoleIds: ReadonlySet<string>
): boolean {
  for (const [src, dst] of wires) {
    const srcId = owner(src);
    const dstId = owner(dst);
    if (synthIds.has(srcId) && consoleIds.has(dstId) && dst !== "strips.Main") return true;
    if (consoleIds.has(srcId) && synthIds.has(dstId)) return true;
  }
  return false;
}

function referencesAny(m: Mapping, ids: ReadonlySet<string>): boolean {
  return ids.has(owner(m.src)) || Boolean(m.via && ids.has(owner(m.via)));
}

function hasCrossBoundaryMod(
  mods: readonly Mapping[],
  synthIds: ReadonlySet<string>,
  consoleIds: ReadonlySet<string>
): boolean {
  for (const m of mods) {
    const destId = owner(m.dest);
    if (consoleIds.has(destId) && referencesAny(m, synthIds)) return true;
    if (synthIds.has(destId) && referencesAny(m, consoleIds)) return true;
  }
  return false;
}

function generatorReadsConsole(g: Session, consoleIds: ReadonlySet<string>): boolean {
  for (const gen of [g.generator, ...(g.generators ?? [])]) {
    if (!gen) continue;
    for (const val of Object.values(gen)) {
      if (typeof val === "string" && consoleIds.has(owner(val))) return true;
    }
  }
  return false;
}

function partitionConsoleNodes(nodes: readonly ModuleNode[]) {
  const consoleIds = new Set<string>();
  const synthIds = new Set<string>();
  let hasStrips = false;
  let hasSummer = false;
  for (const n of nodes) {
    if (n.t === "instout") return null;
    if (n.t === "strips") hasStrips = true;
    if (n.t === "summer") hasSummer = true;
    if (isConsoleNode(n)) consoleIds.add(n.id);
    else synthIds.add(n.id);
  }
  return hasStrips && hasSummer ? { consoleIds, synthIds } : null;
}

/**
 * True when Instrument 1 and the session console (strips, summer, sends, kit)
 * can compile and run as independent DSP parts connected only through `strips.Main`.
 * Legacy/custom graphs with extra synth-to-mixer channels or cross-boundary mods
 * stay unified in `inst0`.
 */
export function canSplitConsole(g: Session): boolean {
  const parts = partitionConsoleNodes(g.nodes);
  if (!parts) return false;
  const { consoleIds, synthIds } = parts;
  return (
    !hasCrossBoundaryWire(g.wires, synthIds, consoleIds) &&
    !hasCrossBoundaryMod(g.mods, synthIds, consoleIds) &&
    !generatorReadsConsole(g, consoleIds)
  );
}

/** Pure Instrument 1 track view ending in `instout`, sharing live synth node refs with `g`. */
export function mainInstrumentTrack(g: Session): Session {
  const view = instrumentView(g);
  const instout = view.nodes.find((n: ModuleNode) => n.t === "instout");
  if (instout) delete instout.rackSlot;
  return {
    ...view,
    bpm: g.bpm,
    volume: g.volume,
    bars: g.bars,
    meter: g.meter,
    swing: g.swing,
    clip: g.clip,
    ...(g.key ? { key: g.key } : {}),
    ...(g.gen ? { gen: g.gen } : {}),
    notes: g.notes,
    layers: [],
    drums: g.drums,
    track: g.track,
    label: g.label,
    muted: g.muted,
    solo: g.solo,
    level: g.level,
    send: g.send,
    offset: g.offset,
    repeats: g.repeats,
    patterns: g.patterns,
    locks: view.locks ?? [],
  } as Session;
}

/** Pure session console view (`strips`, `summer`, `kit`, sends), sharing live node refs with `g`. */
export function consoleTrack(g: Session): Session {
  const nodes = g.nodes.filter(isConsoleNode);
  const ids = new Set(nodes.map((n) => n.id));
  const wires = g.wires.filter(
    ([src, dst]) =>
      dst !== "strips.Main" && ids.has(owner(dst)) && (isExpression(src) || ids.has(owner(src)))
  );
  const mods = g.mods.filter((m) => ids.has(owner(m.dest)));
  const lanes: Lane[][] = [0, 1].map((mode) =>
    (g.lanes?.[mode] ?? []).filter((l) => ids.has(owner(l.dest)))
  );
  return {
    name: "Console",
    label: "Console",
    track: "console",
    nodes,
    wires,
    mods,
    lanes,
    settings: { ...CONSOLE_VOICE_SETTINGS },
    generator: {},
    bpm: g.bpm,
    volume: g.volume,
    bars: g.bars,
    meter: g.meter,
    swing: g.swing,
    clip: true,
    notes: [[], []],
    layers: [],
    drums: g.drums,
    locks: [],
  } as Session;
}

export function isConsoleTarget(g: Session, nodeId: string): boolean {
  const node = g.nodes.find((n) => n.id === nodeId);
  return Boolean(node && isConsoleNode(node));
}
