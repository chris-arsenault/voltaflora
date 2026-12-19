import { categories } from "../components/catalog";
import { types } from "../modules/modules";
import { banks } from "../samples/banks";
import {
  directions,
  kinds,
  modes,
  orders,
  sequenceDefaults,
  steals,
  times,
} from "../sequencing/sequencing";
import {
  DOCUMENT_KINDS,
  DRUM_DIVISIONS,
  EXPRESSION_PORTS,
  INSERT_EFFECTS,
  MAIN_HELD_PORTS,
  MODULE_TYPES,
  NODE_OPTION_KEYS,
  PAD_PORTS,
  PAD_PRESETS,
  SAMPLE_BANKS,
  SWING_FEELS,
} from "./shareRegistry";

export const COMPONENT_ROLES = [
  "inst_a",
  "inst_b",
  "send_fx",
  "kit",
  "sketch",
  "kit_pad",
  "kit_bus",
  "notes_track",
  "drums_track",
] as const;

export type ComponentRole = (typeof COMPONENT_ROLES)[number];

const INT_SEQ_LANES = new Set(["pitch", "gate", "slide", "ratchet", "mask", "curve", "ratio"]);
const NORM_SEQ_LANES = new Set(["velocity", "accent", "chance", "offset"]);
const SEQ_RATES = Object.keys(times);

const SEQ_ENUMS: Record<string, readonly string[]> = {
  rate: SEQ_RATES,
  yRate: SEQ_RATES,
  direction: directions,
  yDirection: directions,
  mode: modes,
  order: orders,
  kind: kinds,
  steal: steals,
};

export interface SeqFieldSchema {
  key: string;
  kind: "int_array" | "norm_array" | "signed_array" | "enum" | "bool" | "varint";
  maxLen?: number;
  enumValues?: string[];
}

export interface ModuleSchemaEntry {
  code: number;
  slug: string;
  name: string;
  family: string;
  builtin: boolean;
  inputs: string[];
  outputs: string[];
  params: string[];
  dynamicSignature: "strips" | "summer" | "sendin" | "voiceselect" | "bus" | null;
  seq: SeqFieldSchema[] | null;
}

const BUILTIN_SLUGS = new Set([
  "summer",
  "kit",
  "strips",
  "sendin",
  "sendout",
  "instout",
  "fxin",
  "fxout",
]);

function buildFamilyLookup(): Map<string, string> {
  const map = new Map<string, string>();
  for (const [family, raw] of Object.entries(categories)) {
    for (const slug of raw.split(" ")) map.set(slug, family);
  }
  return map;
}

function classifySeqArray(key: string): SeqFieldSchema["kind"] {
  if (INT_SEQ_LANES.has(key)) return "int_array";
  if (NORM_SEQ_LANES.has(key)) return "norm_array";
  return "signed_array";
}

function buildSeqField(key: string, val: unknown): SeqFieldSchema {
  if (Array.isArray(val)) {
    return { key, kind: classifySeqArray(key), maxLen: val.length };
  }
  if (SEQ_ENUMS[key]) {
    return { key, kind: "enum", enumValues: [...SEQ_ENUMS[key]] };
  }
  if (typeof val === "boolean") return { key, kind: "bool" };
  return { key, kind: "varint" };
}

function buildSeqSchema(slug: string): SeqFieldSchema[] | null {
  const def = sequenceDefaults(slug) as Record<string, unknown> | undefined;
  if (!def) return null;
  return Object.entries(def).map(([k, v]) => buildSeqField(k, v));
}

function resolveDynamicKind(slug: string): ModuleSchemaEntry["dynamicSignature"] {
  if (
    slug === "strips" ||
    slug === "summer" ||
    slug === "sendin" ||
    slug === "voiceselect" ||
    slug === "bus"
  ) {
    return slug;
  }
  return null;
}

export function buildShareRegistrySchema() {
  const families = buildFamilyLookup();
  const modules: ModuleSchemaEntry[] = MODULE_TYPES.map((slug, code) => {
    const def = types[slug];
    if (!def) throw Error("MODULE_TYPES contains unregistered module " + slug);
    const builtin = BUILTIN_SLUGS.has(slug);
    return {
      code,
      slug,
      name: def.name,
      family: families.get(slug) ?? (builtin ? "System" : "Legacy"),
      builtin,
      inputs: Object.keys(def.inputs),
      outputs: Object.keys(def.outputs),
      params: Object.keys(def.params),
      dynamicSignature: resolveDynamicKind(slug),
      seq: buildSeqSchema(slug),
    };
  });

  const sampleBanks = SAMPLE_BANKS.map((slug, code) => ({
    code,
    slug,
    name: banks[slug]?.name ?? slug,
    group: banks[slug]?.group ?? "",
  }));

  const insertEffects = INSERT_EFFECTS.map((slug) => ({
    slug,
    paramCount: Object.keys(types[slug].params).length,
  }));

  return {
    version: 1,
    documentKinds: [...DOCUMENT_KINDS],
    componentRoles: [...COMPONENT_ROLES],
    modules,
    sampleBanks,
    insertEffects,
    swingFeels: [...SWING_FEELS],
    drumDivisions: [...DRUM_DIVISIONS],
    expressionPorts: [...EXPRESSION_PORTS],
    mainHeldPorts: [...MAIN_HELD_PORTS],
    padPorts: [...PAD_PORTS],
    nodeOptionKeys: [...NODE_OPTION_KEYS],
    padPresets: [...PAD_PRESETS],
    steals: [...steals],
  };
}

export function shareRegistryJson(): string {
  return JSON.stringify(buildShareRegistrySchema(), null, 2) + "\n";
}
