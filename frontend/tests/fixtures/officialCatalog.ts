import type { Patch, Session } from "../../src/engine/model";
import { documentOf } from "../../src/documents/documents";
import type { ShareDocumentKind } from "../../src/documents/documentKinds";
import { extractSendEffect, replaceEffectRack } from "../../src/library/effectRack";
import { ensureKit } from "../../src/library/kit";
import { addSend, sketch } from "../../src/library/sketch";
import { upgrade } from "../../src/sequencing/rhythm";
import { instruments } from "./instruments";
import {
  buildCathedralHallFx,
  buildResonatorDrumPad,
  buildSlapbackFx,
  buildWideChorusFx,
} from "./officialFxFixtures";
import { normalizeTags, slugifyOfficial, stabilizeSession } from "./officialStabilize";
import { bloom, copperBells, factory, pollen, preset } from "./presets";

export interface OfficialCatalogSeedItem {
  slug: string;
  kind: ShareDocumentKind;
  title: string;
  summary: string;
  category: string;
  auditionStyle: string;
  playHint: string;
  tags: string[];
  sortRank: number;
  doc: Record<string, unknown>;
}

function buildHybridKitSession(chorusFx: Patch): Session {
  const g = stabilizeSession(bloom());
  ensureKit(g);
  g.kit.kitName = "Hybrid Modular Kit";
  g.kit.pads[4].patch = buildResonatorDrumPad();
  replaceEffectRack(g, { kind: "kitBus" }, chorusFx);
  return stabilizeSession(g);
}

function buildDaybreakWithGroove(): Session {
  const g = stabilizeSession(bloom());
  g.drums[0].hits = [0, 36, 60];
  g.drums[2].hits = [12, 24, 36, 48, 72, 84];
  g.drums[5].hits = [24, 72];
  return g;
}

function upgradeStudioSession(g: Session, withSend = false): Session {
  const upgraded = sketch(upgrade(g));
  if (withSend) addSend(upgraded, g.send ?? 0.35);
  return stabilizeSession(upgraded);
}

function factoryProjectRows(): Array<[string, Session, string, string, string[], number]> {
  return [
    [
      "Daybreak",
      buildDaybreakWithGroove(),
      "Ambient & Bell",
      "Three-voice FM bell chord motif with studio drum groove and stereo send delay.",
      ["fm", "ambient", "drums", "delay"],
      1,
    ],
    [
      "Copper Bells",
      stabilizeSession(copperBells()),
      "Generative",
      "Turing register and Bernoulli gate feeding a struck modal resonator into tape echo.",
      ["generative", "resonator", "bells", "turing"],
      2,
    ],
    [
      "Acid Bloom",
      upgradeStudioSession(factory()),
      "Generative",
      "Euclidean pulse and chaotic sample-and-hold quantized into a wavefolded bassline.",
      ["acid", "euclidean", "chaos", "generative"],
      3,
    ],
    [
      "Pollen Drift",
      upgradeStudioSession(pollen()),
      "Expressive",
      "Wave-terrain lead shaped by per-note slur, accent, velocity, and staccato mappings.",
      ["terrain", "expressive", "slur", "accent"],
      4,
    ],
    [
      "Glasshouse",
      upgradeStudioSession(preset("complex"), true),
      "Polyphonic",
      "Four-voice Duplex FM chord progression with four macro controls and synced LFO sway.",
      ["fm", "polyphonic", "macro", "chords"],
      5,
    ],
    [
      "Root Choir",
      upgradeStudioSession(preset("mycelium"), true),
      "Polyphonic",
      "Coupled Mycelium oscillator network playing warm four-voice sustained harmonies.",
      ["mycelium", "network", "polyphonic", "macro"],
      6,
    ],
  ];
}

function projectItems(): OfficialCatalogSeedItem[] {
  return factoryProjectRows().map(([title, session, category, summary, tags, sortRank]) => ({
    slug: slugifyOfficial(title) + "-project",
    kind: "project",
    title,
    summary,
    category,
    auditionStyle: "Project",
    playHint: "Press Play to hear the full arrangement",
    tags: normalizeTags(tags),
    sortRank,
    doc: documentOf(session, "project", title),
  }));
}

function patchItems(): OfficialCatalogSeedItem[] {
  const studyItems: OfficialCatalogSeedItem[] = factoryProjectRows().map(
    ([title, session, category, summary, tags, sortRank]) => ({
      slug: slugifyOfficial(title),
      kind: "patch",
      title,
      summary,
      category,
      auditionStyle: category === "Polyphonic" ? "Chord" : "Keys",
      playHint: "Play notes or run generator",
      tags: normalizeTags(tags),
      sortRank,
      doc: documentOf(session, "patch", title),
    })
  );
  for (const [idx, inst] of instruments.entries()) {
    const session = stabilizeSession(inst.create());
    studyItems.push({
      slug: slugifyOfficial(inst.name),
      kind: "patch",
      title: inst.name,
      summary: inst.desc,
      category: inst.group,
      auditionStyle: inst.style || "Rack",
      playHint: inst.meta || "Hold a note",
      tags: normalizeTags(inst.tags),
      sortRank: 10 + idx,
      doc: documentOf(session, "patch", inst.name),
    });
  }
  const extraPatches: Array<[string, Session, string, string, string[], number]> = [
    [
      "Confluence",
      upgradeStudioSession(preset("confluence")),
      "Voices",
      "Three-voice unison FM folded through a velocity-driven post-voice sum wavefolder.",
      ["voices", "unison", "fold", "fm"],
      30,
    ],
    [
      "Prism",
      upgradeStudioSession(preset("prism")),
      "Voices",
      "Fixed-pitch shared Duplex drone split across three per-voice keytracked filter cutoffs.",
      ["drone", "filter", "voices", "fm"],
      31,
    ],
  ];
  for (const [title, session, category, summary, tags, sortRank] of extraPatches) {
    studyItems.push({
      slug: slugifyOfficial(title),
      kind: "patch",
      title,
      summary,
      category,
      auditionStyle: "Chord",
      playHint: "Play a triad to hear voice reduction",
      tags: normalizeTags(tags),
      sortRank,
      doc: documentOf(session, "patch", title),
    });
  }
  return studyItems;
}

function fxItems(wideChorus: Patch): OfficialCatalogSeedItem[] {
  const copperTape = extractSendEffect(stabilizeSession(copperBells()), "A", "Copper Tape Echo");
  const cathedral = buildCathedralHallFx();
  const slapback = buildSlapbackFx();
  return [
    {
      slug: "copper-tape-echo",
      kind: "fx",
      title: "Copper Tape Echo",
      summary: "Aged stereo sync delay with cross-feedback from Copper Bells.",
      category: "Delay & Echo",
      auditionStyle: "Pluck",
      playHint: "Load onto Send A/B/C or Kit bus",
      tags: normalizeTags(["delay", "tape", "stereo", "echo"]),
      sortRank: 40,
      doc: { voltaflora: 1, kind: "fx", name: "Copper Tape Echo", fx: copperTape },
    },
    {
      slug: "cathedral-hall",
      kind: "fx",
      title: "Cathedral Hall",
      summary: "Slowly swept stereo pre-filter feeding an expansive damped hall reverb.",
      category: "Reverb & Space",
      auditionStyle: "Chord",
      playHint: "Load onto Send A/B/C for lush tails",
      tags: normalizeTags(["reverb", "hall", "space", "filter"]),
      sortRank: 41,
      doc: { voltaflora: 1, kind: "fx", name: "Cathedral Hall", fx: cathedral },
    },
    {
      slug: "wide-ensemble-chorus",
      kind: "fx",
      title: "Wide Ensemble Chorus",
      summary: "Subtle stereo phaser into wide BBD chorus for pads and drum buses.",
      category: "Modulation FX",
      auditionStyle: "Chord",
      playHint: "Widens synths on Send B or glues Kit bus",
      tags: normalizeTags(["chorus", "phaser", "stereo", "ensemble"]),
      sortRank: 42,
      doc: { voltaflora: 1, kind: "fx", name: "Wide Ensemble Chorus", fx: wideChorus },
    },
    {
      slug: "saturated-slapback",
      kind: "fx",
      title: "Saturated Slapback",
      summary: "Mono-input wavefolder saturation into tight cross-panned slapback echo.",
      category: "Delay & Echo",
      auditionStyle: "Hit",
      playHint: "Punchy send or drum bus grit",
      tags: normalizeTags(["slapback", "saturation", "fold", "delay"]),
      sortRank: 43,
      doc: { voltaflora: 1, kind: "fx", name: "Saturated Slapback", fx: slapback },
    },
  ];
}

function kitItems(wideChorus: Patch): OfficialCatalogSeedItem[] {
  const daybreak = buildDaybreakWithGroove();
  const hybrid = buildHybridKitSession(wideChorus);
  return [
    {
      slug: "studio-acoustic-kit",
      kind: "kit",
      title: "Studio Acoustic Kit",
      summary: "Eight-pad recorded studio acoustic drum kit with natural choke groups.",
      category: "Acoustic Kits",
      auditionStyle: "Groove",
      playHint: "Replaces the active drum kit pads",
      tags: normalizeTags(["acoustic", "drums", "samples", "studio"]),
      sortRank: 50,
      doc: documentOf(daybreak, "kit", "Studio Acoustic Kit"),
    },
    {
      slug: "hybrid-modular-kit",
      kind: "kit",
      title: "Hybrid Modular Kit",
      summary: "Studio kit augmented with a three-module modal resonator tom and chorused kit bus.",
      category: "Hybrid Kits",
      auditionStyle: "Groove",
      playHint: "Includes multi-module synth pad and bus FX",
      tags: normalizeTags(["hybrid", "resonator", "drums", "chorus"]),
      sortRank: 51,
      doc: documentOf(hybrid, "kit", "Hybrid Modular Kit"),
    },
  ];
}

function musicItems(): OfficialCatalogSeedItem[] {
  const daybreak = buildDaybreakWithGroove();
  const glasshouse = upgradeStudioSession(preset("complex"), true);
  const pollenSession = upgradeStudioSession(pollen());
  return [
    {
      slug: "daybreak-sequence",
      kind: "sketch",
      title: "Daybreak Sequence",
      summary: "Melodic bell phrase paired with a syncopated kick, hat, and handclap beat.",
      category: "Sequences",
      auditionStyle: "Sequence",
      playHint: "Loads notes, drums, meter, and tempo",
      tags: normalizeTags(["melodic", "groove", "sequence"]),
      sortRank: 60,
      doc: documentOf(daybreak, "sketch", "Daybreak Sequence"),
    },
    {
      slug: "glasshouse-progression",
      kind: "notes",
      title: "Glasshouse Progression",
      summary: "Three-chord minor seventh harmonic progression voiced for polyphonic pads.",
      category: "Chord Clips",
      auditionStyle: "Chord",
      playHint: "Loads into the selected instrument track",
      tags: normalizeTags(["chords", "harmony", "polyphonic"]),
      sortRank: 70,
      doc: documentOf(glasshouse, "notes", "Glasshouse Progression"),
    },
    {
      slug: "pollen-articulations",
      kind: "notes",
      title: "Pollen Articulations",
      summary: "Sixteenth-note bass/lead riff showcasing slurs, accents, and staccato gates.",
      category: "Lead & Bass Clips",
      auditionStyle: "Lead",
      playHint: "Try with expressive velocity/slur patches",
      tags: normalizeTags(["riff", "slur", "accent", "staccato"]),
      sortRank: 71,
      doc: documentOf(pollenSession, "notes", "Pollen Articulations"),
    },
    {
      slug: "broken-studio-groove",
      kind: "drums",
      title: "Broken Studio Groove",
      summary: "Syncopated broken-beat kick, hat, and handclap pattern in 4/4.",
      category: "Drum Patterns",
      auditionStyle: "Groove",
      playHint: "Loads into the drum sequencer rows",
      tags: normalizeTags(["groove", "syncopated", "beats"]),
      sortRank: 80,
      doc: documentOf(daybreak, "drums", "Broken Studio Groove"),
    },
  ];
}

export function buildOfficialCatalogSeeds(): OfficialCatalogSeedItem[] {
  const wideChorus = buildWideChorusFx();
  return [
    ...projectItems(),
    ...patchItems(),
    ...fxItems(wideChorus),
    ...kitItems(wideChorus),
    ...musicItems(),
  ];
}
