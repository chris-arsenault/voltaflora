import { canSkipPadTrack, type SleepablePart } from "../engine/padSleep";

export interface SectionHighlight {
  index: number;
  name: string;
  share: number;
}

export interface LoadDetail {
  instrumentsShare: number;
  kitShare: number;
  topInstrument: SectionHighlight | null;
  topPad: SectionHighlight | null;
  activeVoices: number;
  totalVoices: number;
  activePads: number;
  totalPads: number;
}

export interface DiagnosticVoice {
  idle?: boolean;
}

export interface DiagnosticNode {
  id: string;
  t: string;
}

export interface DiagnosticPart {
  track: { name?: string; label?: string; nodes?: DiagnosticNode[]; muted?: boolean };
  family: { sleep?: boolean; poly?: Set<string> };
  stacks: DiagnosticVoice[];
  program: Array<() => void>;
}

export interface DiagnosticPadSlot {
  silent?: boolean;
  part: (DiagnosticPart & Partial<SleepablePart>) | null;
}

export interface DiagnosticEngine {
  running: boolean;
  mode: number;
  parts: DiagnosticPart[];
  console?: DiagnosticPart | null;
  kit?: DiagnosticPadSlot[];
  bus?: DiagnosticPart | null;
}

interface GroupSummary {
  cost: number;
  top: SectionHighlight | null;
  activeVoices: number;
  totalVoices: number;
  activePads: number;
  totalPads: number;
}

const HEAVY_NODES = new Set([
  "reverb",
  "formant",
  "distortion",
  "membrane",
  "cavity",
  "mycelium",
  "additive",
  "spectrum",
  "clouds",
  "shimmer",
  "vocoder",
  "specmorph",
  "resbank",
  "tract",
]);

const MEDIUM_NODES = new Set([
  "filter",
  "stereofilter",
  "kick",
  "snare",
  "metal",
  "crash",
  "sampler",
  "complex",
  "chorus",
  "phaser",
  "resonator",
  "string",
  "terrain",
  "stepseq",
  "arp",
  "cartesian",
  "cvseq",
  "delay",
  "scratch",
  "freqshift",
  "chordvoice",
  "subharm",
  "fold",
  "reed",
  "wavetable",
  "corrupt",
  "fluid",
]);

function nodeCostWeight(type: string): number {
  if (HEAVY_NODES.has(type)) return 4;
  return MEDIUM_NODES.has(type) ? 2.4 : 1;
}

function countPartActiveVoices(part: DiagnosticPart): number {
  if (!part.family.sleep) return part.stacks.length;
  let active = 0;
  for (let i = 0; i < part.stacks.length; i++) {
    if (!part.stacks[i].idle) active++;
  }
  return active;
}

function estimateActivePartCost(part: DiagnosticPart, activeVoices: number): number {
  const nodes = part.track.nodes;
  if (!nodes?.length) return part.program.length;
  const poly = part.family.poly;
  let cost = 0;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const w = nodeCostWeight(n.t);
    const instances = poly?.has(n.id) ? activeVoices : 1;
    cost += w * instances;
  }
  return cost;
}

function buildPartName(part: DiagnosticPart): string {
  return part.track.label || part.track.name || "";
}

function isPadCurrentlyAwake(slot: DiagnosticPadSlot): boolean {
  const part = slot.part;
  if (!part) return false;
  if (typeof part.sharedQuietFrames === "number" && part.events && part.family) {
    return !canSkipPadTrack(part as SleepablePart, false);
  }
  return countPartActiveVoices(part) > 0;
}

function summarizeInstruments(
  parts: DiagnosticPart[],
  consolePart?: DiagnosticPart | null
): GroupSummary {
  let cost = consolePart ? estimateActivePartCost(consolePart, 1) : 0;
  let topCost = 0;
  let top: SectionHighlight | null = null;
  let activeVoices = 0;
  let totalVoices = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const voices = part.track.muted ? 0 : countPartActiveVoices(part);
    const c = part.track.muted ? 0 : estimateActivePartCost(part, voices);
    cost += c;
    activeVoices += voices;
    totalVoices += part.stacks.length;
    if (c > topCost) {
      topCost = c;
      const name = i === 0 ? "Main" : ("Inst " + (i + 1) + " " + buildPartName(part)).trim();
      top = { index: i, name, share: c };
    }
  }
  return { cost, top, activeVoices, totalVoices, activePads: 0, totalPads: 0 };
}

function summarizeKit(engine: DiagnosticEngine): GroupSummary {
  const kit = engine.kit ?? [];
  if (engine.mode || !engine.bus) {
    return { cost: 0, top: null, activeVoices: 0, totalVoices: 0, activePads: 0, totalPads: 0 };
  }
  const busVoices = countPartActiveVoices(engine.bus);
  let cost = estimateActivePartCost(engine.bus, busVoices);
  let topCost = 0;
  let top: SectionHighlight | null = null;
  let activeVoices = 0;
  let totalVoices = 0;
  let activePads = 0;
  let totalPads = 0;
  for (let i = 0; i < kit.length; i++) {
    const slot = kit[i];
    const part = slot.part;
    if (!part) continue;
    totalPads++;
    totalVoices += part.stacks.length;
    if (!isPadCurrentlyAwake(slot)) continue;
    activePads++;
    const voices = countPartActiveVoices(part);
    activeVoices += voices;
    const c = estimateActivePartCost(part, Math.max(1, voices));
    cost += c;
    if (c > topCost) {
      topCost = c;
      const name = ("Pad " + (i + 1) + " " + buildPartName(part)).trim();
      top = { index: i, name, share: c };
    }
  }
  return { cost, top, activeVoices, totalVoices, activePads, totalPads };
}

export function sampleLoadBreakdown(
  engine: DiagnosticEngine,
  renderBlock?: () => void
): LoadDetail {
  renderBlock?.();
  const inst = summarizeInstruments(engine.parts, engine.console);
  const kit = summarizeKit(engine);
  const total = Math.max(1e-9, inst.cost + kit.cost);
  return {
    instrumentsShare: inst.cost / total,
    kitShare: kit.cost / total,
    topInstrument: inst.top ? { ...inst.top, share: inst.top.share / total } : null,
    topPad: kit.top ? { ...kit.top, share: kit.top.share / total } : null,
    activeVoices: inst.activeVoices + kit.activeVoices,
    totalVoices: inst.totalVoices + kit.totalVoices,
    activePads: kit.activePads,
    totalPads: kit.totalPads,
  };
}
