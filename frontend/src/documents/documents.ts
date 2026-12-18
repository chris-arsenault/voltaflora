import type { Session, Patch, ModuleNode } from "../engine/model";
import { migrateSources } from "./migration";
import { ensureKit } from "../library/kit";
// Persist only owned fields. The audio engine still receives one compiled
// session, but no patch file can replace a note, pad or transport field.
import { sketch } from "../library/sketch";
import { defaults, Ensemble } from "../engine/ensemble";
import { checkProject } from "./validation";
import { resizeSong } from "../sequencing/patterns";

export const labels: Record<string, string> = {
  patch: "Patch",
  kit: "Kit",
  sketch: "Sequence",
  notes: "Notes",
  drums: "Drums",
  project: "Project",
};
export const fields: Record<string, string[]> = {
  patch: [
    "name",
    "label",
    "track",
    "nodes",
    "wires",
    "mods",
    "lanes",
    "groups",
    "settings",
    "generator",
    "generators",
    "chord",
    "locks",
    "lockInit",
    "limits",
    "distribution",
    "variations",
    "level",
    "send",
    "pan",
    "sendB",
    "duck",
    "insert",
    "fx",
    "masterFX",
    "modPort",
    "effectTarget",
    "effect",
    "muted",
    "solo",
  ],
  notes: ["notesName", "patterns", "gen", "clip", "offset", "repeats"],
  drums: ["drumsName", "drums", "drumPatterns"],
  sketch: ["sketchName", "bpm", "swing", "loops"],
  time: ["bars", "meter"],
};
const pick = (g: any, keys: any) =>
  Object.fromEntries(keys.filter((k: any) => g[k] !== undefined).map((k: any) => [k, g[k]]));
const cleanName = (name: string, other: any) =>
  typeof name === "string" && name.trim() ? name.trim().slice(0, 96) : other;
export function nameOf(g: Session, kind: string) {
  const seed = g.sketchName || "Untitled sequence";
  return cleanName(
    {
      kit: g.kit?.kitName,
      patch: g.name,
      sketch: g.sketchName,
      notes: g.notesName,
      drums: g.drumsName,
      project: g.projectName,
    }[kind],
    kind === "project"
      ? "Untitled project"
      : kind === "notes" || kind === "drums"
        ? seed + " · " + labels[kind]
        : seed
  );
}
export const nameKey = (k: any) => (k === "patch" ? "name" : k + "Name");
export function blankRack(name = "Empty rack") {
  // Text format defaults are independent of the selected factory sound.
  return sketch({
    name,
    label: name,
    track: "main",
    settings: { ...defaults },
    nodes: [],
    wires: [],
    mods: [],
    groups: [],
    generator: {},
    lanes: [[], []],
    volume: 0.64,
    bpm: 120,
    bars: 1,
    meter: [4, 4],
    clip: true,
    notes: [[], []],
    drums: [0, 1, 2].map((sound) => ({ sound, division: "1/16", hits: [] })),
  });
}
export function patchOf(g: any): Patch {
  return structuredClone(pick(g, fields.patch)) as Patch;
}
function piece(g: any, kind: string): Record<string, any> {
  if (kind === "kit") return { ...g.kit };
  if (kind === "patch") return pick(g, fields.patch);
  if (kind === "notes")
    return { ...pick(g, fields.notes), ...(g.patterns ? {} : { notes: g.notes[0] }) };
  if (kind === "drums") return pick(g, fields.drums);
  return {
    ...pick(g, [...fields.sketch, ...fields.time, "loop"]),
    notes: piece(g, "notes"),
    drums: piece(g, "drums"),
    scratch: g.notes[1],
  };
}
export function documentOf(
  g: Session,
  kind: string,
  name = nameOf(g, kind),
  alternate: Patch | null = null,
  bank = "A"
) {
  if (kind === "kit" && !g.kit) {
    g = { ...g };
    ensureKit(g);
  }
  if (!Object.hasOwn(labels, kind)) throw Error("Unknown document type");
  const d: Record<string, any> = { voltaflora: 1, kind, name };
  if (kind === "project") {
    if (g.kit) d.kit = piece(g, "kit");
    d.volume = g.volume;
    d.patch = piece(g, "patch");
    d.sketch = piece(g, "sketch");
    d.bank = bank;
    if (alternate) d.alternate = piece(alternate, "patch");
  } else {
    d[kind] = piece(g, kind);
    if (kind === "notes" || kind === "drums") Object.assign(d, pick(g, fields.time));
    d[kind][nameKey(kind)] = name;
  }
  return structuredClone(d);
}
export function partOf(d: any, kind: string) {
  if (kind === d.kind) return d;
  if (kind === "kit" && d.kit) return { voltaflora: 1, kind, name: d.kit.kitName, kit: d.kit };
  if (kind === "patch" && d.kind === "project")
    return { voltaflora: 1, kind, name: d.patch.name, patch: d.patch };
  if (kind === "sketch" && d.kind === "project")
    return { voltaflora: 1, kind, name: d.sketch.sketchName || d.name, sketch: d.sketch };
  if ((kind === "notes" || kind === "drums") && d.sketch) {
    const s = d.sketch;
    return {
      voltaflora: 1,
      kind,
      name: s[kind][nameKey(kind)] || s.sketchName || d.name,
      [kind]: s[kind],
      bars: s.bars,
      meter: s.meter,
    };
  }
  throw Error("This file contains no " + labels[kind].toLowerCase() + ".");
}
export function parseJSON(text: string) {
  return JSON.parse(text, (k, v) => {
    if (["__proto__", "prototype", "constructor"].includes(k)) throw Error("Invalid field " + k);
    return v;
  });
}
function preflight(g: Session) {
  if (
    !Array.isArray(g.nodes) ||
    !Array.isArray(g.notes) ||
    !Array.isArray(g.drums) ||
    !Array.isArray(g.lanes) ||
    !Array.isArray(g.groups)
  )
    throw Error("Incomplete project");
  if (typeof g.clip !== "boolean" || g.track !== "main") throw Error("Invalid playback source");
  for (const k of ["projectName", "sketchName", "notesName", "drumsName"])
    if (g[k] != null && typeof g[k] !== "string") throw Error("Invalid " + k);
  if (g.drums.some((d) => d?.target && d.target !== g.track))
    throw Error("Unknown drum routing target");
  if (g.loops && !Array.isArray(g.loops)) throw Error("Invalid scratchpad loops");
  if (g.kit) {
    const kit = g.kit;
    if (
      typeof kit.kitName !== "string" ||
      !Array.isArray(kit.pads) ||
      !kit.pads.length ||
      kit.pads.length > 32
    )
      throw Error("Invalid kit");
    const check = (p: any) => {
      const local = blankRack();
      bindRack(local, p);
      checkProject(local);
      return patchOf(local);
    };
    kit.bus = check(kit.bus);
    for (const pad of kit.pads) {
      for (const [key, min, max] of [
        ["level", 0, 2],
        ["pan", -1, 1],
        ["gate", 1, 4000],
        ["choke", 0, 16],
      ]) {
        const n = pad[key];
        if (!Number.isFinite(n) || n < min || n > max || (key === "choke" && !Number.isInteger(n)))
          throw Error("Invalid pad " + key);
      }
      pad.patch = check(pad.patch);
    }
    ensureKit(g);
  }
  checkProject(g);
  new Ensemble(44100).set(g);
  return g;
}
export function fromLegacy(raw: any) {
  const g = structuredClone(raw);
  if (!g.nodes || !g.notes || !g.drums) throw Error("Expected a Voltaflora document.");
  migrateSources(g);
  sketch(g);
  if (!g.generator) {
    g.generator = {};
    if (g.nodes.some((n: ModuleNode) => n.id === "quant")) g.generator.pitch = "quant.Pitch";
    if (g.nodes.some((n: ModuleNode) => n.id === "eu")) g.generator.gate = "eu.Gate";
  }
  preflight(g);
  if (g.comparison) {
    migrateSources(g.comparison);
    sketch(g.comparison);
    preflight(g.comparison);
  }
  return documentOf(g, "project", g.name, g.comparison, g.compareBank);
}
export function decodeJSON(text: string) {
  const d = parseJSON(text);
  if (!d?.voltaflora) return fromLegacy(d);
  if (
    d.voltaflora !== 1 ||
    !Object.hasOwn(labels, d.kind) ||
    typeof d.name !== "string" ||
    (d.kind === "project" ? !d.patch || !d.sketch : !d[d.kind])
  )
    throw Error("Unsupported Voltaflora file");
  return d;
}
function replace(g: any, k: any, payload: any) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw Error("Missing " + k + " data");
  for (const key of fields[k]) delete g[key];
  Object.assign(g, pick(payload, fields[k]));
}
function applyNotes(g: Session, n: any) {
  replace(g, "notes", n);
  if (!g.patterns && !Array.isArray(n.notes)) throw Error("Missing piano roll");
  g.notes[0] = g.patterns ? [] : n.notes;
}
function applySketch(g: Session, s: any) {
  replace(g, "sketch", s);
  replace(g, "time", s);
  if (s.loop) g.loop = s.loop;
  else delete g.loop;
  applyNotes(g, s.notes);
  replace(g, "drums", s.drums);
  g.notes[1] = s.scratch ?? [];
}
function bindRack(g: Session, p: any) {
  replace(g, "patch", p);
  migrateSources(g);
  g.layers = [];
  g.format = 12;
  if (!g.nodes || !g.wires || !g.mods || !g.settings || !g.lanes)
    throw Error("Incomplete instrument patch");
}
// Validate the complete proposed session off to the side. No live objects are
// mutated while previewing an import or diagnosing a bad socket.
import { anchorAutomation } from "../sequencing/automation";
export function prepare(
  current: any,
  input: any,
  alternate: Patch | null = null,
  bank = "A",
  padIndex: number | null = null
) {
  const d = structuredClone(input),
    k = d.kind;
  if (
    d.voltaflora !== 1 ||
    !Object.hasOwn(labels, k) ||
    typeof d.name !== "string" ||
    !d.name.trim()
  )
    throw Error("Invalid document header");
  if (k === "project" && d.bank !== undefined && !["A", "B"].includes(d.bank))
    throw Error("Invalid active bank");
  const g = k === "project" ? { notes: [[], []], volume: d.volume } : structuredClone(current);
  // A pad load must validate against that pad in its kit, never against Main.
  if (padIndex !== null) {
    if (k !== "patch" || !Number.isInteger(padIndex) || !g.kit?.pads?.[padIndex])
      throw Error("The selected pad is unavailable.");
    g.kit.pads[padIndex].patch = { ...d.patch, name: d.name };
    preflight(g);
    return { g, bank, alternate, padIndex };
  }
  if (k === "project" || k === "patch") bindRack(g, d.patch);
  if (k === "sketch") anchorAutomation(g);
  if (k === "project" || k === "sketch") applySketch(g, d.sketch);
  if (k === "notes" || k === "drums") {
    if (!Number.isInteger(d.bars) || d.bars < 1 || d.bars > 16) throw Error("Invalid bar count");
    const bars = Math.max(d.bars, g.bars);
    if (k === "notes") applyNotes(g, d.notes);
    else replace(g, "drums", d.drums);
    // Row files keep the destination meter and never shorten the other row.
    if (
      g.patterns &&
      (!Array.isArray(g.patterns.order) ||
        g.patterns.order.length < (k === "notes" ? d.bars : g.bars))
    )
      throw Error("Invalid instrument order");
    if (
      g.drumPatterns &&
      (!Array.isArray(g.drumPatterns.order) ||
        g.drumPatterns.order.length < (k === "drums" ? d.bars : g.bars))
    )
      throw Error("Invalid drum order");
    resizeSong(g, bars);
  }
  if (k === "kit" || (k === "project" && d.kit)) g.kit = d.kit;
  if (k === "kit") g.kit.kitName = d.name;
  else g[nameKey(k)] = d.name;
  if (k === "project") {
    bank = d.bank === "B" ? "B" : "A";
    alternate = null;
    if (d.alternate) {
      const other = structuredClone(g);
      bindRack(other, d.alternate);
      preflight(other);
      alternate = patchOf(other);
    }
  }
  preflight(g);
  return { g, bank, alternate };
}
