import type { Mapping, ModuleNode, Patch, Session } from "../../src/engine/model";

const AUTO_NODE_ID = /^[a-z0-9]+_[0-9a-f]{8}$/;

export function slugifyOfficial(text: string): string {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .slice(0, 96);
}

export function normalizeTags(tags: string[]): string[] {
  const out = new Set<string>();
  for (const raw of tags) {
    const clean = raw
      .toLowerCase()
      .split(/[^a-z0-9_-]+/)
      .filter(Boolean)
      .join("-")
      .slice(0, 31);
    if (/^[a-z0-9]/.test(clean)) out.add(clean);
  }
  return [...out].sort();
}

function remapPort(port: string | undefined, renames: Map<string, string>): string {
  if (!port) return "";
  const dot = port.indexOf(".");
  if (dot < 0) return port;
  const oldId = port.slice(0, dot);
  const nextId = renames.get(oldId);
  return nextId ? nextId + port.slice(dot) : port;
}

function remapMapping(m: Mapping, renames: Map<string, string>): Mapping {
  const next: Mapping = {
    ...m,
    src: remapPort(m.src, renames),
    dest: remapPort(m.dest, renames),
  };
  if (m.via) next.via = remapPort(m.via, renames);
  return next;
}

function remapLanesAndLocks(patch: Patch, renames: Map<string, string>): void {
  for (const list of patch.lanes ?? []) {
    for (const lane of list ?? []) lane.dest = remapPort(lane.dest, renames);
  }
  if (Array.isArray(patch.locks)) {
    patch.locks = patch.locks.map((k: string) => remapPort(k, renames));
  }
}

function remapGenerators(patch: Patch, renames: Map<string, string>): void {
  const gen = patch.generator as Record<string, string> | undefined;
  if (!gen) return;
  for (const [k, v] of Object.entries(gen)) gen[k] = remapPort(v, renames);
}

function applyRenamesToPatch(patch: Patch, renames: Map<string, string>): void {
  patch.wires = (patch.wires ?? []).map(([a, b]) => [remapPort(a, renames), remapPort(b, renames)]);
  patch.mods = (patch.mods ?? []).map((m) => remapMapping(m, renames));
  remapLanesAndLocks(patch, renames);
  remapGenerators(patch, renames);
}

function nextDeterministicId(type: string, counts: Map<string, number>, used: Set<string>): string {
  let ordinal = (counts.get(type) ?? 0) + 1;
  let candidate =
    ordinal === 1 && !used.has(type) ? type : type + "_" + String(ordinal).padStart(8, "0");
  while (used.has(candidate)) {
    ordinal++;
    candidate = type + "_" + String(ordinal).padStart(8, "0");
  }
  counts.set(type, ordinal);
  used.add(candidate);
  return candidate;
}

function recordFixedIds(nodes: ModuleNode[], counts: Map<string, number>, used: Set<string>): void {
  for (const n of nodes) {
    if (AUTO_NODE_ID.test(n.id)) continue;
    used.add(n.id);
    counts.set(n.t, (counts.get(n.t) ?? 0) + 1);
  }
}

export function stabilizePatchIds(patch: Patch): Patch {
  const nodes = patch.nodes ?? [];
  const counts = new Map<string, number>();
  const used = new Set<string>();
  const renames = new Map<string, string>();
  recordFixedIds(nodes, counts, used);
  for (const n of nodes) {
    if (!AUTO_NODE_ID.test(n.id)) continue;
    const candidate = nextDeterministicId(n.t, counts, used);
    renames.set(n.id, candidate);
    n.id = candidate;
  }
  if (renames.size > 0) applyRenamesToPatch(patch, renames);
  return patch;
}

export function stabilizeSession(g: Session): Session {
  stabilizePatchIds(g);
  for (const layer of g.layers ?? []) stabilizePatchIds(layer);
  if (g.kit) {
    for (const pad of g.kit.pads ?? []) stabilizePatchIds(pad.patch);
    if (g.kit.bus) stabilizePatchIds(g.kit.bus);
  }
  return g;
}
