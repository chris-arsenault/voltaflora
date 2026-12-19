import type { ModuleNode, Patch } from "../engine/model";

export const SHARE_HASH_PREFIX = "#v1.";
export const SHARE_MAGIC = 0x56; // 'V'
export const SHARE_VERSION = 1;
export const ESCAPE_CODE = 0xff;

export const DOCUMENT_KINDS = [
  "project",
  "patch",
  "kit",
  "sketch",
  "notes",
  "drums",
  "fx",
] as const;
export type ShareDocumentKind = (typeof DOCUMENT_KINDS)[number];

// Append-only v1 module type table. Never reorder or delete existing entries;
// append new modules at the end so existing #v1. links retain their indices.
export const MODULE_TYPES = [
  "additive",
  "allocator",
  "arp",
  "band",
  "bernoulli",
  "buffer",
  "busclock",
  "busin",
  "cartesian",
  "cavity",
  "chaos",
  "chordread",
  "chorus",
  "clip",
  "cmp",
  "collect",
  "complex",
  "cvselect",
  "cvseq",
  "delay",
  "distortion",
  "divider",
  "echo",
  "edge",
  "env",
  "eu",
  "event",
  "eventmap",
  "excite",
  "exciter",
  "filter",
  "fold",
  "formant",
  "freq",
  "gatereduce",
  "gateselect",
  "hold",
  "hzpitch",
  "kick",
  "kit",
  "lfo",
  "macro",
  "map",
  "membrane",
  "metal",
  "mix",
  "mseg",
  "mycelium",
  "noise",
  "osc",
  "out",
  "p2cv",
  "phaser",
  "pitchselect",
  "quant",
  "resonator",
  "reverb",
  "sampler",
  "scope",
  "sendin",
  "sendout",
  "seqswitch",
  "sidechain",
  "slew",
  "slope",
  "snare",
  "spectrum",
  "split",
  "spread",
  "stepseq",
  "stereo",
  "stereofilter",
  "stereoout",
  "stereosum",
  "stochastic",
  "string",
  "strips",
  "summer",
  "syncdelay",
  "terrain",
  "triggermerge",
  "turing",
  "unitdelay",
  "unpack",
  "vca",
  "vector",
  "voicecount",
  "voicereduce",
  "voiceselect",
  "voicesum",
  "instout",
  "fxin",
  "fxout",
  "notes",
  "bus",
  "lpg",
  "ensemble",
  "tape",
  "drive",
  "amp",
  "wah",
  "flanger",
  "tremolo",
  "rotary",
  "convolver",
  "compressor",
  "eq",
  "pitchshift",
  "ringmod",
  "bitcrush",
  "trancegate",
  "stutter",
] as const;

// Append-only v1 bundled sample bank table.
export const SAMPLE_BANKS = [
  "Agogo_High",
  "BongoH_Hit1",
  "BongoL_Hit1",
  "Claves1_Hit",
  "Concert",
  "Conga_22_HitN",
  "Cowbell1_Normal",
  "LShaker_Shake1D",
  "Suspended",
  "Tamb1_Shake",
  "Timpani",
  "Triangle1_Hit",
  "Woodblock",
  "cp80",
  "crash_crash",
  "fm",
  "grand",
  "hh_closed",
  "hh_open",
  "hh_pedal",
  "htom_center",
  "kick_snon",
  "ltom_center",
  "pianet",
  "release",
  "ride_bell",
  "ride_ride",
  "snare_center",
  "snare_crossstick",
  "snare_rimshot",
  "wurlitzer",
] as const;

export const SWING_FEELS = [
  "16th swing",
  "8th swing",
  "32nd swing",
  "Lilt",
  "Broken",
  "Push",
] as const;

export const DRUM_DIVISIONS = [
  "1/4",
  "1/8",
  "1/16",
  "1/32",
  "1/4T",
  "1/8T",
  "1/16T",
  "1/32T",
] as const;

export const INSERT_EFFECTS = ["delay", "filter", "fold", "vca", "mix", "scope"] as const;

export const EXPRESSION_PORTS = [
  "Pitch",
  "Velocity",
  "Gate",
  "Trigger",
  "Slur",
  "Staccato",
  "Accent",
  "Pressure",
  "Timbre",
  "Bend",
] as const;

export const MAIN_HELD_PORTS = ["Pitch", "Velocity", "Gate", "Trigger"] as const;

export const PAD_PORTS = [
  "Trigger",
  "Gate",
  "Pitch",
  "Velocity",
  "Chance",
  "Ratchets",
  "Index",
  "Nudge",
  "Event",
] as const;

export const NODE_OPTION_KEYS = [
  "alias",
  "all",
  "back",
  "behavior",
  "bend",
  "bundle",
  "bundleName",
  "bypass",
  "carrier",
  "closed",
  "contour",
  "distribute",
  "division",
  "domain",
  "east",
  "edges",
  "evolve",
  "index",
  "local",
  "loop",
  "method",
  "mini",
  "modTune",
  "modWave",
  "mode",
  "names",
  "phase",
  "pickup",
  "rackSlot",
  "sustain",
  "sync",
  "topology",
  "tune",
  "tuning",
  "west",
  "analog",
  "text",
  "wide",
  "lanes",
] as const;

export const PAD_PRESETS = ["kick", "snare", "metal", "empty", "osc"] as const;

export const PCM_UNSUPPORTED_ERROR =
  "Custom audio recordings cannot be shared in a URL. Switch the sampler to a built-in bank or download the JSON file.";

function nodeHasEmbeddedPcm(node: ModuleNode): boolean {
  if (node.t !== "sampler" || node.sample == null || typeof node.sample === "number") {
    return false;
  }
  if (typeof node.sample !== "object") {
    return true;
  }
  const sample = node.sample as Record<string, unknown>;
  if (typeof sample.bank === "string" && !("data" in sample) && !("zones" in sample)) {
    return false;
  }
  return true;
}

function rackHasEmbeddedPcm(rack: Patch | undefined): boolean {
  if (!rack) return false;
  if (rack.nodes?.some(nodeHasEmbeddedPcm)) return true;
  const groups = Array.isArray(rack.groups) ? (rack.groups as Patch[]) : [];
  return groups.some((group) => group.nodes?.some(nodeHasEmbeddedPcm));
}

export function assertNoEmbeddedPcm(doc: Record<string, unknown>): void {
  const racks: Array<Patch | undefined> = [];
  if (doc.patch) racks.push(doc.patch as Patch);
  if (doc.fx) racks.push(doc.fx as Patch);
  if (doc.alternate) racks.push(doc.alternate as Patch);
  const extraInsts = doc.instruments as Array<{ patch?: Patch; alternate?: Patch }> | undefined;
  for (const entry of extraInsts ?? []) {
    racks.push(entry.patch, entry.alternate);
  }
  const kit = doc.kit as { pads?: Array<{ patch: Patch }>; bus?: Patch } | undefined;
  if (kit) {
    for (const pad of kit.pads ?? []) racks.push(pad.patch);
    racks.push(kit.bus);
  }
  if (racks.some(rackHasEmbeddedPcm)) {
    throw Error(PCM_UNSUPPORTED_ERROR);
  }
}
