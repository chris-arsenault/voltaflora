import { upgradeDelayText } from "../src/documents/delayUpgrade";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { agentTextToDocument, documentToAgentText, gunzipText } from "../src/documents/agentGzip";
import { documentOf, prepare } from "../src/documents/documents";
import { describe as describeText } from "../src/documents/recipe";
import { starterSession } from "../src/editor/starter";
import type { ModuleNode, Session } from "../src/engine/model";
import { extractInstrument, replaceInstrument } from "../src/library/instrumentRack";
import { addInstrument, removeInstrument } from "../src/library/multiInstrument";
import { addSend, removeChannel } from "../src/library/sketch";
import { isModuleName, moduleTitle, nameAllocator } from "../src/modules/moduleNames";
import { make } from "../src/modules/modules";
import { buildOfficialCatalogSeeds } from "./fixtures/officialCatalog";

const RANDOM_ID = /[a-z]_[0-9a-f]{8}|"id":"(?!n\d+")/;
const load = (text: string) =>
  prepare(starterSession(), agentTextToDocument(text), null, "A", null, 0).g as Session;
const roundTrip = (text: string) => documentToAgentText(agentTextToDocument(text));

test("every official document exports readable names and survives a reload unchanged", () => {
  for (const seed of buildOfficialCatalogSeeds()) {
    const text = documentToAgentText(seed.doc, seed.title);
    expect(text, seed.slug).not.toMatch(RANDOM_ID);
    expect(text, seed.slug).not.toContain("Rack lock");
    if (seed.kind === "patch" || seed.kind === "project")
      expect(roundTrip(text), seed.slug).toBe(text);
  }
});

test("the official patches as first stored load and export without changing a line", async () => {
  const path = fileURLToPath(
    new URL("../../db/migrations/003_gzip_agent_text.sql", import.meta.url)
  );
  const stored = [...(await readFile(path, "utf8")).matchAll(/'\\x(1f8b[0-9a-f]+)'::bytea/g)];
  const texts = await Promise.all(stored.map((m) => gunzipText(Buffer.from(m[1], "hex"))));
  const patches = texts.filter((text) => /^Voltaflora (patch|fx) /.test(text));
  expect(patches.length).toBeGreaterThanOrEqual(25);
  const changed: string[] = [];
  for (const text of patches) {
    const before = upgradeDelayText(text).split("\n").filter(Boolean);
    const after = roundTrip(text).split("\n").filter(Boolean);
    const lost = before.filter((line) => !after.includes(line));
    const gained = after.filter((line) => !before.includes(line));
    if (lost.length + gained.length)
      changed.push(
        [before[0], ...lost.map((l) => "- " + l), ...gained.map((l) => "+ " + l)].join("\n")
      );
  }
  expect(changed.join("\n\n")).toBe("");
});

const LEGACY = [
  'Voltaflora patch 1 "Old"',
  "Voices 4",
  "Unison 1",
  "Send A sendin_0a1b2c3d sendout_4e5f6071",
  "Add osc as osc_11111111",
  "Add osc as osc_22222222",
  "Add filter as bass-filter",
  "Add delay as delay_33333333 in A",
  "Set osc_22222222.Tune to 7 st",
  "Connect note.Pitch to osc_11111111.Pitch",
  "Connect osc_11111111.Out to bass-filter.In",
  "Connect bass-filter.Out to instrument",
  "Connect sendin_0a1b2c3d.Mono to delay_33333333.In",
  "Connect delay_33333333.Out to sendout_4e5f6071.In",
  "Map note.Velocity to bass-filter.Cutoff by 0.3",
  "Automate osc_22222222.Tune Linear [[0,0.5],[1,0.6]]",
  'Rack limits {"osc_22222222.Tune":[10,20]}',
  'Rack variations [{"osc_22222222":{"Tune":0.4}}]',
  'Rack locks ["osc_22222222.Tune"]',
  "Rack lockInit true",
].join("\n");

const wholeRack = (text: string) =>
  describeText(prepare(starterSession(), agentTextToDocument(text)).g as Session, "patch");

test("random ids in an earlier document are renamed everywhere they are used", () => {
  const text = wholeRack(LEGACY);
  expect(text).not.toMatch(RANDOM_ID);
  for (const line of [
    "Send A",
    "Add osc",
    "Add osc as osc2",
    "Add filter as bass-filter",
    "Add delay in A",
    "Set osc2.Tune to 7",
    "Connect osc.Out to bass-filter.In",
    "Connect Ain.Mono to delay.In",
    "Connect delay.Out to Aout.In",
    "Map note.Velocity to bass-filter.Cutoff by 0.3",
    "Automate osc2.Tune Linear [[0,0.5],[1,0.6]]",
    'Rack limits {"osc2.Tune":[10,20]}',
    'Rack variations [{"osc2":{"Tune":0.4}}]',
    'Rack locks ["osc2.Tune"]',
  ])
    expect(text.split("\n")).toContain(line);
  expect(wholeRack(text)).toBe(text);
});

test("a saved file with nicknames and random instrument ids still opens", () => {
  const g = load('Voltaflora patch 1 "One"\nAdd osc\nConnect osc.Out to instrument');
  addInstrument(g);
  addInstrument(g);
  const doc = documentOf(g, "project", "Song");
  doc.patch.nodes.find((n: ModuleNode) => n.id === "osc").alias = "lead";
  doc.instruments[0].patch.track = "trk_aaaaaaaa";
  doc.instruments[1].patch.track = "trk_bbbbbbbb";
  doc.sketch.drums.drums[0].target = "trk_bbbbbbbb";
  const next = prepare(starterSession(), doc).g as Session;
  expect(next.nodes.map((n) => n.id)).toContain("lead");
  expect(next.wires).toContainEqual(["lead.Out", "strips.Main"]);
  expect(next.layers.map((l) => l.track)).toEqual(["track2", "track3"]);
  expect(next.drums[0].target).toBe("track3");
  expect(load(describeText(next, "project", "Song")).drums[0].target).toBe("track3");
});

test("a loaded patch keeps its names and the mixer gives way", () => {
  const g = load('Voltaflora patch 1 "One"\nAdd osc\nConnect osc.Out to instrument');
  removeChannel(g, "A");
  addSend(g, 0.3, "chorus", "A");
  g.lanes[0].push({
    dest: "chorus.Mix",
    on: true,
    shape: "Linear",
    points: [
      [0, 0],
      [1, 1],
    ],
  });
  const incoming = extractInstrument(
    load(
      'Voltaflora patch 1 "Wide"\nAdd osc\nAdd chorus\nConnect osc.Out to chorus.In\nConnect chorus.Out to instrument'
    )
  );
  replaceInstrument(g, 0, incoming);
  const effect = g.nodes.find((n) => n.section === "A" && n.t === "chorus")!;
  expect(effect.id).toBe("chorus2");
  expect(g.wires).toContainEqual(["chorus.Out", "strips.Main"]);
  expect(g.wires).toContainEqual(["chorus2.Out", "Aout.In"]);
  expect(g.lanes[0][0].dest).toBe("chorus2.Mix");
  expect(extractInstrument(g).nodes.map((n) => n.id)).toEqual(incoming.nodes.map((n) => n.id));
});

test("removing an instrument keeps pads pointed at the instrument they followed", () => {
  const g = load('Voltaflora patch 1 "One"\nAdd osc\nConnect osc.Out to instrument');
  addInstrument(g);
  addInstrument(g);
  g.drums[0].target = "track3";
  g.drums[1].target = "track2";
  removeInstrument(g, 1);
  expect(g.layers.map((l) => l.track)).toEqual(["track2"]);
  expect(g.drums[0].target).toBe("track2");
  expect(g.drums[1].target).toBeUndefined();
});

test("names are the lowest free number and never shadow a built-in", () => {
  const next = nameAllocator(["filter", "filter3"]);
  expect([next("filter"), next("filter"), next("osc")]).toEqual(["filter2", "filter4", "osc"]);
  for (const bad of ["note", "pad3", "strips", "Ain", "constructor", "2osc", "a.b", "instrument"])
    expect(isModuleName(bad), bad).toBe(false);
  expect(isModuleName("bass-filter")).toBe(true);
  expect(moduleTitle(make("filter", "filter"), "Filter")).toBe("Filter");
  expect(moduleTitle(make("filter", "filter2"), "Filter")).toBe("Filter 2");
  expect(moduleTitle(make("filter", "sweep"), "Filter")).toBe("sweep");
});
