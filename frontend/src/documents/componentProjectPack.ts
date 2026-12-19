import type { Lane, ModuleNode, Patch } from "../engine/model";
import { faderPosition } from "../engine/values";
import { owner } from "../engine/voices";
import { make } from "../modules/modules";
import { SEND_BUSES, type SendBus } from "../library/effectRack";
import { CONSOLE_TYPES, expectedSources, findTypeNode } from "../library/instrumentRack";
import { hasLocalMix, normalSend, sends } from "../library/sketch";
import { readCompositeHeader, writeCompositeHeader } from "./componentPack";
import { readStandaloneLanes, writeStandaloneLanes } from "./shareMusic";
import { readPatch, writePatch } from "./shareRack";
import { ByteReader, ByteWriter } from "./shareStream";

export interface ProjectSlotMeta {
  name: string;
  label?: string;
  bank: "A" | "B";
  hasAlt: boolean;
  altName?: string;
  muted: boolean;
  solo: boolean;
}

export interface ProjectSendMeta {
  bus: SendBus;
  vol: number;
  pan: number;
  hasFxRef: boolean;
}

export interface ProjectStripMeta {
  vol: number;
  pan: number;
  sends: Record<string, number>;
}

export interface ProjectCompositeHeader {
  volume: number;
  slots: ProjectSlotMeta[];
  strips: ProjectStripMeta[];
  sends: ProjectSendMeta[];
  sketchName: string;
  hasKit: boolean;
  kitName?: string;
  consoleLanes: [Lane[], Lane[]];
  customConsole?: Patch;
}

function shouldKeepCustomConsoleNode(n: ModuleNode, nonNormalBuses: Set<SendBus>): boolean {
  if (CONSOLE_TYPES.has(n.t)) return true;
  return Boolean(n.section && nonNormalBuses.has(n.section as SendBus));
}

function filterCustomConsoleLanes(
  lanes: Lane[] | undefined,
  keptIds: Set<string>,
  pureConsoleIds: Set<string>
): Lane[] {
  return (lanes ?? []).filter((l) => {
    const id = owner(l.dest);
    return keptIds.has(id) && !pureConsoleIds.has(id);
  });
}

function isStandardConsole(
  mainPatch: Patch,
  pureConsoleIds: Set<string>,
  nonNormalBuses: Set<SendBus>
): boolean {
  if (hasLocalMix(mainPatch) || nonNormalBuses.size > 0) return false;
  const mods = mainPatch.mods ?? [];
  return !mods.some((m) => pureConsoleIds.has(owner(m.dest)));
}

export function extractCustomConsoleIfNeeded(
  mainPatch: Patch,
  instCount: number
): Patch | undefined {
  if (!findTypeNode(mainPatch, "summer")) return undefined;
  const activeBuses = sends(mainPatch) as SendBus[];
  const pureConsoleIds = new Set(
    mainPatch.nodes.filter((n) => CONSOLE_TYPES.has(n.t)).map((n) => n.id)
  );
  const nonNormalBuses = new Set(activeBuses.filter((b) => !normalSend(mainPatch, b)));
  if (isStandardConsole(mainPatch, pureConsoleIds, nonNormalBuses)) return undefined;

  const keptNodes = mainPatch.nodes
    .filter((n) => shouldKeepCustomConsoleNode(n, nonNormalBuses))
    .map((n) => structuredClone(n));
  const keptIds = new Set(keptNodes.map((n) => n.id));
  const wires = mainPatch.wires ?? [];
  const mods = mainPatch.mods ?? [];
  const keptWires = wires.filter(([a, b]) => keptIds.has(owner(a)) && keptIds.has(owner(b)));
  const keptMods = mods.filter((m) => keptIds.has(owner(m.dest)));
  const keptLanes: [Lane[], Lane[]] = [
    filterCustomConsoleLanes(mainPatch.lanes?.[0], keptIds, pureConsoleIds),
    filterCustomConsoleLanes(mainPatch.lanes?.[1], keptIds, pureConsoleIds),
  ];
  const stripNode = keptNodes.find((n) => n.t === "strips");
  if (stripNode && instCount > 1) stripNode.sources = expectedSources(instCount);
  return {
    name: "_console",
    nodes: keptNodes,
    wires: keptWires,
    mods: keptMods,
    lanes: keptLanes,
    groups: [],
    settings: { voices: 1 },
  };
}

function buildSlotMeta(
  patch: Patch,
  fallbackName: string,
  bank: string | undefined,
  alt: Patch | undefined
): ProjectSlotMeta {
  const name = patch.name || fallbackName;
  return {
    name,
    label: patch.label !== patch.name ? patch.label : undefined,
    bank: bank === "B" ? "B" : "A",
    hasAlt: Boolean(alt),
    altName: alt?.name,
    muted: Boolean(patch.muted),
    solo: Boolean(patch.solo),
  };
}

function buildStripsMeta(
  stripNode: ModuleNode,
  sources: string[],
  activeBuses: SendBus[]
): ProjectStripMeta[] {
  return sources.map((src) => {
    const defVol = faderPosition(src === "Drums" ? 1 : 0.86);
    const sendLevels: Record<string, number> = {};
    for (const bus of activeBuses) sendLevels[bus] = stripNode.p[src + "Send" + bus] ?? 0;
    return {
      vol: stripNode.p[src + "Vol"] ?? defVol,
      pan: stripNode.p[src + "Pan"] ?? 0.5,
      sends: sendLevels,
    };
  });
}

function extractConsoleLanes(mainPatch: Patch): [Lane[], Lane[]] {
  const consoleTargets = new Set(["strips", "summer"]);
  const lanes = mainPatch.lanes ?? [[], []];
  return [
    (lanes[0] ?? []).filter((l) => consoleTargets.has(owner(l.dest))),
    (lanes[1] ?? []).filter((l) => consoleTargets.has(owner(l.dest))),
  ];
}

function buildSendsMeta(
  summerNode: ModuleNode,
  activeBuses: SendBus[],
  sendHasFx: Record<SendBus, boolean>
): ProjectSendMeta[] {
  return activeBuses.map((bus) => ({
    bus,
    vol: summerNode.p[bus + "Vol"] ?? faderPosition(1),
    pan: summerNode.p[bus + "Pan"] ?? 0.5,
    hasFxRef: Boolean(sendHasFx[bus]),
  }));
}

export function buildProjectMixerHeader(
  doc: Record<string, unknown>,
  sendHasFx: Record<SendBus, boolean>
): ProjectCompositeHeader {
  const mainPatch = doc.patch as Patch;
  const extra =
    (doc.instruments as Array<{ patch: Patch; bank?: string; alternate?: Patch }>) ?? [];
  const instCount = 1 + extra.length;
  const slots: ProjectSlotMeta[] = [
    buildSlotMeta(
      mainPatch,
      doc.name as string,
      doc.bank as string | undefined,
      doc.alternate as Patch | undefined
    ),
    ...extra.map((item, idx) =>
      buildSlotMeta(item.patch, "Instrument " + (idx + 2), item.bank, item.alternate)
    ),
  ];

  const stripNode = findTypeNode(mainPatch, "strips") ?? make("strips");
  const summerNode = findTypeNode(mainPatch, "summer");
  const activeBuses = summerNode ? (sends(mainPatch) as SendBus[]) : [];
  const stripsMeta = buildStripsMeta(stripNode, expectedSources(instCount), activeBuses);
  const sendsMeta = buildSendsMeta(summerNode ?? make("summer"), activeBuses, sendHasFx);
  const sketch = doc.sketch as Record<string, unknown> | undefined;
  const kit = doc.kit as Record<string, unknown> | undefined;
  const sketchTitle = (sketch?.sketchName as string | undefined) ?? (doc.name as string);
  return {
    volume: (doc.volume as number | undefined) ?? 0.64,
    slots,
    strips: stripsMeta,
    sends: sendsMeta,
    sketchName: sketchTitle,
    hasKit: Boolean(kit),
    kitName: kit?.kitName as string | undefined,
    consoleLanes: extractConsoleLanes(mainPatch),
    customConsole: extractCustomConsoleIfNeeded(mainPatch, instCount),
  };
}

function writeProjectSlot(w: ByteWriter, slot: ProjectSlotMeta): void {
  const hasLabel = slot.label !== undefined && slot.label !== slot.name;
  const flags =
    Number(slot.bank === "B") |
    (Number(slot.hasAlt) * 2) |
    (Number(slot.muted) * 4) |
    (Number(slot.solo) * 8) |
    (Number(hasLabel) * 16);
  w.u8(flags);
  w.str(slot.name);
  if (hasLabel) w.str(slot.label!);
  if (slot.hasAlt) w.str(slot.altName ?? slot.name);
}

export function encodeProjectComposite(data: ProjectCompositeHeader): Uint8Array {
  const w = new ByteWriter();
  writeCompositeHeader(w, "project");
  w.norm16(data.volume);
  w.u8(data.slots.length);
  for (const slot of data.slots) writeProjectSlot(w, slot);
  let sendMask = 0;
  for (const s of data.sends) sendMask |= 1 << SEND_BUSES.indexOf(s.bus);
  w.u8(sendMask | (Number(data.hasKit) * 8) | (Number(Boolean(data.customConsole)) * 16));
  for (const st of data.strips) {
    w.norm16(st.vol);
    w.norm16(st.pan);
    for (const s of data.sends) w.norm16(st.sends[s.bus] ?? 0);
  }
  for (const s of data.sends) {
    w.norm16(s.vol);
    w.norm16(s.pan);
    w.bool(s.hasFxRef);
  }
  w.str(data.sketchName);
  if (data.hasKit) w.str(data.kitName ?? "Studio kit");
  writeStandaloneLanes(w, data.consoleLanes[0]);
  writeStandaloneLanes(w, data.consoleLanes[1]);
  if (data.customConsole) writePatch(w, data.customConsole);
  return w.finish();
}

function decodeProjectSlots(r: ByteReader, count: number): ProjectSlotMeta[] {
  const slots: ProjectSlotMeta[] = [];
  for (let i = 0; i < count; i++) {
    const flags = r.u8();
    const name = r.str(96);
    const label = flags & 16 ? r.str(96) : undefined;
    const hasAlt = (flags & 2) !== 0;
    const altName = hasAlt ? r.str(96) : undefined;
    slots.push({
      name,
      label,
      bank: flags & 1 ? "B" : "A",
      hasAlt,
      altName,
      muted: (flags & 4) !== 0,
      solo: (flags & 8) !== 0,
    });
  }
  return slots;
}

export function decodeProjectComposite(bytes: Uint8Array): ProjectCompositeHeader {
  const r = new ByteReader(bytes);
  readCompositeHeader(r, "project");
  const volume = r.norm16();
  const slotCount = r.u8();
  if (slotCount < 1 || slotCount > 4) throw Error("Invalid project instrument count");
  const slots = decodeProjectSlots(r, slotCount);
  const topFlags = r.u8();
  const activeBuses = SEND_BUSES.filter((_, idx) => (topFlags & (1 << idx)) !== 0);
  const hasKit = (topFlags & 8) !== 0;
  const hasCustom = (topFlags & 16) !== 0;
  const stripsMeta: ProjectStripMeta[] = [];
  for (let i = 0; i < slotCount + 1; i++) {
    const vol = r.norm16();
    const pan = r.norm16();
    const sendLevels: Record<string, number> = {};
    for (const bus of activeBuses) sendLevels[bus] = r.norm16();
    stripsMeta.push({ vol, pan, sends: sendLevels });
  }
  const sendsMeta: ProjectSendMeta[] = activeBuses.map((bus) => ({
    bus,
    vol: r.norm16(),
    pan: r.norm16(),
    hasFxRef: r.bool(),
  }));
  const sketchName = r.str(96);
  const kitName = hasKit ? r.str(96) : undefined;
  const consoleLanes: [Lane[], Lane[]] = [readStandaloneLanes(r), readStandaloneLanes(r)];
  const customConsole = hasCustom ? readPatch(r) : undefined;
  if (!r.done) throw Error("Trailing bytes in project composite");
  return {
    volume,
    slots,
    strips: stripsMeta,
    sends: sendsMeta,
    sketchName,
    hasKit,
    kitName,
    consoleLanes,
    customConsole,
  };
}
