import type { Mapping, ModuleNode, Patch, Wire } from "../engine/model";
import type { ShareDocumentKind } from "../documents/documentKinds";
import {
  extractArrangementModel,
  extractDrumsModel,
  extractKitModel,
  extractNotesModel,
} from "./seedbankPreviewSequence";

export type PreviewAccent = "mint" | "amber" | "violet" | "cyan" | "rose";

export interface PreviewNoteRect {
  start: number;
  pitch: number;
  length: number;
  velocity: number;
}

export interface NotesPreviewModel {
  kind: "notes";
  notes: PreviewNoteRect[];
  visibleBars: number;
  totalBars: number;
  beatsPerBar: number;
  minPitch: number;
  maxPitch: number;
  lowLabel: string;
  highLabel: string;
  totalNotes: number;
}

export interface PreviewDrumRow {
  label: string;
  steps: number[];
}

export interface DrumsPreviewModel {
  kind: "drums";
  rows: PreviewDrumRow[];
  stepCount: number;
  hiddenRows: number;
}

export interface PreviewKitPad {
  index: number;
  name: string;
  mode: "synth" | "sample" | "empty";
  choke: number;
  level: number;
}

export interface KitPreviewModel {
  kind: "kit";
  pads: PreviewKitPad[];
  activePads: number;
  hasBusFx: boolean;
}

export interface PreviewTimelineLane {
  name: string;
  accent: PreviewAccent;
  clips: Array<{ start: number; end: number; intensity: number }>;
  level?: number;
}

export interface ArrangementPreviewModel {
  kind: "sketch" | "project";
  lanes: PreviewTimelineLane[];
  visibleBars: number;
  totalBars: number;
  bpm: number;
  meter: string;
  sendNames: string[];
  hiddenLanes: number;
}

const TERMINAL_TYPES = new Set([
  "out",
  "instout",
  "strips",
  "note",
  "kit",
  "fxin",
  "fxout",
  "summer",
  "sendin",
  "sendout",
]);

const MODULE_NAMES: Record<string, string> = {
  osc: "Oscillator",
  complex: "Complex Osc",
  env: "Envelope",
  vca: "VCA",
  lfo: "LFO",
  filter: "Filter",
  delay: "Delay",
  reverb: "Reverb",
  chorus: "Chorus",
  comp: "Compressor",
  resonator: "Resonator",
  sampler: "Sampler",
  kick: "Kick Synth",
  snare: "Snare Synth",
  metal: "Metal Perc",
  crash: "Crash / Swell",
  turing: "Turing",
  bernoulli: "Bernoulli",
  burst: "Burst",
  dejavu: "Déjà Vu",
  chordvoice: "Chord Voice",
  subharm: "Subharmonic",
  scratch: "DJ Scratch",
  clouds: "Granular Cloud",
  shimmer: "Shimmer Reverb",
  freqshift: "Freq Shifter",
  vocoder: "Vocoder",
  specmorph: "Spectral Morph",
  slope: "Slope",
  fold: "Wavefolder",
  resbank: "Morphing Resonator",
  reed: "Nonlinear Reed",
  wavetable: "Wavetable Warp",
  corrupt: "Data Corruptor",
  glitch: "Glitch Controller",
  fluid: "Fluid Exciter",
  tract: "Vocal Tract",
  eq: "EQ",
};

export interface PreviewGraphNode {
  id: string;
  slug: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  params: Array<{ key: string; value: string }>;
  col: number;
}

export interface PreviewGraphCable {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  isMod: boolean;
}

export interface PatchPreviewModel {
  kind: "patch" | "fx";
  nodes: PreviewGraphNode[];
  cables: PreviewGraphCable[];
  totalNodes: number;
  hiddenNodes: number;
  totalWires: number;
  viewW: number;
  viewH: number;
}

export type DocumentPreviewModel =
  | PatchPreviewModel
  | NotesPreviewModel
  | DrumsPreviewModel
  | KitPreviewModel
  | ArrangementPreviewModel;

function formatModuleLabel(slug: string): string {
  const known = MODULE_NAMES[slug.toLowerCase()];
  if (known) return known;
  return slug.replace(/[_-]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatParamValue(v: number): string {
  if (!Number.isFinite(v)) return "0";
  if (Math.abs(v) >= 1000) return `${(v / 1000).toFixed(1)}k`;
  if (Math.abs(v) >= 100) return `${Math.round(v)}`;
  if (Math.abs(v) >= 10) return `${Number(v.toFixed(1))}`;
  return `${Number(v.toFixed(2))}`;
}

function summarizeNodeParams(node: ModuleNode): Array<{ key: string; value: string }> {
  return Object.entries(node.p ?? {})
    .filter(([, val]) => typeof val === "number")
    .slice(0, 2)
    .map(([key, val]) => ({
      key: key.length > 7 ? `${key.slice(0, 6)}…` : key,
      value: formatParamValue(val),
    }));
}

function endpointNodeId(endpoint: string): string {
  const dot = endpoint.indexOf(".");
  return dot >= 0 ? endpoint.slice(0, dot) : endpoint;
}

function computeDepths(nodes: ModuleNode[], wires: Wire[]): Map<string, number> {
  const idSet = new Set(nodes.map((n) => n.id));
  const depth = new Map<string, number>(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const [src, dst] of wires) {
      const a = endpointNodeId(src);
      const b = endpointNodeId(dst);
      if (a === b || !idSet.has(a) || !idSet.has(b)) continue;
      const next = Math.min(3, (depth.get(a) ?? 0) + 1);
      if (next > (depth.get(b) ?? 0)) {
        depth.set(b, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  return depth;
}

function groupIntoColumns(nodes: ModuleNode[], depth: Map<string, number>): ModuleNode[][] {
  const columns = new Map<number, ModuleNode[]>();
  const maxCol = Math.max(0, ...depth.values());
  const spreadFallback = maxCol === 0 && nodes.length > 2;
  const fallbackCols = Math.min(4, Math.ceil(nodes.length / 2));

  nodes.forEach((n, idx) => {
    const col = spreadFallback ? idx % fallbackCols : (depth.get(n.id) ?? 0);
    const list = columns.get(col) ?? [];
    list.push(n);
    columns.set(col, list);
  });

  return [...columns.keys()].sort((a, b) => a - b).map((k) => columns.get(k)!);
}

function layoutColumns(columns: ModuleNode[][]): Map<string, PreviewGraphNode> {
  const viewW = 420;
  const colCount = Math.max(1, columns.length);
  const maxRows = Math.max(1, ...columns.map((c) => c.length));
  const gapX = colCount > 1 ? 14 : 0;
  const gapY = maxRows > 1 ? 10 : 0;
  const nodeW = Math.min(118, Math.max(78, Math.floor((388 - gapX * (colCount - 1)) / colCount)));
  const nodeH = Math.min(62, Math.max(40, Math.floor((156 - gapY * (maxRows - 1)) / maxRows)));
  const startX = Math.round((viewW - (colCount * nodeW + (colCount - 1) * gapX)) / 2);

  const positioned = new Map<string, PreviewGraphNode>();
  columns.forEach((list, colIdx) => {
    const colH = list.length * nodeH + (list.length - 1) * gapY;
    const startY = Math.round(26 + (156 - colH) / 2);
    list.forEach((n, rowIdx) => {
      const fullLabel = formatModuleLabel(n.t);
      positioned.set(n.id, {
        id: n.id,
        slug: n.t,
        label: fullLabel.length > 13 ? `${fullLabel.slice(0, 12)}…` : fullLabel,
        x: startX + colIdx * (nodeW + gapX),
        y: startY + rowIdx * (nodeH + gapY),
        w: nodeW,
        h: nodeH,
        params: summarizeNodeParams(n),
        col: colIdx,
      });
    });
  });
  return positioned;
}

function collectCables(
  positioned: Map<string, PreviewGraphNode>,
  wires: Wire[],
  mods: Mapping[]
): PreviewGraphCable[] {
  const cables: PreviewGraphCable[] = [];
  const seen = new Set<string>();
  const add = (srcId: string, dstId: string, isMod: boolean) => {
    const a = positioned.get(srcId);
    const b = positioned.get(dstId);
    if (!a || !b || a.id === b.id) return;
    const key = `${a.id}->${b.id}:${isMod ? "m" : "w"}`;
    if (seen.has(key)) return;
    seen.add(key);
    const yRatio = isMod ? 0.72 : 0.45;
    cables.push({
      x1: a.x + a.w,
      y1: a.y + a.h * yRatio,
      x2: b.x,
      y2: b.y + b.h * yRatio,
      isMod,
    });
  };
  for (const [src, dst] of wires) add(endpointNodeId(src), endpointNodeId(dst), false);
  for (const mod of mods) {
    if (mod?.src && mod?.dest) add(endpointNodeId(mod.src), endpointNodeId(mod.dest), true);
  }
  return cables;
}

function extractPatchModel(
  patch: Partial<Patch> | undefined,
  kind: "patch" | "fx",
  maxNodes = 8
): PatchPreviewModel {
  const rawNodes = Array.isArray(patch?.nodes) ? patch.nodes : [];
  const dspNodes = rawNodes.filter((n) => n && typeof n.t === "string" && !TERMINAL_TYPES.has(n.t));
  const rawWires = Array.isArray(patch?.wires) ? (patch.wires as Wire[]) : [];
  const rawMods = Array.isArray(patch?.mods) ? (patch.mods as Mapping[]) : [];
  const visibleNodes = dspNodes.slice(0, maxNodes);

  const depth = computeDepths(visibleNodes, rawWires);
  const positioned = layoutColumns(groupIntoColumns(visibleNodes, depth));
  const cables = collectCables(positioned, rawWires, rawMods);

  return {
    kind,
    nodes: [...positioned.values()],
    cables,
    totalNodes: dspNodes.length,
    hiddenNodes: Math.max(0, dspNodes.length - visibleNodes.length),
    totalWires: rawWires.length,
    viewW: 420,
    viewH: 224,
  };
}

function asObj(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === "object" ? (val as Record<string, unknown>) : undefined;
}

const PREVIEW_BUILDERS: Record<
  ShareDocumentKind,
  (doc: Record<string, unknown>) => DocumentPreviewModel
> = {
  patch: (doc) => extractPatchModel((asObj(doc.patch) ?? doc) as Partial<Patch>, "patch"),
  fx: (doc) => extractPatchModel((asObj(doc.fx) ?? doc) as Partial<Patch>, "fx"),
  notes: (doc) => extractNotesModel(asObj(doc.notes) ?? doc, doc),
  drums: (doc) => extractDrumsModel(doc.drums ?? doc),
  kit: (doc) => extractKitModel(asObj(doc.kit) ?? doc),
  sketch: (doc) => extractArrangementModel(asObj(doc.sketch) ?? doc, "sketch"),
  project: (doc) => extractArrangementModel(asObj(doc.project) ?? doc, "project"),
};

export function buildDocumentPreviewModel(
  kind: ShareDocumentKind,
  doc: Record<string, unknown>
): DocumentPreviewModel | null {
  const builder = PREVIEW_BUILDERS[kind];
  return builder ? builder(doc) : null;
}
