import type { Lane, Mapping, ModuleNode, Patch, Session, Wire } from "../engine/model";
import { isExpression } from "../engine/expression";
import { defaults as voiceDefaults } from "../engine/ensemble";
import { faderPosition } from "../engine/values";
import { owner } from "../engine/voices";
import { nameAllocator, renameModules, sessionNames } from "../modules/moduleNames";
import { make, validate } from "../modules/modules";
import { activeSources, isExtraChannel } from "../modules/summer";

export const MAX_INSTRUMENTS = 4;
export const CONSOLE_TYPES = new Set(["summer", "strips", "kit", "sendin", "sendout"]);
export const FIXED_TYPES = new Set([
  "summer",
  "strips",
  "kit",
  "sendin",
  "sendout",
  "instout",
  "fxin",
  "fxout",
]);

const PATCH_META_KEYS = [
  "name",
  "from",
  "label",
  "groups",
  "settings",
  "generator",
  "generators",
  "chord",
  "limits",
  "distribution",
  "variations",
] as const;

export function isConsoleNode(node: ModuleNode): boolean {
  return CONSOLE_TYPES.has(node.t) || Boolean(node.section);
}

export function instrumentCount(g: Session): number {
  return 1 + (g.layers?.length ?? 0);
}

export function instrumentTracks(g: Session): Session[] {
  return [g, ...(g.layers ?? [])];
}

export function instrumentAt(g: Session, index: number): Session {
  if (index <= 0) return g;
  return g.layers[Math.min(index - 1, g.layers.length - 1)];
}

export function instrumentChannelKey(index: number): string {
  return index === 0 ? "Main" : "Inst" + (index + 1);
}

export function expectedSources(count: number): string[] {
  const list = ["Main"];
  for (let i = 1; i < count; i++) list.push(instrumentChannelKey(i));
  list.push("Drums");
  return list;
}

export function findTypeNode(g: Patch, type: string): ModuleNode | undefined {
  return g.nodes.find((n) => n.t === type);
}

function validSourceForNodes(port: string, nodeIds: Set<string>): boolean {
  return isExpression(port) || nodeIds.has(owner(port));
}

function remapTerminalToInstout(wires: Wire[], synthIds: Set<string>): Wire[] {
  const out: Wire[] = [];
  let hasTerminal = false;
  for (const [src, dst] of wires) {
    if (!validSourceForNodes(src, synthIds)) continue;
    if (dst === "strips.Main" || dst === "instout.In") {
      if (!hasTerminal) {
        out.push([src, "instout.In"]);
        hasTerminal = true;
      }
      continue;
    }
    if (synthIds.has(owner(dst))) out.push([src, dst]);
  }
  return out;
}

function filterModsForNodes(mods: Mapping[], synthIds: Set<string>): Mapping[] {
  return mods
    .filter((m) => synthIds.has(owner(m.dest)) && validSourceForNodes(m.src, synthIds))
    .map((m) =>
      m.via && !validSourceForNodes(m.via, synthIds) ? { ...m, via: "" } : structuredClone(m)
    );
}

function filterLanesForNodes(lanes: Lane[][], targetIds: Set<string>): Lane[][] {
  return [0, 1].map((mode) =>
    (lanes?.[mode] ?? []).filter((l) => targetIds.has(owner(l.dest))).map((l) => structuredClone(l))
  );
}

function copyPatchMetadata(from: Patch, to: Patch): void {
  for (const key of PATCH_META_KEYS) {
    if (from[key] !== undefined) to[key] = structuredClone(from[key]);
    else delete to[key];
  }
  to.name ??= "Instrument";
  to.label ??= to.name;
  to.groups ??= [];
  to.settings = structuredClone(from.settings ?? { ...voiceDefaults });
  to.generator ??= {};
}

function copyPatchLocks(from: Patch, to: Patch, synthIds: Set<string>): void {
  if (!Array.isArray(from.locks)) return;
  to.locks = from.locks.filter((k: string) => synthIds.has(owner(k)));
  if (from.lockInit !== undefined) to.lockInit = from.lockInit;
}

/** Read-only view of the live instrument. Nodes (including sample data) are shared. */
export function instrumentView(raw: Patch): Patch {
  const synthNodes = raw.nodes.filter((n) => !isConsoleNode(n) && n.t !== "instout");
  const synthIds = new Set(synthNodes.map((n) => n.id));
  const oldTerminal = findTypeNode(raw, "instout") ?? findTypeNode(raw, "strips");
  const term = make("instout", "instout");
  if (Number.isInteger(oldTerminal?.rackSlot)) term.rackSlot = oldTerminal!.rackSlot;

  const patch: Patch = {
    name: raw.name || "Instrument",
    nodes: [...synthNodes, term],
    wires: remapTerminalToInstout(raw.wires ?? [], synthIds),
    mods: filterModsForNodes(raw.mods ?? [], synthIds),
    lanes: filterLanesForNodes(raw.lanes ?? [[], []], synthIds),
  };
  copyPatchMetadata(raw, patch);
  copyPatchLocks(raw, patch, synthIds);
  return patch;
}

export function normalizePureInstrument(raw: Patch): Patch {
  const patch = instrumentView(raw);
  patch.nodes = structuredClone(patch.nodes);
  if (!patch.wires.some(([, dst]) => dst === "instout.In")) {
    const legacyOut = findTypeNode(patch, "out");
    if (legacyOut) patch.wires.push([legacyOut.id + ".Pair", "instout.In"]);
  }
  return patch;
}

export function extractInstrument(g: Session, index = 0): Patch {
  const track = instrumentAt(g, index);
  const pure = normalizePureInstrument(track);
  if (track.muted !== undefined) pure.muted = track.muted;
  if (track.solo !== undefined) pure.solo = track.solo;
  return pure;
}

function replaceMainInstrument(g: Session, clean: Patch): void {
  const consoleNodes = g.nodes.filter(isConsoleNode);
  const consoleIds = new Set(consoleNodes.map((n) => n.id));
  const synthNodes = clean.nodes.filter((n) => n.t !== "instout").map((n) => structuredClone(n));
  const instout = findTypeNode(clean, "instout");
  const stripNode = consoleNodes.find((n) => n.t === "strips");
  if (stripNode && Number.isInteger(instout?.rackSlot)) stripNode.rackSlot = instout!.rackSlot;

  const keptConsoleWires = g.wires.filter(
    ([src, dst]) =>
      dst !== "strips.Main" && consoleIds.has(owner(dst)) && validSourceForNodes(src, consoleIds)
  );
  const synthWires: Wire[] = clean.wires.map(([src, dst]) => [
    src,
    dst === "instout.In" ? "strips.Main" : dst,
  ]);
  const keptConsoleMods = filterModsForNodes(g.mods, consoleIds);
  const keptConsoleLanes = filterLanesForNodes(g.lanes, consoleIds);
  const consoleLocks = (g.locks ?? []).filter((k: string) => consoleIds.has(owner(k)));

  g.nodes = [...synthNodes, ...consoleNodes];
  g.wires = [...synthWires, ...keptConsoleWires];
  g.mods = [...clean.mods.map((m) => structuredClone(m)), ...keptConsoleMods];
  g.lanes = [
    [...clean.lanes[0], ...keptConsoleLanes[0]],
    [...clean.lanes[1], ...keptConsoleLanes[1]],
  ];
  copyPatchMetadata(clean, g);
  g.locks = [...(clean.locks ?? []), ...consoleLocks];
}

/**
 * The mixer shares one namespace with the first instrument, and the editor
 * looks modules up by name. A patch keeps the names it was saved with, so
 * mixer effects with the same names take new ones.
 */
export function yieldMixerNames(g: Session, incoming: Patch): void {
  const wanted = new Set(incoming.nodes.filter((n) => !FIXED_TYPES.has(n.t)).map((n) => n.id));
  const clashing = g.nodes.filter(
    (n) => isConsoleNode(n) && !FIXED_TYPES.has(n.t) && wanted.has(n.id)
  );
  const allocate = nameAllocator([...sessionNames(g), ...wanted]);
  renameModules(g, new Map(clashing.map((n) => [n.id, allocate(n.t)])));
}

export function replaceInstrument(g: Session, index: number, incoming: Patch): void {
  const clean = normalizePureInstrument(incoming);
  yieldMixerNames(g, clean);
  if (index <= 0) {
    replaceMainInstrument(g, clean);
    return;
  }
  const layer = g.layers[index - 1];
  if (!layer) throw Error("Instrument slot unavailable");
  layer.nodes = structuredClone(clean.nodes);
  layer.wires = structuredClone(clean.wires);
  layer.mods = structuredClone(clean.mods);
  layer.lanes = structuredClone(clean.lanes);
  copyPatchMetadata(clean, layer);
  layer.locks = structuredClone(clean.locks ?? []);
  if (clean.lockInit !== undefined) layer.lockInit = clean.lockInit;
}

function syncStripParams(stripNode: ModuleNode, list: string[], buses: string[]): void {
  const valid = new Set<string>();
  for (const src of list) {
    const vol = src + "Vol";
    const pan = src + "Pan";
    stripNode.p[vol] ??= faderPosition(src === "Drums" ? 1 : 0.86);
    stripNode.p[pan] ??= 0.5;
    valid.add(vol);
    valid.add(pan);
    for (const bus of buses) {
      const send = src + "Send" + bus;
      stripNode.p[send] ??= 0;
      valid.add(send);
    }
  }
  for (const key of Object.keys(stripNode.p)) {
    if (!valid.has(key)) delete stripNode.p[key];
  }
}

function syncConsoleWires(g: Session, list: string[], buses: string[]): void {
  const sourceSet = new Set(list);
  const stripDryPorts = new Set(list.map((src) => "strips." + src + "Dry"));
  const stripSendPorts = new Set(list.flatMap((src) => buses.map((bus) => "strips." + src + bus)));
  g.wires = g.wires.filter(([a, b]) => {
    if (a.startsWith("strips.")) return stripDryPorts.has(a) || stripSendPorts.has(a);
    if (b.startsWith("summer.")) {
      const ch = b.slice(7);
      if (/^Inst[2-4]$/.test(ch)) return sourceSet.has(ch);
    }
    return true;
  });
  for (const src of list) {
    const dry: Wire = ["strips." + src + "Dry", "summer." + src];
    if (!g.wires.some(([a, b]) => a === dry[0] && b === dry[1])) g.wires.push(dry);
  }
  for (const bus of buses) {
    const sendIn = g.nodes.find((n) => n.t === "sendin" && n.section === bus);
    if (!sendIn) continue;
    for (const src of list) {
      const dest = sendIn.id + "." + src;
      if (!g.wires.some(([, b]) => b === dest)) g.wires.push(["strips." + src + bus, dest]);
    }
  }
}

export function syncConsoleChannels(g: Session): void {
  const count = instrumentCount(g);
  const list = expectedSources(count);
  const stripNode = findTypeNode(g, "strips");
  const summerNode = findTypeNode(g, "summer");
  if (!stripNode || !summerNode) return;

  if (count === 1) delete stripNode.sources;
  else stripNode.sources = list;

  for (const node of g.nodes) {
    if (node.t !== "sendin") continue;
    if (count === 1) delete node.sources;
    else node.sources = list;
  }

  const buses = (summerNode.channels as string[]).filter((k) => ["A", "B", "C"].includes(k));
  const extras = (summerNode.channels as string[]).filter(isExtraChannel);
  summerNode.channels = [...list, ...buses, ...extras];
  syncStripParams(stripNode, list, buses);
  syncConsoleWires(g, list, buses);
}

export function defaultInstrumentPatch(name: string): Patch {
  const osc = make("osc");
  const filter = make("filter");
  const env = make("env");
  const vca = make("vca");
  const out = make("instout", "instout");
  osc.p.Wave = 1 / 3;
  filter.p.Cutoff = 0.52;
  filter.p.Res = 0.24;
  filter.p.Amount = 0.56;
  env.p.Attack = 0.01;
  env.p.Decay = 0.22;
  env.p.Sustain = 0.42;
  env.p.Release = 0.18;
  vca.p.Level = 0.48;
  return {
    name,
    label: name,
    nodes: [osc, filter, env, vca, out],
    wires: [
      ["note.Pitch", "osc.Pitch"],
      ["note.Gate", "env.Gate"],
      ["osc.Out", "filter.In"],
      ["filter.Out", "vca.In"],
      ["env.Env", "vca.CV"],
      ["env.Env", "filter.CV"],
      ["vca.Out", "instout.In"],
    ],
    mods: [
      { src: "note.Velocity", dest: "filter.Cutoff", depth: 0.35, curve: 1 },
      { src: "note.Volume", dest: "vca.Level", depth: 0.52, curve: 1 },
    ],
    lanes: [[], []],
    groups: [],
    settings: { ...voiceDefaults, voices: 4 },
    generator: {},
    locks: [],
  };
}

function isAllowedMixerChannel(key: unknown, expected: string[]): boolean {
  if (typeof key !== "string") return false;
  return /^(Main|Drums|[ABC]|In[1-9]\d*)$/.test(key) || expected.includes(key);
}

function verifyMixerChannels(m: ModuleNode, expected: string[]): void {
  const channels = m.channels;
  const valid =
    Array.isArray(channels) &&
    expected.every((src) => channels.includes(src)) &&
    new Set(channels).size === channels.length &&
    channels.every((k) => isAllowedMixerChannel(k, expected));
  if (!valid) throw Error("Invalid mixer channels");
}

function verifyStripNode(g: Patch, buses: string[], expected: string[]): void {
  const ch = findTypeNode(g, "strips");
  const valid =
    ch?.id === "strips" &&
    g.nodes.filter((n) => n.t === "strips").length === 1 &&
    JSON.stringify(ch.channels) === JSON.stringify(buses) &&
    JSON.stringify(activeSources(ch)) === JSON.stringify(expected);
  if (!valid) throw Error("Invalid source channels");
  for (const src of expected) {
    if (!g.wires.some(([a, b]) => a === "strips." + src + "Dry" && b === "summer." + src)) {
      throw Error("Missing dry path");
    }
  }
}

export function verifyConsoleStructure(
  g: Patch,
  m: ModuleNode,
  buses: string[],
  expected: string[]
): void {
  verifyMixerChannels(m, expected);
  verifyStripNode(g, buses, expected);
}

export function verifyExtraLayers(g: Session): void {
  const layers = g.layers ?? [];
  if (layers.length > MAX_INSTRUMENTS - 1) {
    throw Error("A project supports up to four instruments.");
  }
  for (const layer of layers) {
    const outNodes = layer.nodes.filter((n) => n.t === "instout");
    if (outNodes.length !== 1 || outNodes[0].id !== "instout") {
      throw Error("Invalid instrument output");
    }
    if (layer.nodes.some(isConsoleNode)) {
      throw Error("Extra instrument cannot contain compositional mixer or sends");
    }
    validate(layer);
  }
}
