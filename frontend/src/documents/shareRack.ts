import type { Lane, Mapping, ModuleNode, Patch, Wire } from "../engine/model";
import { types } from "../modules/modules";
import { signature } from "../engine/voices";
import { defaults as voiceDefaults } from "../engine/ensemble";
import { steals } from "../sequencing/sequencing";
import { padPatch } from "../library/kit";
import { ESCAPE_CODE, PAD_PRESETS } from "./shareRegistry";
import { ByteReader, ByteWriter } from "./shareStream";
import { readModuleNode, writeModuleNode } from "./shareNode";
import {
  readEffectChain,
  readLaneList,
  readMods,
  readSocket,
  readWires,
  writeEffectChain,
  writeLaneList,
  writeMods,
  writeSocket,
  writeWires,
} from "./shareEdges";

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const SETTING_WRITERS: Array<[string, (w: ByteWriter, v: unknown) => void]> = [
  ["voices", (w, v) => w.u8(v as number)],
  ["unison", (w, v) => w.u8(v as number)],
  ["detune", (w, v) => w.range16(v as number, 0, 60)],
  ["width", (w, v) => w.norm16(v as number)],
  ["phase", (w, v) => w.norm16(v as number)],
  ["glide", (w, v) => w.range16(v as number, 0, 500)],
  ["legato", (w, v) => w.bool(Boolean(v))],
  ["steal", (w, v) => w.enumOrStr(steals, v as string)],
  ["sleep", (w, v) => w.bool(Boolean(v))],
];

const SETTING_READERS: Array<[string, (r: ByteReader) => unknown]> = [
  ["voices", (r) => r.u8()],
  ["unison", (r) => r.u8()],
  ["detune", (r) => r.range16(0, 60)],
  ["width", (r) => r.norm16()],
  ["phase", (r) => r.norm16()],
  ["glide", (r) => r.range16(0, 500)],
  ["legato", (r) => r.bool()],
  ["steal", (r) => r.enumOrStr(steals)],
  ["sleep", (r) => r.bool()],
];

function writeSettings(w: ByteWriter, settings: Record<string, unknown>): void {
  let mask = 0;
  for (let i = 0; i < SETTING_WRITERS.length; i++) {
    const k = SETTING_WRITERS[i][0];
    if (settings[k] !== undefined && settings[k] !== voiceDefaults[k]) mask |= 1 << i;
  }
  w.varint(mask);
  for (let i = 0; i < SETTING_WRITERS.length; i++) {
    if (mask & (1 << i)) SETTING_WRITERS[i][1](w, settings[SETTING_WRITERS[i][0]]);
  }
}

function readSettings(r: ByteReader): Record<string, unknown> {
  const out: Record<string, unknown> = { ...voiceDefaults };
  const mask = r.varint();
  for (let i = 0; i < SETTING_READERS.length; i++) {
    if (mask & (1 << i)) out[SETTING_READERS[i][0]] = SETTING_READERS[i][1](r);
  }
  return out;
}

function defaultLocksForNodes(nodes: ModuleNode[]): string[] {
  return nodes.flatMap((n) =>
    Object.keys(n.p)
      .filter(
        (k) =>
          ["out", "summer", "strips"].includes(n.t) ||
          ["Tune", "Fine", "Octave", "Root", "Transpose"].includes(k)
      )
      .map((k) => n.id + "." + k)
  );
}

function lockInitCode(lockInit: unknown): number {
  if (lockInit === undefined) return 0;
  return lockInit ? 2 : 1;
}

function writeLocks(w: ByteWriter, patch: Patch): void {
  if (patch.locks === undefined && patch.lockInit === undefined) return w.u8(0);
  const auto = defaultLocksForNodes(patch.nodes);
  if (patch.lockInit === true && Array.isArray(patch.locks) && sameJson(patch.locks, auto)) {
    return w.u8(1);
  }
  w.u8(2);
  w.u8(lockInitCode(patch.lockInit));
  const locks = (patch.locks as string[] | undefined) ?? [];
  w.varint(locks.length);
  for (const sock of locks) writeSocket(w, patch.nodes, "params", sock);
}

function readLocks(r: ByteReader, patch: Patch): void {
  const mode = r.u8();
  if (mode === 0) return;
  if (mode === 1) {
    patch.lockInit = true;
    patch.locks = defaultLocksForNodes(patch.nodes);
    return;
  }
  if (mode !== 2) throw Error("Invalid lock encoding");
  const initFlag = r.u8();
  if (initFlag > 0) patch.lockInit = initFlag === 2;
  const count = r.varint();
  if (count > 2048) throw Error("Too many parameter locks");
  patch.locks = Array.from({ length: count }, () => readSocket(r, patch.nodes, "params"));
}

function writeGeneratorMap(w: ByteWriter, nodes: ModuleNode[], gen: Record<string, string>): void {
  const entries = Object.entries(gen).filter(([, v]) => typeof v === "string" && v.length > 0);
  w.varint(entries.length);
  for (const [k, sock] of entries) {
    w.str(k);
    writeSocket(w, nodes, "outputs", sock);
  }
}

function readGeneratorMap(r: ByteReader, nodes: ModuleNode[]): Record<string, string> {
  const count = r.varint();
  if (count > 32) throw Error("Too many generator bindings");
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const k = r.str(32);
    out[k] = readSocket(r, nodes, "outputs");
  }
  return out;
}

function writeVariationNode(
  w: ByteWriter,
  nodes: ModuleNode[],
  nodeId: string,
  params: Record<string, number>
): void {
  const nIdx = nodes.findIndex((n) => n.id === nodeId);
  if (nIdx < 0) {
    w.u8(ESCAPE_CODE);
    w.str(nodeId);
    w.value(params);
    return;
  }
  w.u8(nIdx);
  const pKeys = Object.keys(signature(nodes[nIdx], types[nodes[nIdx].t]).params);
  const entries = Object.entries(params);
  w.varint(entries.length);
  for (const [pk, pv] of entries) {
    w.enumOrStr(pKeys, pk);
    w.norm16(pv);
  }
}

function writeVariations(
  w: ByteWriter,
  nodes: ModuleNode[],
  variations: Array<Record<string, Record<string, number>>>
): void {
  w.varint(variations.length);
  for (const snap of variations) {
    const nodeEntries = Object.entries(snap);
    w.varint(nodeEntries.length);
    for (const [nodeId, params] of nodeEntries) writeVariationNode(w, nodes, nodeId, params);
  }
}

function readVariationNode(
  r: ByteReader,
  nodes: ModuleNode[],
  snap: Record<string, Record<string, number>>
): void {
  const code = r.u8();
  if (code === ESCAPE_CODE) {
    const id = r.str(64);
    snap[id] = r.value() as Record<string, number>;
    return;
  }
  const node = nodes[code];
  if (!node) throw Error("Variation references missing module");
  const pKeys = Object.keys(signature(node, types[node.t]).params);
  const pCount = r.varint();
  const map: Record<string, number> = {};
  for (let m = 0; m < pCount; m++) map[r.enumOrStr(pKeys)] = r.norm16();
  snap[node.id] = map;
}

function readVariations(
  r: ByteReader,
  nodes: ModuleNode[]
): Array<Record<string, Record<string, number>>> {
  const count = r.varint();
  if (count > 12) throw Error("Too many variations");
  const out: Array<Record<string, Record<string, number>>> = [];
  for (let i = 0; i < count; i++) {
    const nCount = r.varint();
    if (nCount > 128) throw Error("Variation exceeds module limit");
    const snap: Record<string, Record<string, number>> = {};
    for (let j = 0; j < nCount; j++) readVariationNode(r, nodes, snap);
    out.push(snap);
  }
  return out;
}

const PATCH_NUM_EXTRAS = [
  ["level", 1, false],
  ["send", 0, false],
  ["pan", 0, true],
  ["sendB", 0, false],
  ["duck", 0, false],
] as const;

const PATCH_REST_KEYS = [
  "generators",
  "chord",
  "limits",
  "distribution",
  "modPort",
  "effectTarget",
  "effect",
  "muted",
  "solo",
] as const;

function writePatchNumExtra(
  w: ByteWriter,
  val: number | undefined,
  defVal: number,
  signed: boolean
): void {
  if (val === undefined) return w.u8(0);
  if (val === defVal) return w.u8(1);
  w.u8(2);
  if (signed) w.signed16(val);
  else w.norm16(val);
}

function writePatchExtras(w: ByteWriter, patch: Patch): void {
  for (const [key, defVal, signed] of PATCH_NUM_EXTRAS) {
    writePatchNumExtra(w, patch[key] as number | undefined, defVal, signed);
  }
  for (const chainKey of ["insert", "fx", "masterFX"] as const) {
    const arr = patch[chainKey] as
      Array<{ t: string; p: Record<string, number>; uid?: string }> | undefined;
    w.bool(arr !== undefined);
    if (arr !== undefined) writeEffectChain(w, arr);
  }
  const hasVars = Array.isArray(patch.variations);
  w.bool(hasVars);
  if (hasVars) writeVariations(w, patch.nodes, patch.variations);
  const rest: Record<string, unknown> = {};
  for (const k of PATCH_REST_KEYS) {
    if (patch[k] !== undefined) rest[k] = patch[k];
  }
  const hasRest = Object.keys(rest).length > 0;
  w.bool(hasRest);
  if (hasRest) w.value(rest);
}

function readPatchExtras(r: ByteReader, patch: Patch): void {
  for (const [key, defVal, signed] of PATCH_NUM_EXTRAS) {
    const mode = r.u8();
    if (mode === 1) patch[key] = defVal;
    else if (mode === 2) patch[key] = signed ? r.signed16() : r.norm16();
  }
  for (const chainKey of ["insert", "fx", "masterFX"] as const) {
    if (r.bool()) patch[chainKey] = readEffectChain(r);
  }
  if (r.bool()) patch.variations = readVariations(r, patch.nodes);
  if (r.bool()) Object.assign(patch, r.value() as Record<string, unknown>);
}

function writeGroups(w: ByteWriter, groups: Array<Record<string, unknown>>): void {
  w.varint(groups.length);
  for (const sub of groups) {
    w.str(sub.name as string);
    const nodes = sub.nodes as ModuleNode[];
    w.varint(nodes.length);
    for (const n of nodes) writeModuleNode(w, n);
    writeWires(w, nodes, sub.wires as Wire[]);
    writeMods(w, nodes, sub.mods as Mapping[]);
  }
}

function readGroups(r: ByteReader): Array<Record<string, unknown>> {
  const count = r.varint();
  if (count > 64) throw Error("Too many module groups");
  const out: Array<Record<string, unknown>> = [];
  for (let i = 0; i < count; i++) {
    const name = r.str(96);
    const nCount = r.varint();
    if (nCount > 128) throw Error("Group exceeds module limit");
    const nodes = Array.from({ length: nCount }, () => readModuleNode(r));
    const wires = readWires(r, nodes);
    const mods = readMods(r, nodes);
    out.push({ name, nodes, wires, mods });
  }
  return out;
}

function stringMode(val: unknown, match: string): number {
  if (val === undefined) return 0;
  return val === match ? 1 : 2;
}

function readStringByMode(
  r: ByteReader,
  mode: number,
  match: string,
  maxLen: number
): string | undefined {
  if (mode === 0) return undefined;
  return mode === 1 ? match : r.str(maxLen);
}

function writePatchLanes(w: ByteWriter, patch: Patch): void {
  const pair = patch.lanes ?? [[], []];
  writeLaneList(w, patch.nodes, pair[0] ?? []);
  writeLaneList(w, patch.nodes, pair[1] ?? []);
}

export function writePatch(w: ByteWriter, patch: Patch): void {
  w.str(patch.name);
  const labelMode = stringMode(patch.label, patch.name);
  const trackMode = stringMode(patch.track, "main");
  const hasGen = patch.generator !== undefined;
  const hasGroups = Boolean(patch.groups?.length);
  w.u8(labelMode | (trackMode << 2) | (Number(hasGen) * 16) | (Number(hasGroups) * 32));
  if (labelMode === 2) w.str(patch.label as string);
  if (trackMode === 2) w.str(patch.track as string);
  writeSettings(w, (patch.settings ?? voiceDefaults) as Record<string, unknown>);
  w.varint(patch.nodes.length);
  for (const n of patch.nodes) writeModuleNode(w, n);
  writeWires(w, patch.nodes, patch.wires);
  writeMods(w, patch.nodes, patch.mods);
  writePatchLanes(w, patch);
  if (hasGen) writeGeneratorMap(w, patch.nodes, patch.generator as Record<string, string>);
  if (hasGroups) writeGroups(w, patch.groups as Array<Record<string, unknown>>);
  writeLocks(w, patch);
  writePatchExtras(w, patch);
}

export function readPatch(r: ByteReader): Patch {
  const name = r.str(96);
  const flags = r.u8();
  const label = readStringByMode(r, flags & 3, name, 96);
  const track = readStringByMode(r, (flags >>> 2) & 3, "main", 64);
  const settings = readSettings(r);
  const nodeCount = r.varint();
  if (nodeCount > 128) throw Error("Rack exceeds 128 modules");
  const nodes = Array.from({ length: nodeCount }, () => readModuleNode(r));
  const wires = readWires(r, nodes);
  const mods = readMods(r, nodes);
  const lanes: Lane[][] = [readLaneList(r, nodes), readLaneList(r, nodes)];
  const patch: Patch = { name, nodes, wires, mods, lanes, groups: [], settings };
  if (label !== undefined) patch.label = label;
  if (track !== undefined) patch.track = track;
  if (flags & 16) patch.generator = readGeneratorMap(r, nodes);
  if (flags & 32) patch.groups = readGroups(r);
  readLocks(r, patch);
  readPatchExtras(r, patch);
  return patch;
}

function matchPresetPad(patch: Patch): number {
  for (let sound = 0; sound < 8; sound++) {
    if (sameJson(patch, padPatch("sampler", sound))) return 0x10 | sound;
  }
  for (let i = 0; i < PAD_PRESETS.length; i++) {
    if (sameJson(patch, padPatch(PAD_PRESETS[i]))) return 0x20 | i;
  }
  return 0;
}

export function writeKit(w: ByteWriter, kit: Record<string, unknown>): void {
  w.str(kit.kitName as string);
  const pads = kit.pads as Array<{
    patch: Patch;
    level: number;
    pan: number;
    gate: number;
    choke: number;
  }>;
  w.varint(pads.length);
  for (const pad of pads) {
    w.range16(pad.level, 0, 2);
    w.signed16(pad.pan);
    w.varint(Math.round(pad.gate * 10));
    w.u8(pad.choke);
    const code = matchPresetPad(pad.patch);
    w.u8(code);
    if (code === 0) writePatch(w, pad.patch);
  }
  const bus = kit.bus as Patch;
  const isDefaultBus = sameJson(bus, padPatch("sum"));
  w.bool(isDefaultBus);
  if (!isDefaultBus) writePatch(w, bus);
}

export function readKit(r: ByteReader): Record<string, unknown> {
  const kitName = r.str(96);
  const padCount = r.varint();
  if (padCount < 1 || padCount > 32) throw Error("Invalid drum pad count");
  const pads = [];
  for (let i = 0; i < padCount; i++) {
    const level = r.range16(0, 2);
    const pan = r.signed16();
    const gate = r.varint() / 10;
    const choke = r.u8();
    const code = r.u8();
    let patch: Patch;
    if ((code & 0xf0) === 0x10) patch = padPatch("sampler", code & 0x0f);
    else if ((code & 0xf0) === 0x20) patch = padPatch(PAD_PRESETS[code & 0x0f]);
    else if (code === 0) patch = readPatch(r);
    else throw Error("Unknown pad preset code");
    pads.push({ patch, level, pan, gate, choke });
  }
  const isDefaultBus = r.bool();
  const bus = isDefaultBus ? padPatch("sum") : readPatch(r);
  return { kitName, pads, bus };
}
