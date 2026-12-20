import type { DrumRow, ModuleNode, Patch, Session } from "../engine/model";
import { blankRack, prepare } from "../documents/documents";
import { musicReader, noteLines } from "../documents/musicText";
import { replaceEffectRack } from "./effectRack";
import { FIXED_TYPES, replaceInstrument } from "./instrumentRack";
import { ensureKit } from "./kit";
import { strips } from "./sketch";
import { make } from "../modules/modules";
import { seconds } from "../sequencing/rhythm";

export interface AuditionRenderPlan {
  session: Session;
  seconds: number;
}

export const DEFAULT_AUDITION_BPM = 112;

/** Default 1-bar C natural minor scale (C4..C5 in eighth notes across 16 sixteenth-note steps). */
export const DEFAULT_C_MINOR_SCALE_NOTES: ReadonlyArray<[number, number, number, number]> = [
  [0, 60, 1.8, 0.8],
  [2, 62, 1.8, 0.8],
  [4, 63, 1.8, 0.8],
  [6, 65, 1.8, 0.8],
  [8, 67, 1.8, 0.8],
  [10, 68, 1.8, 0.8],
  [12, 70, 1.8, 0.8],
  [14, 72, 2.0, 0.85],
];

export const DEFAULT_C_MINOR_SCALE_TEXT = [
  "Play C4 at 0 for 1.8 velocity 0.8",
  "Play D4 at 2 for 1.8 velocity 0.8",
  "Play D#4 at 4 for 1.8 velocity 0.8",
  "Play F4 at 6 for 1.8 velocity 0.8",
  "Play G4 at 8 for 1.8 velocity 0.8",
  "Play G#4 at 10 for 1.8 velocity 0.8",
  "Play A#4 at 12 for 1.8 velocity 0.8",
  "Play C5 at 14 for 2 velocity 0.85",
].join("\n");

export interface ParsedAuditionPhrase {
  notes: Session["notes"][number];
  bpm: number;
  isCustom: boolean;
}

function parseTempoLine(line: string): number {
  const bpm = Number(line.slice(6).trim());
  if (!Number.isFinite(bpm) || bpm < 20 || bpm > 300) {
    throw Error("Audition Tempo must be between 20 and 300 BPM.");
  }
  return bpm;
}

function validateOneBarNotes(notes: Session["notes"][number]): void {
  if (notes.length === 0) {
    throw Error("Enter at least one Play line (or leave empty for the default C minor scale).");
  }
  if (notes.length > 64) {
    throw Error("Audition notes may contain at most 64 notes.");
  }
  for (const [t, p, d] of notes) {
    if (p < 0 || p > 127 || d <= 0 || t < 0 || t >= 16 || t + d > 16) {
      throw Error(
        "Audition notes must fit within one 4/4 bar (0 <= time < 16, time + length <= 16)."
      );
    }
  }
}

function defaultAuditionPhrase(): ParsedAuditionPhrase {
  return {
    notes: DEFAULT_C_MINOR_SCALE_NOTES.map((n) => [...n]) as Session["notes"][number],
    bpm: DEFAULT_AUDITION_BPM,
    isCustom: false,
  };
}

function parseAuditionLines(trimmed: string): ParsedAuditionPhrase {
  const tmp = blankRack("Audition");
  tmp.notes = [[], []];
  const reader = musicReader(tmp, "notes");
  let bpm = DEFAULT_AUDITION_BPM;
  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    if (/^Tempo\s+/i.test(line)) {
      bpm = parseTempoLine(line);
      continue;
    }
    if (!/^Play\s+/i.test(line)) {
      throw Error(`Invalid line "${line}". Use "Play <pitch> at <time> for <length>".`);
    }
    reader.read(line);
  }
  validateOneBarNotes(tmp.notes[0]);
  return { notes: tmp.notes[0], bpm, isCustom: true };
}

export function parseAuditionNotes(raw?: string, strict = false): ParsedAuditionPhrase {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return defaultAuditionPhrase();
  try {
    return parseAuditionLines(trimmed);
  } catch (err) {
    if (strict) throw err;
    return defaultAuditionPhrase();
  }
}

/** Extracts bar 1 (steps 0..16) from a Studio session's active notes into agent Play syntax. */
export function extractBarOneAuditionNotes(session: Session | null | undefined): string {
  const rawNotes = session?.notes?.[0] ?? [];
  const barOne = rawNotes
    .filter(([t, , d]) => t >= 0 && t < 16 && d > 0)
    .map(([t, p, d, v, meta]) => [t, p, Math.min(d, 16 - t), v, meta])
    .slice(0, 64);
  if (!barOne.length) return "";
  const lines = noteLines(barOne);
  const bpm = session?.bpm;
  if (
    typeof bpm === "number" &&
    bpm >= 20 &&
    bpm <= 300 &&
    Math.round(bpm) !== DEFAULT_AUDITION_BPM
  ) {
    return [`Tempo ${Math.round(bpm)}`, ...lines].join("\n");
  }
  return lines.join("\n");
}

function buildCleanPolyVoice(name = "Audition Voice", voices = 4): Session {
  const g = blankRack(name);
  g.settings.voices = voices;
  g.volume = 0.72;
  const osc = make("osc");
  const filter = make("filter");
  const env = make("env");
  const vca = make("vca");
  osc.p.Wave = 0.5;
  Object.assign(filter.p, { Cutoff: 0.62, Res: 0.16, Amount: 0.58 });
  Object.assign(env.p, { Attack: 0.04, Decay: 0.34, Sustain: 0.45, Release: 0.26 });
  vca.p.Level = 0.55;
  g.nodes.unshift(osc, filter, env, vca);
  g.wires.push(
    ["note.Pitch", "osc.Pitch"],
    ["note.Gate", "env.Gate"],
    ["osc.Out", "filter.In"],
    ["env.Env", "filter.CV"],
    ["filter.Out", "vca.In"],
    ["env.Env", "vca.CV"],
    ["vca.Out", "strips.Main"]
  );
  g.mods = [{ src: "note.Velocity", dest: "filter.Cutoff", depth: 0.3, curve: 1 }];
  return g;
}

function oneBarAuditionSeconds(bpm: number, extraTail = 0.55): number {
  const barSec = (16 * 15) / Math.max(20, Math.min(300, bpm));
  return Math.min(4.8, Math.max(1.8, barSec + extraTail));
}

export function buildPatchAuditionSession(patch: Patch, auditionNotes = ""): Session {
  const isPure = Array.isArray(patch?.nodes) && patch.nodes.some((n) => n.t === "instout");
  let g: Session;
  if (isPure) {
    g = blankRack(patch.name || "Audition");
    replaceInstrument(g, 0, patch);
  } else {
    g = Object.assign(blankRack(), structuredClone(patch));
  }
  const phrase = parseAuditionNotes(auditionNotes);
  g.bars = 2;
  g.bpm = phrase.bpm;
  g.meter = [4, 4];
  g.clip = true;
  g.volume = 0.72;
  g.notes = [phrase.notes, []];
  g.drums = blankRack().drums;
  delete g.patterns;
  delete g.kit;
  delete g.loop;
  return g;
}

function buildFxAuditionPlan(doc: Record<string, unknown>, auditionNotes = ""): AuditionRenderPlan {
  const phrase = parseAuditionNotes(auditionNotes);
  const g = buildCleanPolyVoice("FX Source", 4);
  g.bars = 2;
  g.bpm = phrase.bpm;
  g.meter = [4, 4];
  g.clip = true;
  g.notes[0] = phrase.notes;
  replaceEffectRack(g, { kind: "send", bus: "A" }, doc.fx as Patch);
  strips(g).p.MainSendA = 0.88;
  return { session: g, seconds: oneBarAuditionSeconds(phrase.bpm, 0.9) };
}

function padHasCreativeModules(patch: Patch | undefined): boolean {
  return Boolean(patch?.nodes?.some((n) => !FIXED_TYPES.has(n.t)));
}

function buildKitAuditionPlan(doc: Record<string, unknown>): AuditionRenderPlan {
  const base = buildCleanPolyVoice("Kit Host", 1);
  const g = prepare(base, doc, null, "A").g;
  ensureKit(g);
  g.notes = [[], []];
  g.bars = 1;
  g.bpm = 118;
  g.meter = [4, 4];
  strips(g).p.MainVol = 0;

  const patterns: Record<number, number[]> = {
    0: [0, 36, 60],
    1: [24, 72],
    2: [0, 12, 24, 36, 48, 60, 72, 84],
    3: [90],
  };
  const pads = g.kit.pads as Array<{ patch: Patch }>;
  const rows: DrumRow[] = [];
  const limit = Math.min(pads.length, 8);
  for (let idx = 0; idx < limit; idx++) {
    if (!padHasCreativeModules(pads[idx]?.patch)) continue;
    const defaultHits = patterns[idx] ?? [18 + (((idx - 4) * 24) % 72)];
    rows.push({ sound: idx, division: "1/16", hits: defaultHits });
  }
  g.drums = rows.length >= 3 ? rows : blankRack().drums;
  return { session: g, seconds: 2.3 };
}

function hasAnyPlayableEvents(g: Session): boolean {
  if (!g.clip) return true;
  if ((g.notes?.[0]?.length ?? 0) > 0 || Boolean(g.patterns)) return true;
  return (g.drums ?? []).some((r) => (r.hits?.length ?? 0) > 0) || Boolean(g.drumPatterns);
}

function clampArrangementSeconds(g: Session): number {
  const barSec = seconds(g);
  const bars = Math.min(2, Math.max(1, g.bars || 1));
  return Math.min(4.8, Math.max(2.1, barSec * bars + 0.35));
}

function buildProjectAuditionPlan(doc: Record<string, unknown>): AuditionRenderPlan {
  const g = prepare(buildCleanPolyVoice("Project Host", 3), doc, null, "A").g;
  if (!hasAnyPlayableEvents(g)) {
    g.clip = true;
    g.notes[0] = DEFAULT_C_MINOR_SCALE_NOTES.map((n) => [...n]) as Session["notes"][number];
  }
  return { session: g, seconds: clampArrangementSeconds(g) };
}

function buildSketchAuditionPlan(doc: Record<string, unknown>): AuditionRenderPlan {
  const base = buildCleanPolyVoice("Sequence Voice", 4);
  ensureKit(base);
  const g = prepare(base, doc, null, "A").g;
  g.clip = true;
  for (const layer of g.layers ?? []) {
    layer.clip = true;
    const hasOsc = layer.nodes.some((n: ModuleNode) => !FIXED_TYPES.has(n.t));
    if (!hasOsc) {
      const voice = buildCleanPolyVoice(layer.name || "Layer", 3);
      replaceInstrument(g, g.layers.indexOf(layer) + 1, voice);
    }
  }
  return { session: g, seconds: clampArrangementSeconds(g) };
}

function buildNotesAuditionPlan(doc: Record<string, unknown>): AuditionRenderPlan {
  const base = buildCleanPolyVoice("Notes Voice", 4);
  const g = prepare(base, doc, null, "A", null, 0).g;
  g.clip = true;
  g.bpm = 112;
  return { session: g, seconds: clampArrangementSeconds(g) };
}

function buildDrumsAuditionPlan(doc: Record<string, unknown>): AuditionRenderPlan {
  const base = buildCleanPolyVoice("Drums Host", 1);
  delete base.kit;
  base.notes = [[], []];
  strips(base).p.MainVol = 0;
  const g = prepare(base, doc, null, "A").g;
  delete g.kit;
  g.bpm = 118;
  return { session: g, seconds: clampArrangementSeconds(g) };
}

export function buildDocumentAuditionPlan(
  doc: Record<string, unknown>,
  auditionNotes = ""
): AuditionRenderPlan {
  const kind = doc.kind as string;
  if (kind === "patch") {
    const session = buildPatchAuditionSession(doc.patch as Patch, auditionNotes);
    return { session, seconds: oneBarAuditionSeconds(session.bpm) };
  }
  if (kind === "fx") return buildFxAuditionPlan(doc, auditionNotes);
  if (kind === "kit") return buildKitAuditionPlan(doc);
  if (kind === "project") return buildProjectAuditionPlan(doc);
  if (kind === "sketch") return buildSketchAuditionPlan(doc);
  if (kind === "notes") return buildNotesAuditionPlan(doc);
  if (kind === "drums") return buildDrumsAuditionPlan(doc);
  throw Error("Unsupported preview document kind " + kind);
}
