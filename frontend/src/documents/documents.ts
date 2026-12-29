import type { Session, Patch, ModuleNode } from "../engine/model";
import { migrateSources } from "./migration";
import { upgradeDocumentNames, upgradePatch } from "./nameUpgrade";
import { ensureKit } from "../library/kit";
// Persist only owned fields. The audio engine still receives one compiled
// session, but no patch file can replace a note, pad or transport field.
import { sketch } from "../library/sketch";
import { instrumentAt, syncConsoleChannels } from "../library/multiInstrument";
import {
  applyFxDocument,
  buildFxDocument,
  type EffectTarget,
  extractEffectsFromDocument,
  fxNameOf,
  sliceFxFromDocument,
} from "../library/effectRack";

export { extractEffectsFromDocument };
import {
  applyProjectInstruments,
  applyPureSlotDocument,
  applyRowDocument,
  isPureInstoutPatch,
  serializeExtraInstruments,
  shouldReplacePureSlot,
  syncExtraSketchTracks,
  validatePureAlternate,
} from "./multiDocuments";
import { defaults, Ensemble } from "../engine/ensemble";
import { checkProject } from "./validation";
import { anchorAutomation } from "../sequencing/automation";
import { attachValidatedRig, serializeRigField, validateDocumentRig } from "../rig/model";

export const labels: Record<string, string> = {
  patch: "Patch",
  fx: "Effect",
  kit: "Kit",
  sketch: "Sequence",
  notes: "Notes",
  drums: "Drums",
  project: "Project",
};
export const fields: Record<string, string[]> = {
  patch: [
    "name",
    "from",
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
  notes: ["notesName", "key", "patterns", "gen", "clip", "offset", "repeats"],
  drums: ["drumsName", "drums", "drumPatterns"],
  sketch: ["sketchName", "bpm", "swing", "loops"],
  time: ["bars", "meter"],
};
const pick = (g: any, keys: any) =>
  Object.fromEntries(keys.filter((k: any) => g[k] !== undefined).map((k: any) => [k, g[k]]));
const cleanName = (name: string, other: any) =>
  typeof name === "string" && name.trim() ? name.trim().slice(0, 96) : other;
export function nameOf(g: Session, kind: string, fxTarget?: EffectTarget | null) {
  if (kind === "fx") return fxNameOf(g, fxTarget);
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
  const out: Record<string, unknown> = {
    ...pick(g, [...fields.sketch, ...fields.time, "loop"]),
    notes: piece(g, "notes"),
    drums: piece(g, "drums"),
    scratch: g.notes[1],
  };
  if (Array.isArray(g.layers) && g.layers.length > 0) {
    out.tracks = g.layers.map((tr: Session) => piece(tr, "notes"));
  }
  return out;
}
function targetForKind(g: Session, kind: string, instrumentIndex: number): Session {
  if ((kind === "notes" || kind === "patch") && instrumentIndex > 0) {
    return instrumentAt(g, instrumentIndex);
  }
  return g;
}
export function documentOf(
  g: Session,
  kind: string,
  name?: string,
  alternate: Patch | null = null,
  bank = "A",
  instrumentIndex = 0,
  fxTarget: EffectTarget | null = null
) {
  if (kind === "kit" && !g.kit) {
    g = { ...g };
    ensureKit(g);
  }
  if (!Object.hasOwn(labels, kind)) throw Error("Unknown document type");
  if (kind === "fx") return buildFxDocument(g, name, fxTarget);
  const targetSource = targetForKind(g, kind, instrumentIndex);
  const resolvedName = name ?? nameOf(targetSource, kind);
  const d: Record<string, any> = { voltaflora: 1, kind, name: resolvedName };
  if (kind === "project") {
    if (g.kit) d.kit = piece(g, "kit");
    d.volume = g.volume;
    d.patch = piece(g, "patch");
    d.sketch = piece(g, "sketch");
    d.bank = bank;
    if (alternate) d.alternate = piece(alternate, "patch");
    if (Array.isArray(g.layers) && g.layers.length > 0) {
      d.instruments = serializeExtraInstruments(g.layers, piece);
    }
    serializeRigField(d, g.rig);
  } else {
    d[kind] = piece(targetSource, kind);
    if (kind === "notes" || kind === "drums") Object.assign(d, pick(g, fields.time));
    d[kind][nameKey(kind)] = resolvedName;
  }
  return structuredClone(d);
}
export function partOf(d: any, kind: string, instrumentIndex = 0) {
  if (kind === d.kind) return d;
  if (kind === "fx") return sliceFxFromDocument(d, instrumentIndex);
  if (kind === "kit" && d.kit) return { voltaflora: 1, kind, name: d.kit.kitName, kit: d.kit };
  if (kind === "patch" && d.kind === "project") {
    const chosen =
      (instrumentIndex > 0 ? d.instruments?.[instrumentIndex - 1]?.patch : null) || d.patch;
    return { voltaflora: 1, kind, name: chosen.name, patch: chosen };
  }
  if (kind === "sketch" && d.kind === "project")
    return { voltaflora: 1, kind, name: d.sketch.sketchName || d.name, sketch: d.sketch };
  if ((kind === "notes" || kind === "drums") && d.sketch) {
    const s = d.sketch;
    const payload =
      (kind === "notes" && instrumentIndex > 0 ? s.tracks?.[instrumentIndex - 1] : null) || s[kind];
    return {
      voltaflora: 1,
      kind,
      name: payload[nameKey(kind)] || s.sketchName || d.name,
      [kind]: payload,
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
  const validTargets = new Set([g.track, ...(g.layers ?? []).map((l) => l.track)]);
  if (g.drums.some((d) => d?.target && !validTargets.has(d.target)))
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
  upgradePatch(g);
  sketch(g);
  if (!g.generator) {
    g.generator = {};
    if (g.nodes.some((n: ModuleNode) => n.id === "quant")) g.generator.pitch = "quant.Pitch";
    if (g.nodes.some((n: ModuleNode) => n.id === "eu")) g.generator.gate = "eu.Gate";
  }
  preflight(g);
  if (g.comparison) {
    migrateSources(g.comparison);
    upgradePatch(g.comparison);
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
  validateDocumentRig(d);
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
  if (Array.isArray(s.tracks) || (g.layers?.length ?? 0) > 0) {
    syncExtraSketchTracks(g, s.tracks, applyNotes);
  }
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
export function prepare(
  current: any,
  input: any,
  alternate: Patch | null = null,
  bank = "A",
  padIndex: number | null = null,
  instrumentIndex: number | null = null,
  fxTarget: EffectTarget | null = null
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
  upgradeDocumentNames(d);
  const g = k === "project" ? { notes: [[], []], volume: d.volume } : structuredClone(current);
  if (k === "fx") return applyFxDocument(g, d, bank, alternate, fxTarget, preflight);
  // A pad load must validate against that pad in its kit, never against Main.
  if (padIndex !== null) {
    if (k !== "patch" || !Number.isInteger(padIndex) || !g.kit?.pads?.[padIndex])
      throw Error("The selected pad is unavailable.");
    g.kit.pads[padIndex].patch = { ...d.patch, name: d.name };
    delete g.kit.pads[padIndex].patch.from;
    preflight(g);
    return { g, bank, alternate, padIndex };
  }
  if (k === "patch" && shouldReplacePureSlot(g, d.patch, instrumentIndex)) {
    return applyPureSlotDocument(g, d, bank, alternate, instrumentIndex, preflight);
  }
  if (k === "project" || k === "patch") bindRack(g, d.patch);
  if (k === "project") applyProjectInstruments(g, d.instruments);
  if (k === "sketch") anchorAutomation(g);
  if (k === "project" || k === "sketch") applySketch(g, d.sketch);
  if (k === "notes" || k === "drums") {
    applyRowDocument(g, d, instrumentIndex ?? 0, applyNotes, (sess, dr) =>
      replace(sess, "drums", dr)
    );
  }
  if (k === "kit" || (k === "project" && d.kit)) g.kit = d.kit;
  if (k === "kit") g.kit.kitName = d.name;
  else if (k !== "notes" && k !== "drums") g[nameKey(k)] = d.name;
  if (k === "project") {
    bank = d.bank === "B" ? "B" : "A";
    alternate = null;
    if (d.alternate) {
      if (isPureInstoutPatch(d.alternate)) {
        alternate = validatePureAlternate(d.alternate);
      } else {
        const other = structuredClone(g);
        bindRack(other, d.alternate);
        other.layers = structuredClone(g.layers ?? []);
        syncConsoleChannels(other);
        preflight(other);
        alternate = patchOf(other);
      }
    }
    attachValidatedRig(g, d.rig);
  }
  preflight(g);
  return k === "notes" && instrumentIndex !== null
    ? { g, bank, alternate, instrumentIndex }
    : { g, bank, alternate };
}
