import type { Lane, Mapping, ModuleNode, Patch, Session } from "../engine/model";

// A module's id is the name a person reads: "filter", "filter2", or a name
// the author chose. Every reference in a patch uses it, and it is written to
// agent text unchanged.

const LEGACY_ID = /^[a-z][a-z0-9]*_[0-9a-f]{8}$/;
const SIGNAL_SOURCE = /^(note|pad\d+|mainHeld|inst[2-4]Held)$/;
const SEND_PORT = /^[ABC](in|out)$/;
const RESERVED = new Set([
  "instrument",
  "effect",
  "return",
  "kit",
  "strips",
  "summer",
  "sendin",
  "sendout",
  "instout",
  "fxin",
  "fxout",
]);

export function isModuleName(name: string): boolean {
  return (
    /^[a-z][\w-]*$/i.test(name) &&
    !RESERVED.has(name) &&
    !SIGNAL_SOURCE.test(name) &&
    !SEND_PORT.test(name) &&
    // Names are used as record keys, so they must not reach built-in members.
    !(name in Object.prototype)
  );
}

/** True for a module id this node may carry, including the fixed mixer ports. */
export function validNodeId(n: ModuleNode): boolean {
  if (typeof n.id !== "string") return false;
  if (n.t === "sendin" || n.t === "sendout") return n.id === n.t || SEND_PORT.test(n.id);
  return RESERVED.has(n.t) ? n.id === n.t : isModuleName(n.id);
}

export type NameAllocator = (type: string) => string;

/** Hands out the type name, then the type with the lowest free number. */
export function nameAllocator(taken: Iterable<string>): NameAllocator {
  const used = new Set(taken);
  return (type) => {
    let name = type;
    let number = 2;
    while (used.has(name)) name = type + number++;
    used.add(name);
    return name;
  };
}

export function sessionNames(g: Session): string[] {
  return [g, ...(g.layers ?? [])].flatMap((track) => track.nodes.map((n) => n.id));
}

/** The label on a module card: "Filter", "Filter 2", or the author's own name. */
export function moduleTitle(n: ModuleNode, typeName: string): string {
  if (n.id === n.t) return typeName;
  const number = n.id.startsWith(n.t) ? n.id.slice(n.t.length) : "";
  return /^[1-9]\d*$/.test(number) ? typeName + " " + number : n.id;
}

type Names = ReadonlyMap<string, string>;

function renamePort(port: string, names: Names): string {
  if (typeof port !== "string") return port;
  const dot = port.indexOf(".");
  const next = names.get(dot < 0 ? port : port.slice(0, dot));
  if (!next) return port;
  return dot < 0 ? next : next + port.slice(dot);
}

function renameKeys<T>(record: Record<string, T>, names: Names): Record<string, T> {
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [renamePort(k, names), v]));
}

export function renameLanes(lanes: Lane[] | undefined, names: Names): void {
  for (const lane of lanes ?? []) lane.dest = renamePort(lane.dest, names);
}

function renameMapping(m: Mapping, names: Names): Mapping {
  const next: Mapping = { ...m, src: renamePort(m.src, names), dest: renamePort(m.dest, names) };
  if (m.via) next.via = renamePort(m.via, names);
  return next;
}

function renameGenerators(patch: Patch, names: Names): void {
  for (const gen of [patch.generator, ...(patch.generators ?? [])]) {
    for (const [k, v] of Object.entries<string>(gen ?? {})) gen[k] = renamePort(v, names);
  }
}

function renamePatchSettings(patch: Patch, names: Names): void {
  if (Array.isArray(patch.locks))
    patch.locks = patch.locks.map((k: string) => renamePort(k, names));
  if (Array.isArray(patch.variations))
    patch.variations = patch.variations.map((v: Record<string, unknown>) => renameKeys(v, names));
  if (patch.limits) patch.limits = renameKeys(patch.limits, names);
  for (const key of ["modPort", "effectTarget"] as const)
    if (typeof patch[key] === "string") patch[key] = renamePort(patch[key], names);
}

function loopLanes(patch: Patch): Lane[][] {
  return (patch.loops ?? []).map((loop: { lanes: Lane[] }) => loop.lanes);
}

/** Renames modules and everything in the patch that refers to them. */
export function renameModules(patch: Patch, names: Names): void {
  if (!names.size) return;
  for (const n of patch.nodes) {
    n.id = renamePort(n.id, names);
    if (n.comp) n.comp = renamePort(n.comp, names);
  }
  patch.wires = (patch.wires ?? []).map(([a, b]) => [renamePort(a, names), renamePort(b, names)]);
  patch.mods = (patch.mods ?? []).map((m) => renameMapping(m, names));
  for (const lanes of [...(patch.lanes ?? []), ...loopLanes(patch)]) renameLanes(lanes, names);
  renameGenerators(patch, names);
  renamePatchSettings(patch, names);
}

function explicitName(n: ModuleNode, used: ReadonlySet<string>): string | null {
  if ((n.t === "sendin" || n.t === "sendout") && n.section)
    return n.section + (n.t === "sendin" ? "in" : "out");
  if (typeof n.alias === "string" && isModuleName(n.alias) && !used.has(n.alias)) return n.alias;
  return LEGACY_ID.test(n.id) && n.id.split("_")[0] === n.t ? null : n.id;
}

function upgradeBundles(patch: Patch): void {
  const allocate = nameAllocator(patch.nodes.map((n) => n.bundle).filter(Boolean));
  const names = new Map<string, string>();
  for (const n of patch.nodes) {
    if (typeof n.bundle !== "string" || !LEGACY_ID.test(n.bundle)) continue;
    if (!names.has(n.bundle)) names.set(n.bundle, allocate("group"));
    n.bundle = names.get(n.bundle);
  }
}

/**
 * Earlier documents gave modules ids such as "filter_3fa9c210" beside an
 * optional nickname. Returns the renames it applied.
 */
export function upgradeModuleNames(patch: Patch | undefined): Names {
  const names = new Map<string, string>();
  if (!patch || !Array.isArray(patch.nodes)) return names;
  const used = new Set<string>();
  const unnamed: ModuleNode[] = [];
  for (const n of patch.nodes) {
    const name = explicitName(n, used);
    if (name === null) unnamed.push(n);
    else {
      used.add(name);
      if (name !== n.id) names.set(n.id, name);
    }
    delete n.alias;
  }
  const allocate = nameAllocator(used);
  for (const n of unnamed) names.set(n.id, allocate(n.t));
  renameModules(patch, names);
  upgradeBundles(patch);
  for (const group of patch.groups ?? []) upgradeModuleNames(group);
  return names;
}
