import type { CatalogItemSummary } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";

export interface DepartmentSpec {
  value: ShareDocumentKind;
  label: string;
  headline: string;
  subtitle: string;
  accent: string;
}

export const DEPARTMENTS: DepartmentSpec[] = [
  {
    value: "project",
    label: "Projects",
    headline: "Studio Sessions & Projects",
    subtitle: "Complete multitrack sessions",
    accent: "amber",
  },
  {
    value: "patch",
    label: "Patches",
    headline: "Modular Synth Patches",
    subtitle: "Playable synth voices",
    accent: "mint",
  },
  {
    value: "fx",
    label: "Effects",
    headline: "Stereo Effect Racks",
    subtitle: "Stereo effect racks",
    accent: "violet",
  },
  {
    value: "kit",
    label: "Kits",
    headline: "Hybrid Drum Kits",
    subtitle: "16-pad drum kits",
    accent: "rose",
  },
  {
    value: "sketch",
    label: "Sequences",
    headline: "Multi-Track Sequences",
    subtitle: "Melody and drums",
    accent: "cyan",
  },
  {
    value: "notes",
    label: "Notes",
    headline: "Melodic Note Phrases",
    subtitle: "Chords, leads & motifs",
    accent: "ice",
  },
  {
    value: "drums",
    label: "Drums",
    headline: "Rhythmic Step Patterns",
    subtitle: "Rhythm patterns",
    accent: "coral",
  },
];

const CATEGORY_TONES = [
  "mint",
  "violet",
  "amber",
  "cyan",
  "rose",
  "lime",
  "coral",
  "ice",
  "gold",
  "lilac",
];

export function categoryTone(index: number) {
  return `tone-${CATEGORY_TONES[index % CATEGORY_TONES.length] ?? "mint"}`;
}

export interface ArtworkPalette {
  bgStart: string;
  bgEnd: string;
  primary: string;
  secondary: string;
  grid: string;
}

const PALETTES: Record<ShareDocumentKind, ArtworkPalette> = {
  project: {
    bgStart: "#231a14",
    bgEnd: "#101314",
    primary: "#ffb884",
    secondary: "#89dfbf",
    grid: "rgba(255, 184, 132, 0.11)",
  },
  patch: {
    bgStart: "#13231f",
    bgEnd: "#0e1314",
    primary: "#89dfbf",
    secondary: "#85cbee",
    grid: "rgba(137, 223, 191, 0.11)",
  },
  fx: {
    bgStart: "#1b1829",
    bgEnd: "#0f1218",
    primary: "#b7abff",
    secondary: "#85cbee",
    grid: "rgba(183, 171, 255, 0.11)",
  },
  kit: {
    bgStart: "#241620",
    bgEnd: "#101215",
    primary: "#e39bc3",
    secondary: "#ffb884",
    grid: "rgba(227, 155, 195, 0.11)",
  },
  sketch: {
    bgStart: "#132029",
    bgEnd: "#0e1316",
    primary: "#85cbee",
    secondary: "#89dfbf",
    grid: "rgba(133, 203, 238, 0.11)",
  },
  notes: {
    bgStart: "#122326",
    bgEnd: "#0e1315",
    primary: "#7fd8e8",
    secondary: "#b7abff",
    grid: "rgba(127, 216, 232, 0.11)",
  },
  drums: {
    bgStart: "#241917",
    bgEnd: "#101214",
    primary: "#f2a48e",
    secondary: "#ffb884",
    grid: "rgba(242, 164, 142, 0.11)",
  },
};

export function getArtworkPalette(kind: ShareDocumentKind): ArtworkPalette {
  return PALETTES[kind] ?? PALETTES.patch;
}

/** Repeatable numbers from 0 to 255, so an item always gets the same picture. */
export function seedBytes(seed: string, count = 16): number[] {
  let state = 2166136261;
  for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619);
  return Array.from({ length: count }, () => {
    state = Math.imul(state ^ (state >>> 15), 2246822519) + 1;
    return state >>> 24;
  });
}

export function buildWavePath(seed: string, width = 320, midY = 64, amp = 22): string {
  const bytes = seedBytes(seed, 8);
  const f1 = 1 + (bytes[0] % 3);
  const f2 = 2 + (bytes[1] % 5);
  const phase = (bytes[2] / 255) * Math.PI * 2;
  const pts: string[] = [];
  const steps = 40;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = (t * width).toFixed(1);
    const env = Math.sin(t * Math.PI);
    const yVal =
      midY +
      env *
        amp *
        (0.62 * Math.sin(t * Math.PI * 2 * f1 + phase) +
          0.38 * Math.cos(t * Math.PI * 2 * f2 - phase));
    pts.push(`${i === 0 ? "M" : "L"}${x} ${yVal.toFixed(1)}`);
  }
  return pts.join(" ");
}

const FAMILY_COLORS: Record<string, string> = {
  Oscillators: "#89dfbf",
  Filters: "#ffb884",
  Envelopes: "#cedb86",
  Effects: "#b7abff",
  Modulation: "#85cbee",
  Physical: "#f5c27c",
  Samplers: "#e39bc3",
};

export function moduleFamilyColor(family: string, fallback: string): string {
  for (const [prefix, hex] of Object.entries(FAMILY_COLORS)) {
    if (family.toLowerCase().includes(prefix.slice(0, 4).toLowerCase())) return hex;
  }
  return fallback;
}

export interface PatchNodeVisual {
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  knobAngleX: number;
  knobAngleY: number;
}

export function buildPatchNodes(item: CatalogItemSummary, primary: string): PatchNodeVisual[] {
  const bytes = seedBytes(item.slug, 8);
  const count = Math.max(2, Math.min(4, item.modules.length || item.moduleCount || 3));
  const gap = 10;
  const startX = 64;
  const avail = 240 - gap * (count - 1);
  const w = Math.floor(avail / count);
  const nodes: PatchNodeVisual[] = [];
  for (let i = 0; i < count; i++) {
    const mod = item.modules[i];
    const angle = ((bytes[i] / 255) * 1.5 - 0.75) * Math.PI;
    const x = startX + i * (w + gap);
    nodes.push({
      x,
      y: 26,
      w,
      h: 64,
      color: mod ? moduleFamilyColor(mod.family, primary) : primary,
      knobAngleX: x + w / 2 + Math.sin(angle) * 7.5,
      knobAngleY: 53 - Math.cos(angle) * 7.5,
    });
  }
  return nodes;
}

const PATTERN_KINDS = new Set<ShareDocumentKind>(["sketch", "notes", "drums"]);

export function buildHeadlineMetric(item: CatalogItemSummary): string {
  if (item.kind === "project" && item.bpm > 0) return `${Math.round(item.bpm)} BPM`;
  if (item.kind === "kit" && item.padCount > 0) return `${item.padCount} PADS`;
  if (PATTERN_KINDS.has(item.kind) && item.bars > 0) return `${item.bars} BARS`;
  if (item.voiceCount > 1) return `${item.voiceCount} VOICES`;
  return item.moduleCount > 0 ? `${item.moduleCount} MOD` : item.kind.toUpperCase();
}
