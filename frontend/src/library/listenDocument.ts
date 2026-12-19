import type { DrumRow, ModuleNode, Patch, Session } from "../engine/model";
import { blankRack, prepare } from "../documents/documents";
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

function styleDuration(style: string): number {
  if (style === "Rack") return 4.4;
  if (style === "Hit") return 1.65;
  if (["Sequence", "Arp", "Evolving", "Pads", "Textures", "Chord"].includes(style)) return 2.8;
  return 1.95;
}

export function buildPatchAuditionSession(patch: Patch, style = "Keys"): Session {
  const isPure = Array.isArray(patch?.nodes) && patch.nodes.some((n) => n.t === "instout");
  let g: Session;
  if (isPure) {
    g = blankRack(patch.name || "Audition");
    replaceInstrument(g, 0, patch);
  } else {
    g = Object.assign(blankRack(), structuredClone(patch));
  }
  g.bars = 2;
  g.bpm = style === "Sequence" ? 132 : 112;
  g.clip = true;
  g.volume = 0.72;
  g.notes = [[], []];
  g.drums = blankRack().drums;
  delete g.patterns;
  delete g.kit;
  delete g.loop;
  populatePatchNotes(g, style);
  return g;
}

function populatePatchNotes(g: Session, style: string): void {
  const add = (t: number, p: number, l: number, v = 0.82) => g.notes[0].push([t, p, l, v]);
  if (style === "Rack") {
    add(0, 48, 30, 0.9);
    return;
  }
  if (style === "Hit") {
    add(0, 36, 6, 0.92);
    return;
  }
  if (style === "Sequence") {
    add(0, 48, 21);
    return;
  }
  if (style === "Arp") {
    for (const p of [48, 55, 60, 63]) add(0, p, 21);
    return;
  }
  if (["Pads", "Evolving", "Textures", "Chord"].includes(style)) {
    for (const [i, p] of [48, 55, 63].entries()) add(i * 0.48, p, 15 - i * 0.48, 0.74);
    return;
  }
  const root = style === "Bass" ? 42 : 60;
  add(0, root, 2, 0.68);
  add(2.5, root + 7, 1.6, 0.93);
  add(4.5, root + 3, 1.5, 0.76);
  add(6.5, root + 12, 4, 0.86);
}

function buildFxAuditionPlan(doc: Record<string, unknown>, style: string): AuditionRenderPlan {
  const g = buildCleanPolyVoice("FX Source", 3);
  g.bars = 2;
  g.bpm = 112;
  g.clip = true;
  if (style === "Hit") {
    g.notes[0] = [
      [0, 48, 1.5, 0.9],
      [6, 55, 1.5, 0.85],
    ];
  } else {
    g.notes[0] = [
      [0, 48, 5, 0.78],
      [1.5, 55, 4.5, 0.82],
      [3, 63, 5, 0.86],
      [10, 60, 3, 0.74],
    ];
  }
  replaceEffectRack(g, { kind: "send", bus: "A" }, doc.fx as Patch);
  strips(g).p.MainSendA = 0.88;
  return { session: g, seconds: 3.1 };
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
    g.notes[0] = [
      [0, 48, 4, 0.8],
      [4, 55, 4, 0.82],
      [8, 60, 6, 0.85],
    ];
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
  style = "Keys"
): AuditionRenderPlan {
  const kind = doc.kind as string;
  if (kind === "patch") {
    return {
      session: buildPatchAuditionSession(doc.patch as Patch, style),
      seconds: styleDuration(style),
    };
  }
  if (kind === "fx") return buildFxAuditionPlan(doc, style);
  if (kind === "kit") return buildKitAuditionPlan(doc);
  if (kind === "project") return buildProjectAuditionPlan(doc);
  if (kind === "sketch") return buildSketchAuditionPlan(doc);
  if (kind === "notes") return buildNotesAuditionPlan(doc);
  if (kind === "drums") return buildDrumsAuditionPlan(doc);
  throw Error("Unsupported preview document kind " + kind);
}
