import type { Lane, Mapping, ModuleNode, Patch, Session, Wire } from "../engine/model";
import { isExpression } from "../engine/expression";
import { defaults as voiceDefaults } from "../engine/ensemble";
import { owner } from "../engine/voices";
import { nameAllocator, renameModules, sessionNames } from "../modules/moduleNames";
import { make, validate } from "../modules/modules";
import { ensureKit, padPatch } from "./kit";
import { FIXED_TYPES, findTypeNode } from "./instrumentRack";
import { addSend, boundary, sends } from "./sketch";

export const SEND_BUSES = ["A", "B", "C"] as const;
export type SendBus = (typeof SEND_BUSES)[number];
export type EffectTarget = { kind: "send"; bus: SendBus } | { kind: "kitBus" };

function trimLabel(name: unknown, fallback: string): string {
  if (typeof name === "string" && name.trim()) return name.trim().slice(0, 96);
  return fallback;
}

export function formatEffectTarget(target: EffectTarget): string {
  return target.kind === "kitBus" ? "Kit bus" : "Send " + target.bus;
}

export function parseEffectTarget(value: string): EffectTarget {
  if (value === "kitBus") return { kind: "kitBus" };
  if (value === "A" || value === "B" || value === "C") return { kind: "send", bus: value };
  throw Error("Unknown effect destination " + value);
}

export function serializeEffectTarget(target: EffectTarget): string {
  return target.kind === "kitBus" ? "kitBus" : target.bus;
}

export function defaultEffectTarget(g: Session, focusPad: unknown = null): EffectTarget {
  if (focusPad === "sum") return { kind: "kitBus" };
  const active = sends(g) as SendBus[];
  return { kind: "send", bus: active[0] ?? "A" };
}

export function emptyEffectRack(name = "Empty effect"): Patch {
  return {
    name,
    label: name,
    nodes: [make("fxin", "fxin"), make("fxout", "fxout")],
    wires: [],
    mods: [],
    lanes: [[], []],
    groups: [],
    settings: { ...voiceDefaults, voices: 1 },
    generator: {},
    locks: [],
  };
}

export function isPureEffectRack(patch: Patch | undefined): boolean {
  if (!patch || !Array.isArray(patch.nodes)) return false;
  const hasIn = patch.nodes.some((n) => n.t === "fxin" && n.id === "fxin");
  const hasOut = patch.nodes.some((n) => n.t === "fxout" && n.id === "fxout");
  const hasOtherFixed = patch.nodes.some(
    (n) => FIXED_TYPES.has(n.t) && n.t !== "fxin" && n.t !== "fxout"
  );
  return hasIn && hasOut && !hasOtherFixed;
}

export function hasEffectModules(patch: Patch | undefined): boolean {
  return Boolean(patch?.nodes?.some((n) => !FIXED_TYPES.has(n.t)));
}

function validFxSource(port: string, fxIds: Set<string>): boolean {
  return isExpression(port) || port.startsWith("fxin.") || fxIds.has(owner(port));
}

function mapInputEndpoint(src: string, inNodeId: string | null): string | null {
  if (src === "fxin.Stereo" || src === "fxin.Mono") return src;
  if (src === "kit.Pair") return "fxin.Stereo";
  if (src === "kit.Mono") return "fxin.Mono";
  if (!inNodeId) return null;
  if (src === inNodeId + ".Stereo") return "fxin.Stereo";
  if (src === inNodeId + ".Mono") return "fxin.Mono";
  return null;
}

function mapOutputEndpoint(dst: string, outNodeId: string | null): boolean {
  if (dst === "fxout.In" || dst === "strips.Main") return true;
  return Boolean(outNodeId && dst === outNodeId + ".In");
}

function filterModsForFx(mods: Mapping[], fxIds: Set<string>): Mapping[] {
  return mods
    .filter((m) => fxIds.has(owner(m.dest)) && validFxSource(m.src, fxIds))
    .map((m) => (m.via && !validFxSource(m.via, fxIds) ? { ...m, via: "" } : structuredClone(m)));
}

function filterLanesForFx(lanes: Lane[][], fxIds: Set<string>): Lane[][] {
  return [0, 1].map((idx) =>
    (lanes?.[idx] ?? []).filter((l) => fxIds.has(owner(l.dest))).map((l) => structuredClone(l))
  );
}

function remapToFxTerminals(
  wires: Wire[],
  fxIds: Set<string>,
  inNodeId: string | null,
  outNodeId: string | null,
  hasNodes: boolean
): Wire[] {
  const out: Wire[] = [];
  let hasTerminal = false;
  for (const [rawSrc, rawDst] of wires) {
    const src = mapInputEndpoint(rawSrc, inNodeId) ?? rawSrc;
    if (!validFxSource(src, fxIds)) continue;
    if (mapOutputEndpoint(rawDst, outNodeId)) {
      if (!hasNodes && src.startsWith("fxin.")) continue;
      if (!hasTerminal) {
        out.push([src, "fxout.In"]);
        hasTerminal = true;
      }
      continue;
    }
    if (fxIds.has(owner(rawDst))) out.push([src, rawDst]);
  }
  return out;
}

function resolveFxInputTerminal(raw: Patch, inNode?: ModuleNode): ModuleNode | undefined {
  return (
    inNode ?? findTypeNode(raw, "fxin") ?? findTypeNode(raw, "sendin") ?? findTypeNode(raw, "kit")
  );
}

function resolveFxOutputTerminal(raw: Patch, outNode?: ModuleNode): ModuleNode | undefined {
  return (
    outNode ??
    findTypeNode(raw, "fxout") ??
    findTypeNode(raw, "sendout") ??
    findTypeNode(raw, "strips")
  );
}

function buildFxTerminals(
  srcTerm: ModuleNode | undefined,
  dstTerm: ModuleNode | undefined
): [ModuleNode, ModuleNode] {
  const fxIn = make("fxin", "fxin");
  const fxOut = make("fxout", "fxout");
  if (Number.isInteger(srcTerm?.rackSlot)) fxIn.rackSlot = srcTerm!.rackSlot;
  if (Number.isInteger(dstTerm?.rackSlot)) fxOut.rackSlot = dstTerm!.rackSlot;
  return [fxIn, fxOut];
}

function cloneEffectNodes(nodes: ModuleNode[]): ModuleNode[] {
  return nodes
    .filter((n) => !FIXED_TYPES.has(n.t))
    .map((n) => {
      const copy = structuredClone(n);
      delete copy.section;
      return copy;
    });
}

function buildNormalizedFxPatch(
  raw: Patch,
  fxIn: ModuleNode,
  fxNodes: ModuleNode[],
  fxOut: ModuleNode,
  wires: Wire[],
  fxIds: Set<string>
): Patch {
  const name = raw.name || "Effect";
  const patch: Patch = {
    name,
    label: raw.label || name,
    nodes: [fxIn, ...fxNodes, fxOut],
    wires,
    mods: filterModsForFx(raw.mods ?? [], fxIds),
    lanes: filterLanesForFx(raw.lanes ?? [[], []], fxIds),
    groups: structuredClone(raw.groups ?? []),
    settings: { ...voiceDefaults, ...(raw.settings ?? {}), voices: 1 },
    generator: {},
  };
  if (Array.isArray(raw.locks)) {
    patch.locks = raw.locks.filter((k: string) => fxIds.has(owner(k)));
    if (raw.lockInit !== undefined) patch.lockInit = raw.lockInit;
  }
  return patch;
}

export function normalizeEffectRack(raw: Patch, inNode?: ModuleNode, outNode?: ModuleNode): Patch {
  const fxNodes = cloneEffectNodes(raw.nodes);
  const fxIds = new Set(fxNodes.map((n) => n.id));
  const srcTerm = resolveFxInputTerminal(raw, inNode);
  const dstTerm = resolveFxOutputTerminal(raw, outNode);
  const [fxIn, fxOut] = buildFxTerminals(srcTerm, dstTerm);
  const wires = remapToFxTerminals(
    raw.wires ?? [],
    fxIds,
    srcTerm?.id ?? null,
    dstTerm?.id ?? null,
    fxNodes.length > 0
  );
  return buildNormalizedFxPatch(raw, fxIn, fxNodes, fxOut, wires, fxIds);
}

export function extractSendEffect(g: Patch, bus: SendBus, name?: string): Patch {
  if (!sends(g).includes(bus)) return emptyEffectRack(name ?? "Send " + bus);
  const sendIn = boundary(g, bus, "sendin");
  const sendOut = boundary(g, bus, "sendout");
  const sectionNodes = g.nodes.filter((n) => n.section === bus);
  const title = name ?? "Send " + bus;
  return normalizeEffectRack(
    {
      name: title,
      label: title,
      nodes: sectionNodes,
      wires: g.wires,
      mods: g.mods,
      lanes: g.lanes,
      groups: [],
      settings: { ...voiceDefaults, voices: 1 },
      locks: g.locks,
      lockInit: g.lockInit,
    },
    sendIn,
    sendOut
  );
}

export function extractKitBusEffect(
  kit: Record<string, unknown> | undefined,
  name?: string
): Patch {
  const busPatch = kit?.bus as Patch | undefined;
  if (!busPatch) return emptyEffectRack(name ?? "Kit bus");
  const normalized = normalizeEffectRack(busPatch);
  if (name) normalized.name = normalized.label = name;
  return normalized;
}

export function extractEffectRack(g: Session, target: EffectTarget, name?: string): Patch {
  if (target.kind === "kitBus") return extractKitBusEffect(g.kit, name);
  return extractSendEffect(g, target.bus, name);
}

function clearSendEffects(g: Session, bus: SendBus, sendOutId: string): void {
  const oldFxIds = new Set(
    g.nodes.filter((n) => n.section === bus && !FIXED_TYPES.has(n.t)).map((n) => n.id)
  );
  g.nodes = g.nodes.filter((n) => !oldFxIds.has(n.id));
  g.wires = g.wires.filter(
    ([a, b]) => !oldFxIds.has(owner(a)) && !oldFxIds.has(owner(b)) && b !== sendOutId + ".In"
  );
  g.mods = g.mods.filter((m) => !oldFxIds.has(owner(m.src)) && !oldFxIds.has(owner(m.dest)));
  for (const list of g.lanes) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (oldFxIds.has(owner(list[i].dest))) list.splice(i, 1);
    }
  }
  if (Array.isArray(g.locks)) {
    g.locks = g.locks.filter((k: string) => !oldFxIds.has(owner(k)));
  }
}

function mapFxSourceToSend(src: string, sendInId: string): string {
  if (src === "fxin.Stereo") return sendInId + ".Stereo";
  if (src === "fxin.Mono") return sendInId + ".Mono";
  return src;
}

function mapFxSourceToKit(src: string): string {
  if (src === "fxin.Stereo") return "kit.Pair";
  if (src === "fxin.Mono") return "kit.Mono";
  return src;
}

function mountIntoSend(g: Session, bus: SendBus, clean: Patch): void {
  if (!sends(g).includes(bus)) addSend(g, 0, "empty", bus);
  const sendIn = boundary(g, bus, "sendin");
  const sendOut = boundary(g, bus, "sendout");
  clearSendEffects(g, bus, sendOut.id);

  const copy = structuredClone(clean);
  const taken = new Set(sessionNames(g));
  const clashing = copy.nodes.filter((n) => !FIXED_TYPES.has(n.t) && taken.has(n.id));
  const allocate = nameAllocator([...taken, ...copy.nodes.map((n) => n.id)]);
  renameModules(copy, new Map(clashing.map((n) => [n.id, allocate(n.t)])));
  const fxIn = findTypeNode(copy, "fxin");
  const fxOut = findTypeNode(copy, "fxout");
  if (Number.isInteger(fxIn?.rackSlot)) sendIn.rackSlot = fxIn!.rackSlot;
  if (Number.isInteger(fxOut?.rackSlot)) sendOut.rackSlot = fxOut!.rackSlot;

  const newNodes = copy.nodes.filter((n) => !FIXED_TYPES.has(n.t));
  for (const n of newNodes) n.section = bus;
  const newWires: Wire[] = copy.wires.map(([src, dst]) => [
    mapFxSourceToSend(src, sendIn.id),
    dst === "fxout.In" ? sendOut.id + ".In" : dst,
  ]);
  g.nodes.push(...newNodes);
  g.wires.push(...newWires);
  g.mods.push(...copy.mods);
  g.lanes[0].push(...copy.lanes[0]);
  g.lanes[1].push(...copy.lanes[1]);
  if (copy.locks?.length) {
    g.locks ??= [];
    g.locks.push(...copy.locks);
  }
}

function mountIntoKitBus(g: Session, clean: Patch): void {
  ensureKit(g);
  const bus = padPatch("sum");
  bus.name = bus.label = clean.name || "Kit bus";
  const newNodes = clean.nodes.filter((n) => !FIXED_TYPES.has(n.t)).map((n) => structuredClone(n));
  if (newNodes.length > 0 || clean.wires.length > 0) {
    const baseWires = bus.wires.filter(([a, b]) => !(a === "kit.Pair" && b === "strips.Main"));
    const fxWires = clean.wires.map(([src, dst]): Wire => [
      mapFxSourceToKit(src),
      dst === "fxout.In" ? "strips.Main" : dst,
    ]);
    bus.wires = [...baseWires, ...fxWires];
  }
  bus.nodes.push(...newNodes);
  bus.mods = structuredClone(clean.mods);
  bus.lanes = structuredClone(clean.lanes);
  bus.groups = structuredClone(clean.groups ?? []);
  if (clean.locks) bus.locks = structuredClone(clean.locks);
  g.kit.bus = bus;
  ensureKit(g);
}

export function replaceEffectRack(g: Session, target: EffectTarget, incoming: Patch): void {
  const clean = normalizeEffectRack(incoming);
  validate(clean);
  if (target.kind === "kitBus") {
    mountIntoKitBus(g, clean);
    return;
  }
  mountIntoSend(g, target.bus, clean);
}

export function fxNameOf(g: Session, fxTarget?: EffectTarget | null): string {
  if (isPureEffectRack(g)) return trimLabel(g.name, "Untitled effect");
  const target = fxTarget ?? defaultEffectTarget(g);
  if (target.kind === "kitBus") return trimLabel(g.kit?.bus?.name, "Kit bus");
  return formatEffectTarget(target);
}

export function buildFxDocument(
  g: Session,
  name?: string,
  fxTarget: EffectTarget | null = null
): Record<string, unknown> {
  const resolvedFx = isPureEffectRack(g)
    ? normalizeEffectRack(g)
    : extractEffectRack(g, fxTarget ?? defaultEffectTarget(g), name);
  const resolvedName = trimLabel(name, fxNameOf(g, fxTarget));
  resolvedFx.name = resolvedFx.label = resolvedName;
  return structuredClone({ voltaflora: 1, kind: "fx", name: resolvedName, fx: resolvedFx });
}

function collectSendEffects(patch: Patch | undefined, prefix: string): Patch[] {
  if (!patch || !Array.isArray(patch.nodes)) return [];
  const activeBuses = sends(patch);
  const out: Patch[] = [];
  for (const bus of SEND_BUSES) {
    if (!activeBuses.includes(bus)) continue;
    const fx = extractSendEffect(patch, bus, prefix + " · Send " + bus);
    if (hasEffectModules(fx)) out.push(fx);
  }
  return out;
}

function resolveDocTitle(d: Record<string, unknown>): string {
  return typeof d.name === "string" && d.name ? d.name : "Session";
}

function collectKitBusEffects(d: Record<string, unknown>, title: string): Patch[] {
  if (d.kind !== "kit" && d.kind !== "project") return [];
  const kit = d.kit as Record<string, unknown> | undefined;
  const busPatch = kit?.bus as Patch | undefined;
  if (!kit || !hasEffectModules(busPatch)) return [];
  return [extractKitBusEffect(kit, busPatch?.name || title + " · Bus")];
}

export function extractEffectsFromDocument(d: Record<string, unknown>): Patch[] {
  if (!d || typeof d !== "object") return [];
  if (d.kind === "fx" && d.fx) return [normalizeEffectRack(d.fx as Patch)];
  const title = resolveDocTitle(d);
  const sendFx =
    d.kind === "project" ? collectSendEffects(d.patch as Patch | undefined, title) : [];
  return [...sendFx, ...collectKitBusEffects(d, title)];
}

export function sliceFxFromDocument(d: Record<string, unknown>, slot = 0): Record<string, unknown> {
  const list = extractEffectsFromDocument(d);
  if (!list.length) throw Error("This file contains no effect.");
  const chosen = list[Math.max(0, Math.min(slot, list.length - 1))];
  return { voltaflora: 1, kind: "fx", name: chosen.name, fx: chosen };
}

export function applyFxDocument(
  g: Session,
  d: { name: string; fx?: Patch },
  bank: string,
  alternate: Patch | null,
  fxTarget: EffectTarget | null,
  preflightFn: (session: Session) => void
): {
  g: Session;
  bank: string;
  alternate: Patch | null;
  padIndex?: number;
  instrumentIndex?: number;
  fxTarget: EffectTarget;
} {
  if (!d.fx || typeof d.fx !== "object") throw Error("Missing effect data");
  const dest = fxTarget ?? defaultEffectTarget(g);
  replaceEffectRack(g, dest, { ...d.fx, name: d.name });
  preflightFn(g);
  return { g, bank, alternate, fxTarget: dest };
}
