import type { DrumRow, Note, Patch } from "../engine/model";
import type {
  ArrangementPreviewModel,
  DrumsPreviewModel,
  KitPreviewModel,
  NotesPreviewModel,
  PreviewDrumRow,
  PreviewKitPad,
  PreviewNoteRect,
  PreviewTimelineLane,
} from "./seedbankPreviewModel";

const TERMINAL_TYPES = new Set([
  "out",
  "instout",
  "strips",
  "note",
  "kit",
  "fxin",
  "fxout",
  "summer",
]);

const DRUM_SOUNDS = ["Kick", "Snare", "CHH", "OHH", "Tom", "Clap", "Rim", "Perc"];
const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const ACCENTS = ["mint", "amber", "violet", "cyan", "rose"] as const;

function midiToLabel(midi: number): string {
  const n = Math.max(0, Math.min(127, Math.round(midi)));
  return `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`;
}

function asRecord(val: unknown): Record<string, unknown> | undefined {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : undefined;
}

function pickNumber(fallback: number, ...candidates: unknown[]): number {
  for (const c of candidates) {
    if (typeof c === "number" && Number.isFinite(c)) return c;
  }
  return fallback;
}

function pickString(fallback: string, ...candidates: unknown[]): string {
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return fallback;
}

function unwrapNoteList(val: unknown): Note[] | null {
  if (!Array.isArray(val) || val.length === 0) return null;
  const first = val[0];
  if (Array.isArray(first) && typeof first[0] === "number") return val as Note[];
  if (Array.isArray(first) && Array.isArray(first[0])) return first as Note[];
  return null;
}

function expandPatternBank(
  bank: Record<string, unknown>,
  orderRaw: unknown,
  beatsPerBar: number
): Note[] {
  const order =
    Array.isArray(orderRaw) && orderRaw.length > 0 ? orderRaw : Object.keys(bank).map(Number);
  const out: Note[] = [];
  order.forEach((slotId, barIdx) => {
    const barNotes = bank[String(slotId)];
    if (!Array.isArray(barNotes)) return;
    const offset = barIdx * beatsPerBar;
    for (const n of barNotes) {
      if (Array.isArray(n) && typeof n[0] === "number") {
        out.push([n[0] + offset, n[1], n[2], n[3], n[4]]);
      }
    }
  });
  return out;
}

function readFirstPatternNotes(patterns: unknown): Note[] {
  if (!Array.isArray(patterns) || patterns.length === 0) return [];
  const first = patterns[0];
  return unwrapNoteList(first) ?? unwrapNoteList(asRecord(first)?.notes) ?? [];
}

function readRawNotes(container: Record<string, unknown> | undefined, beatsPerBar = 4): Note[] {
  if (!container) return [];
  const direct = unwrapNoteList(container.notes);
  if (direct) return direct;

  const patObj = asRecord(container.patterns);
  const bank = asRecord(patObj?.bank);
  if (bank) return expandPatternBank(bank, patObj?.order, beatsPerBar);
  return readFirstPatternNotes(container.patterns);
}

function readMeter(
  doc: Record<string, unknown> | undefined,
  fallback?: Record<string, unknown>
): [number, number] {
  const m = doc?.meter ?? fallback?.meter;
  if (Array.isArray(m) && typeof m[0] === "number" && typeof m[1] === "number") {
    return [Math.max(1, m[0]), Math.max(1, m[1])];
  }
  return [4, 4];
}

function computePitchBounds(notes: PreviewNoteRect[]): [number, number] {
  if (notes.length === 0) return [48, 72];
  let minPitch = Math.min(...notes.map((n) => n.pitch)) - 2;
  let maxPitch = Math.max(...notes.map((n) => n.pitch)) + 2;
  if (maxPitch - minPitch < 12) {
    const mid = Math.round((minPitch + maxPitch) / 2);
    minPitch = mid - 6;
    maxPitch = mid + 6;
  }
  return [minPitch, maxPitch];
}

export function extractNotesModel(
  container: Record<string, unknown> | undefined,
  rootDoc?: Record<string, unknown>,
  maxBars = 4
): NotesPreviewModel {
  const [beatsPerBar] = readMeter(container, rootDoc);
  const raw = readRawNotes(container, beatsPerBar);
  const maxEndBeat = raw.reduce(
    (acc, n) => Math.max(acc, (Number(n[0]) || 0) + Math.max(0.125, Number(n[2]) || 0.25)),
    beatsPerBar
  );
  const explicitBars = pickNumber(0, container?.bars, rootDoc?.bars);
  const totalBars = Math.max(
    1,
    Math.ceil(Math.max(explicitBars * beatsPerBar, maxEndBeat) / beatsPerBar)
  );
  const visibleBars = Math.min(totalBars, maxBars);
  const maxBeat = visibleBars * beatsPerBar;

  const visibleNotes = raw
    .filter((n) => (Number(n[0]) || 0) < maxBeat)
    .map((n) => {
      const start = Number(n[0]) || 0;
      return {
        start,
        pitch: Number(n[1]) || 60,
        length: Math.min(Math.max(0.125, Number(n[2]) || 0.25), maxBeat - start),
        velocity: Math.max(0.2, Math.min(1, Number(n[3]) || 0.8)),
      };
    });

  const [minPitch, maxPitch] = computePitchBounds(visibleNotes);
  return {
    kind: "notes",
    notes: visibleNotes,
    visibleBars,
    totalBars,
    beatsPerBar,
    minPitch,
    maxPitch,
    lowLabel: midiToLabel(minPitch),
    highLabel: midiToLabel(maxPitch),
    totalNotes: raw.length,
  };
}

function readDrumBank(dp: unknown): DrumRow[] {
  const dpObj = asRecord(dp);
  const bank = asRecord(dpObj?.bank);
  if (!bank) return [];
  const order = Array.isArray(dpObj?.order) ? dpObj.order : [];
  const firstId = order.length > 0 ? order[0] : Object.keys(bank)[0];
  const rows = bank[String(firstId)];
  return Array.isArray(rows) ? (rows as DrumRow[]) : [];
}

function readDrumPatternArray(dp: unknown): DrumRow[] {
  if (!Array.isArray(dp) || dp.length === 0) return [];
  const pat = dp[0];
  if (Array.isArray(pat)) return pat as DrumRow[];
  const patDrums = asRecord(pat)?.drums;
  return Array.isArray(patDrums) ? (patDrums as DrumRow[]) : [];
}

function readRawDrums(container: unknown): DrumRow[] {
  if (!container) return [];
  if (Array.isArray(container)) return container as DrumRow[];
  const obj = asRecord(container);
  if (!obj) return [];
  if (Array.isArray(obj.drums)) return obj.drums as DrumRow[];
  const fromBank = readDrumBank(obj.drumPatterns);
  return fromBank.length > 0 ? fromBank : readDrumPatternArray(obj.drumPatterns);
}

export function extractDrumsModel(container: unknown, maxRows = 6): DrumsPreviewModel {
  const raw = readRawDrums(container);
  const nonEmpty = raw.filter((r) => Array.isArray(r?.hits) && r.hits.some((h) => Number(h) > 0));
  const source = nonEmpty.length > 0 ? nonEmpty : raw;
  const chosen = source.slice(0, maxRows);
  const longest = Math.max(16, ...chosen.map((r) => (Array.isArray(r.hits) ? r.hits.length : 16)));
  const stepCount = Math.min(32, longest);

  const rows: PreviewDrumRow[] = chosen.map((r, idx) => {
    const soundIdx = typeof r.sound === "number" ? r.sound : idx;
    const rawHits = Array.isArray(r.hits) ? r.hits : [];
    const steps = Array.from({ length: stepCount }, (_, i) => {
      const v = Number(rawHits[i] ?? 0);
      return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
    });
    return { label: DRUM_SOUNDS[soundIdx % DRUM_SOUNDS.length] ?? `Pad ${idx + 1}`, steps };
  });

  return { kind: "drums", rows, stepCount, hiddenRows: Math.max(0, source.length - rows.length) };
}

function classifyKitPad(rawPad: Record<string, unknown> | undefined, index: number): PreviewKitPad {
  if (!rawPad) return { index, name: "", mode: "empty", choke: 0, level: 0 };
  const patch = asRecord(rawPad.patch) as Partial<Patch> | undefined;
  const nodes = Array.isArray(patch?.nodes) ? patch.nodes : [];
  const dsp = nodes.filter((n) => n && !TERMINAL_TYPES.has(n.t));
  let mode: PreviewKitPad["mode"] = "synth";
  if (dsp.length === 0) mode = "empty";
  else if (dsp.length === 1 && dsp[0].t === "sampler") mode = "sample";

  const fallbackName = mode === "empty" ? "" : `Pad ${index + 1}`;
  return {
    index,
    name: pickString(fallbackName, patch?.name),
    mode,
    choke: pickNumber(0, rawPad.choke),
    level: Math.max(0, Math.min(1, pickNumber(0.8, rawPad.level))),
  };
}

export function extractKitModel(kit: Record<string, unknown> | undefined): KitPreviewModel {
  const rawPads = Array.isArray(kit?.pads) ? kit.pads : [];
  const pads = Array.from({ length: 16 }, (_, index) =>
    classifyKitPad(asRecord(rawPads[index]), index)
  );
  const bus = asRecord(kit?.bus) as Partial<Patch> | undefined;
  const hasBusFx = Array.isArray(bus?.nodes)
    ? bus.nodes.some((n) => n && !TERMINAL_TYPES.has(n.t))
    : false;
  return { kind: "kit", pads, activePads: pads.filter((p) => p.mode !== "empty").length, hasBusFx };
}

function notesToClips(notes: Note[], visibleBars: number, beatsPerBar: number) {
  const totalBeats = visibleBars * beatsPerBar;
  const clips: Array<{ start: number; end: number; intensity: number }> = [];
  for (let bar = 0; bar < visibleBars; bar++) {
    const b0 = bar * beatsPerBar;
    const b1 = (bar + 1) * beatsPerBar;
    const inBar = notes.filter((n) => Number(n[0]) >= b0 && Number(n[0]) < b1);
    if (inBar.length === 0) continue;
    const minS = Math.min(...inBar.map((n) => Number(n[0])));
    const maxE = Math.min(
      b1,
      Math.max(...inBar.map((n) => Number(n[0]) + Math.max(0.25, Number(n[2]) || 0.25)))
    );
    clips.push({
      start: minS / totalBeats,
      end: Math.max((minS + 0.35) / totalBeats, maxE / totalBeats),
      intensity: Math.min(1, 0.45 + inBar.length * 0.08),
    });
  }
  return clips;
}

function drumsToClips(rows: DrumRow[], visibleBars: number) {
  const activeSteps = rows.reduce(
    (sum, r) => sum + (Array.isArray(r.hits) ? r.hits.filter((h) => Number(h) > 0).length : 0),
    0
  );
  if (activeSteps === 0) return [];
  return Array.from({ length: visibleBars }, (_, bar) => ({
    start: (bar + 0.04) / visibleBars,
    end: (bar + 0.96) / visibleBars,
    intensity: Math.min(1, 0.5 + activeSteps * 0.03),
  }));
}

function hasActiveRackNodes(rack: unknown): boolean {
  const r = asRecord(rack) as Partial<Patch> | undefined;
  return Array.isArray(r?.nodes) && r.nodes.some((n) => !TERMINAL_TYPES.has(n.t));
}

function collectFxKeys(fxObj: Record<string, unknown> | undefined, names: Set<string>) {
  if (!fxObj) return;
  for (const [bus, rack] of Object.entries(fxObj)) {
    if (hasActiveRackNodes(rack)) names.add(`Send ${bus.toUpperCase()}`);
  }
}

function collectSendNames(patchDoc?: Record<string, unknown>, doc?: Record<string, unknown>) {
  const names = new Set<string>();
  collectFxKeys(asRecord(patchDoc?.fx), names);
  collectFxKeys(asRecord(doc?.fx), names);
  if (names.size === 0 && pickNumber(0, patchDoc?.send, doc?.send) > 0.01) names.add("Send A");
  return [...names].slice(0, 3);
}

function clampLevel(val: unknown, fallback: number): number {
  return Math.max(0.15, Math.min(1, pickNumber(fallback, val)));
}

function buildExtraLanes(
  sketchDoc: Record<string, unknown> | undefined,
  doc: Record<string, unknown> | undefined,
  isProject: boolean,
  visibleBars: number,
  beatsPerBar: number
): PreviewTimelineLane[] {
  const tracks = Array.isArray(sketchDoc?.tracks) ? sketchDoc.tracks : [];
  const instruments = Array.isArray(doc?.instruments) ? doc.instruments : [];
  return Array.from({ length: Math.max(tracks.length, instruments.length) }, (_, idx) => {
    const tr = asRecord(tracks[idx]);
    const inst = asRecord(instruments[idx]);
    const instPatch = asRecord(inst?.patch);
    return {
      name: pickString(`Track ${idx + 2}`, instPatch?.name, tr?.notesName),
      accent: ACCENTS[(idx + 2) % ACCENTS.length],
      clips: notesToClips(readRawNotes(tr ?? inst, beatsPerBar), visibleBars, beatsPerBar),
      level: isProject ? clampLevel(instPatch?.level, 0.72) : undefined,
    };
  });
}

function buildMainLane(
  sketchDoc: Record<string, unknown> | undefined,
  patchDoc: Record<string, unknown> | undefined,
  doc: Record<string, unknown> | undefined,
  isProject: boolean,
  visibleBars: number,
  beatsPerBar: number
): PreviewTimelineLane {
  const mainNotes = readRawNotes(asRecord(sketchDoc?.notes) ?? sketchDoc, beatsPerBar);
  return {
    name: isProject ? pickString("Main Synth", patchDoc?.name, doc?.name) : "Main",
    accent: "mint",
    clips: notesToClips(mainNotes, visibleBars, beatsPerBar),
    level: isProject ? clampLevel(patchDoc?.level, 0.78) : undefined,
  };
}

function maybeDrumLane(
  sketchDoc: Record<string, unknown> | undefined,
  doc: Record<string, unknown> | undefined,
  isProject: boolean,
  visibleBars: number
): PreviewTimelineLane[] {
  const drumRows = readRawDrums(sketchDoc?.drums ?? sketchDoc);
  if (drumRows.length === 0) return [];
  return [
    {
      name: pickString("Drums", asRecord(doc?.kit)?.kitName),
      accent: "amber",
      clips: drumsToClips(drumRows, visibleBars),
      level: isProject ? 0.82 : undefined,
    },
  ];
}

export function extractArrangementModel(
  doc: Record<string, unknown> | undefined,
  kind: "sketch" | "project"
): ArrangementPreviewModel {
  const isProject = kind === "project";
  const sketchDoc = isProject ? (asRecord(doc?.sketch) ?? doc) : doc;
  const patchDoc = isProject ? asRecord(doc?.patch) : undefined;
  const [beatsPerBar, beatUnit] = readMeter(sketchDoc, doc);
  const totalBars = Math.max(1, Math.round(pickNumber(2, sketchDoc?.bars, doc?.bars)));
  const visibleBars = Math.min(totalBars, 4);

  const lanes = [
    buildMainLane(sketchDoc, patchDoc, doc, isProject, visibleBars, beatsPerBar),
    ...buildExtraLanes(sketchDoc, doc, isProject, visibleBars, beatsPerBar),
    ...maybeDrumLane(sketchDoc, doc, isProject, visibleBars),
  ];

  return {
    kind,
    lanes: lanes.slice(0, 4),
    visibleBars,
    totalBars,
    bpm: Math.round(pickNumber(120, sketchDoc?.bpm, doc?.bpm)),
    meter: `${beatsPerBar}/${beatUnit}`,
    sendNames: collectSendNames(patchDoc, doc),
    hiddenLanes: Math.max(0, lanes.length - 4),
  };
}
