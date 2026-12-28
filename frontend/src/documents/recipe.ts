import type { Session, Patch } from "../engine/model";
import { defaults as voiceDefaults } from "../engine/ensemble";
import { make } from "../modules/modules";
import { ensureKit } from "../library/kit";
import {
  defaultEffectTarget,
  type EffectTarget,
  emptyEffectRack,
  extractEffectRack,
  isPureEffectRack,
} from "../library/effectRack";
import { addInstrument, instrumentAt, instrumentCount } from "../library/multiInstrument";
import { patchOf, parseJSON, documentOf, blankRack, decodeJSON, labels, nameOf } from "./documents";
import { upgradeDelayText } from "./delayUpgrade";
import { writeRack, rackReader, literal, number } from "./rackText";
import { writeMusic, musicReader } from "./musicText";
import { collectRigEntries, isRigHeader, parseRigLines, writeRigSections } from "./rigText";

function emptyPureInstrument(name: string): Patch {
  return {
    name,
    label: name,
    nodes: [make("instout", "instout")],
    wires: [],
    mods: [],
    lanes: [[], []],
    groups: [],
    settings: { ...voiceDefaults },
    generator: {},
  };
}

/** An instrument, with the Seedbank patch it came from. */
function writeInstrument(g: Patch): string[] {
  return [...(g.from ? ["From " + JSON.stringify(g.from)] : []), ...writeRack(g)];
}

function writeExtraProjectInstruments(lines: string[], g: Session): void {
  if (!Array.isArray(g.layers) || !g.layers.length) return;
  g.layers.forEach((layer, idx) => {
    const num = idx + 2;
    if (layer.compareBank === "B") lines.push("", "Instrument " + num + " bank B");
    lines.push(
      "",
      "Instrument " + num + " " + JSON.stringify(layer.name),
      ...writeInstrument(layer)
    );
    if (layer.comparison) {
      lines.push(
        "",
        "Alternate instrument " + num + " " + JSON.stringify(layer.comparison.name),
        ...writeInstrument(layer.comparison)
      );
    }
  });
}

function describeFxRecipe(
  g: Session,
  name: string | undefined,
  fxTarget: EffectTarget | null
): string {
  const resolvedName = name ?? nameOf(g, "fx", fxTarget);
  const fxGraph = isPureEffectRack(g)
    ? g
    : extractEffectRack(g, fxTarget ?? defaultEffectTarget(g), resolvedName);
  fxGraph.name = fxGraph.label = resolvedName;
  return (
    ["Voltaflora fx 1 " + JSON.stringify(resolvedName), ...writeRack(fxGraph)].join("\n") + "\n"
  );
}

function writeKitRecipeLines(lines: string[], g: Session, kind: string): void {
  if (!g.kit || (kind !== "kit" && kind !== "project")) return;
  if (kind === "project") lines.push("", "Kit " + JSON.stringify(g.kit.kitName));
  g.kit.pads.forEach(({ patch, level, pan, gate, choke }: any, i: number) =>
    lines.push(
      "",
      "Pad " + (i + 1) + " " + JSON.stringify({ name: patch.name, level, pan, gate, choke }),
      ...writeRack(patch)
    )
  );
  lines.push("", "Kit bus " + JSON.stringify(g.kit.bus.name), ...writeRack(g.kit.bus));
}

export function describe(
  g: Session,
  kind: string,
  name?: string,
  alternate: Patch | null = null,
  bank = "A",
  instrumentIndex = 0,
  fxTarget: EffectTarget | null = null
) {
  if (kind === "fx") return describeFxRecipe(g, name, fxTarget);
  if (kind === "kit" && !g.kit) {
    g = { ...g };
    ensureKit(g);
  }
  const targetSource =
    (kind === "notes" || kind === "patch") && instrumentIndex > 0
      ? ({ ...instrumentAt(g, instrumentIndex), bars: g.bars, meter: g.meter } as Session)
      : g;
  const resolvedName = name ?? nameOf(targetSource, kind);
  const lines = ["Voltaflora " + kind + " 1 " + JSON.stringify(resolvedName)];
  if (kind === "project") {
    lines.push("Master volume " + g.volume, "Active bank " + bank);
    if (instrumentCount(g) > 1) lines.push("Instruments " + instrumentCount(g));
    lines.push("", "Patch " + JSON.stringify(g.name), ...writeInstrument(g));
    if (alternate)
      lines.push(
        "",
        "Alternate patch " + JSON.stringify(alternate.name),
        ...writeInstrument(alternate)
      );
    writeExtraProjectInstruments(lines, g);
    lines.push("", "Sketch " + JSON.stringify(nameOf(g, "sketch")), ...writeMusic(g, kind));
  } else if (kind === "patch") lines.push(...writeInstrument(targetSource));
  else if (kind !== "kit") lines.push(...writeMusic(targetSource, kind));
  writeKitRecipeLines(lines, g, kind);
  if (kind === "project") writeRigSections(lines, g.rig);
  return lines.join("\n") + "\n";
}
function initDocumentTarget(
  kind: string,
  name: string
): {
  g: Session;
  part: string;
  readRack?: (line: string) => boolean;
  music?: ReturnType<typeof musicReader>;
} {
  const g = blankRack(name);
  if (kind === "fx") Object.assign(g, emptyEffectRack(name));
  if (kind === "patch" || kind === "fx") return { g, part: "patch", readRack: rackReader(g) };
  if (kind === "kit") {
    g.kit = { kitName: name, pads: [] };
    return { g, part: "music" };
  }
  const part = kind === "project" ? "project" : "music";
  return { g, part, music: musicReader(g, kind) };
}
// The example files are Markdown. Each carries its document in one fenced block.
export function fencedDocument(markdown: string) {
  const open = markdown.indexOf("```"),
    start = markdown.indexOf("\n", open) + 1,
    end = markdown.indexOf("\n```", start);
  return open < 0 || end < 0 ? markdown : markdown.slice(start, end);
}

function bindExtraRackSection(g: Session, line: string): ((cmd: string) => boolean) | null {
  let m = /^Instrument ([2-4]) (.+)$/i.exec(line);
  if (m && !/^notes$/i.test(m[2])) {
    const num = +m[1];
    while (instrumentCount(g) < num) addInstrument(g);
    const layer = g.layers[num - 2];
    Object.assign(layer, emptyPureInstrument(literal(m[2])));
    return rackReader(layer);
  }
  m = /^Alternate instrument ([2-4]) (.+)$/i.exec(line);
  if (m) {
    const num = +m[1];
    const layer = g.layers?.[num - 2];
    if (!layer) throw Error("Declare Instrument " + num + " before its alternate");
    const alt = emptyPureInstrument(literal(m[2]));
    layer.comparison = alt;
    return rackReader(alt);
  }
  return null;
}

function bindExtraProjectSection(
  g: Session,
  line: string
): ((cmd: string) => boolean) | "handled" | null {
  let m = /^Instruments ([2-4])$/i.exec(line);
  if (m) {
    const total = +m[1];
    while (instrumentCount(g) < total) addInstrument(g);
    return "handled";
  }
  m = /^Instrument ([2-4]) bank ([AB])$/i.exec(line);
  if (m) {
    const num = +m[1];
    while (instrumentCount(g) < num) addInstrument(g);
    g.layers[num - 2].compareBank = m[2].toUpperCase();
    return "handled";
  }
  return bindExtraRackSection(g, line);
}

export function readDocument(text: string) {
  if (typeof text !== "string" || text.length > 64000000)
    throw Error("Use a text or JSON document under 64 MB");
  const src = text.trim().replace(/^\x60\x60\x60[^\n]*\n([\s\S]*)\n\x60\x60\x60$/, "$1");
  if (src.startsWith("{")) return decodeJSON(src);
  let g,
    kind,
    name,
    part,
    readRack,
    music,
    alternate: Patch | null = null,
    bank = "A",
    hasSketch = false,
    rigStartIndex = -1;
  const lines = upgradeDelayText(src).split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    try {
      let m;
      if (!g) {
        m = /^Voltaflora (\w+) 1 (.+)$/i.exec(line);
        if (!m || !Object.hasOwn(labels, m[1].toLowerCase()))
          throw Error(
            'Start with Voltaflora patch 1 "Name" or a sketch, notes, drums or project header'
          );
        kind = m[1].toLowerCase();
        name = literal(m[2]);
        if (typeof name !== "string" || !name.trim() || name.length > 96)
          throw Error("Use a name with 1–96 characters");
        ({ g, part, readRack, music } = initDocumentTarget(kind, name));
        continue;
      }
      if (kind === "project" && hasSketch && isRigHeader(line)) {
        rigStartIndex = index;
        break;
      }
      if (kind === "project" && hasSketch && !g.kit && (m = /^Kit (".+")$/i.exec(line))) {
        g.kit = { kitName: literal(m[1]), pads: [] };
        continue;
      }
      if (g.kit) {
        if ((m = /^Pad (\d+) (.+)$/i.exec(line))) {
          if (+m[1] !== g.kit.pads.length + 1 || g.kit.bus || +m[1] > 32)
            throw Error("Number pads consecutively before the bus");
          const { name, level = 1, pan = 0, gate = 125, choke = 0 } = parseJSON(m[2]);
          const patch = blankRack(name);
          g.kit.pads.push({ patch, level, pan, gate, choke });
          readRack = rackReader(patch);
          continue;
        }
        if ((m = /^Kit bus (.+)$/i.exec(line))) {
          if (g.kit.bus) throw Error("Duplicate bus");
          g.kit.bus = blankRack(literal(m[1]));
          g.kit.bus.settings.voices = 1;
          g.kit.bus.wires = g.kit.bus.wires.filter((w: any) => w[1] !== "strips.Drums");
          readRack = rackReader(g.kit.bus);
          continue;
        }
        if ((g.kit.pads.length || g.kit.bus) && readRack!(line)) continue;
        throw Error("Expected Pad, Kit bus, or a rack command");
      }
      if (kind === "project") {
        if (!hasSketch) {
          const extra = bindExtraProjectSection(g, line);
          if (extra === "handled") continue;
          if (extra) {
            readRack = extra;
            part = "patch";
            continue;
          }
        }
        if ((m = /^Master volume (.+)$/i.exec(line))) {
          g.volume = number(m[1]);
          continue;
        }
        if ((m = /^Active bank ([AB])$/.exec(line))) {
          bank = m[1];
          continue;
        }
        if ((m = /^Patch (.+)$/i.exec(line))) {
          if (readRack || hasSketch) throw Error("Declare the main patch once before the sketch");
          g.name = g.label = literal(m[1]);
          readRack = rackReader(g);
          part = "patch";
          continue;
        }
        if ((m = /^Alternate patch (.+)$/i.exec(line))) {
          if (!readRack || hasSketch || alternate)
            throw Error("Declare the alternate after the main patch");
          alternate = blankRack(literal(m[1]));
          readRack = rackReader(alternate);
          continue;
        }
        if ((m = /^Sketch (.+)$/i.exec(line))) {
          if (!readRack || hasSketch) throw Error("Declare the sketch once after the patch");
          hasSketch = true;
          g.sketchName = literal(m[1]);
          part = "music";
          continue;
        }
      }
      if (part === "patch" && readRack!(line)) continue;
      if (part === "music" && music!.read(line)) continue;
      throw Error("Unknown " + part + " command “" + line.slice(0, 75) + "”");
    } catch (e: any) {
      throw Error("Line " + (index + 1) + " · " + e.message);
    }
  }
  if (!g) throw Error("Paste a Voltaflora document first.");
  if (kind === "project" && !hasSketch)
    throw Error("A project needs both Patch and Sketch sections.");
  music?.finish();
  if (g.kit) {
    if (!g.kit.bus || !g.kit.pads.length) throw Error("A kit needs pads and a Kit bus");
    for (const pad of g.kit.pads) pad.patch = patchOf(pad.patch);
    g.kit.bus = patchOf(g.kit.bus);
  }
  if (rigStartIndex >= 0) {
    g.rig = parseRigLines(collectRigEntries(lines, rigStartIndex), readDocument);
  }
  return documentOf(g, kind!, name, alternate, bank);
}
