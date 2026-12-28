import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { blankRack, prepare } from "../src/documents/documents";
import { describe, fencedDocument, readDocument } from "../src/documents/recipe";
import type { Session } from "../src/engine/model";
import { collectControls, parseDualDoc } from "../src/engine/synthHelpers";
import type { Synth, SynthOptions } from "../src/engine/synthTypes";
import { render } from "../src/render/render";
import type { ProjectRig } from "../src/rig/model";
import { createRigWithSynth } from "../src/rig/rig";

const guide = readFileSync("public/agent-guide.md", "utf8");
const examples = [...guide.matchAll(/```voltaflora\n(.*?)```/gs)].map((m) => m[1]);
const example = (name: string) => examples.find((text) => text.includes(`1 "${name}"`))!;
const play = (text: string) => render({ text, mode: "download" });

function createValidatingSynthHarness() {
  let session: Session;
  let capturedOpts: SynthOptions | null = null;
  const noop = () => undefined;

  const assertControlsExist = (values: Readonly<Record<string, number>>): void => {
    const controls = collectControls(session);
    for (const addr of Object.keys(values)) {
      expect(controls.has(addr), `Unknown control "${addr}" on live session`).toBe(true);
    }
  };

  const applyDual = (doc: string | { patch?: string; notes?: string }, slotIdx: number): void => {
    const { first, second } = parseDualDoc(doc, "patch", "notes");
    if (first) session = prepare(session, first, null, "A", null, slotIdx).g;
    if (second) session = prepare(session, second, null, "A", null, slotIdx).g;
  };

  const factory = (opts: SynthOptions): Synth => {
    capturedOpts = opts;
    session = prepare(blankRack(), readDocument(opts.document)).g;
    return {
      play: async () => opts.onStatusChange?.(true, null),
      stop: () => opts.onStatusChange?.(false, null),
      dispose: noop,
      set: assertControlsExist,
      load: (doc) => {
        session = prepare(blankRack(), readDocument(doc)).g;
      },
      setTempo: noop,
      setTranspose: noop,
      setLoop: noop,
      instrument: (slot) => ({
        set: (doc) => applyDual(doc, slot - 1),
        setPattern: noop,
      }),
      drums: {
        set: (doc) => {
          const { first, second } = parseDualDoc(doc, "drums", "kit");
          if (first) session = prepare(session, first).g;
          if (second) session = prepare(session, second).g;
        },
        setPattern: noop,
      },
      fx: (bus) => ({
        set: (fxDoc) => {
          session = prepare(session, readDocument(fxDoc), null, "A", null, null, {
            kind: "send",
            bus,
          }).g;
        },
      }),
      sequence: {
        set: (sketchDoc) => {
          session = prepare(session, readDocument(sketchDoc)).g;
        },
      },
    };
  };

  return {
    factory,
    emitBar: (bar: number) => capturedOpts?.onBar?.(bar),
  };
}

test("every complete example in the guide can be heard", async () => {
  expect(examples).toHaveLength(2);
  for (const text of examples) {
    const { loudness } = await play(text);
    expect(loudness?.lufs, text.split("\n")[0]).toBeGreaterThan(-35);
  }
});

test("Generate decides what generator playback plays, and Phrase changes nothing", async () => {
  const text = example("Self-playing groove");
  const heard = await play(text);
  const phrase = await play(text + 'Phrase {"seed":999,"density":5,"step":"1/4"}\n');
  expect(phrase.bytes.equals(heard.bytes)).toBe(true);
  // Without the drums and the Generate lines there is nothing left to play.
  const bass = text.replace(/Instrument 2 .*?(?=Sketch)/s, "");
  expect((await play(bass)).loudness?.lufs).toBeGreaterThan(-35);
  const unbound = bass.replace(/^Generate .*\n/gm, "");
  expect((await play(unbound)).loudness?.lufs).toBeNull();
});

test("example.rig.md round-trips, validates controls across its full journey, and renders audibly", async () => {
  const rigMarkdown = readFileSync("public/example.rig.md", "utf8");
  expect(rigMarkdown).toMatch(/^[\n\x20-\x7e]*$/);
  const rigText = fencedDocument(rigMarkdown) + "\n";

  const doc = readDocument(rigText) as { kind: string; name: string; rig?: ProjectRig };
  expect(doc.kind).toBe("project");
  expect(doc.rig).toBeDefined();

  const roundTripped = readDocument(describe(prepare(blankRack(), doc).g, "project")) as {
    kind: string;
    rig?: ProjectRig;
  };
  expect(roundTripped.kind).toBe("project");
  expect(roundTripped.rig).toEqual(doc.rig);
  expect(Object.keys(roundTripped.rig!.bench.patch)).toEqual(["bell_lead"]);
  expect(Object.keys(roundTripped.rig!.bench.fx)).toEqual(["dub_delay"]);
  expect(Object.keys(roundTripped.rig!.bench.drums)).toEqual(["chase_beat"]);
  expect(Object.keys(roundTripped.rig!.transitions).sort()).toEqual(["smooth", "staged_combat"]);
  expect(Object.keys(roundTripped.rig!.states).sort()).toEqual(["combat", "explore"]);
  expect(Object.keys(roundTripped.rig!.cues).sort()).toEqual(["crystal_solo", "tension_up"]);
  expect(Object.keys(roundTripped.rig!.layers)).toEqual(["submerged"]);

  const harness = createValidatingSynthHarness();
  const rig = createRigWithSynth({ document: rigText }, harness.factory);
  await rig.play("explore");
  expect(rig.snapshot().activeState).toBe("explore");

  rig.cue("tension_up");
  expect(rig.snapshot().tempo).toBe(118);

  rig.cue("crystal_solo");
  expect(rig.snapshot().slots.inst[1]?.patch).toBe("bell_lead");

  rig.layer("submerged", true);
  expect(rig.snapshot().activeLayers).toEqual(["submerged"]);
  expect(rig.snapshot().slots.fx.A).toBe("dub_delay");

  rig.layer("submerged", false);
  expect(rig.snapshot().activeLayers).toEqual([]);
  expect(rig.snapshot().slots.fx.A).toBe("$base");

  rig.state("combat");
  expect(rig.snapshot().slots.fx.A).toBe("dub_delay");
  expect(rig.snapshot().slots.drums.beat).toBe("$base");
  harness.emitBar(1);
  expect(rig.snapshot().slots.drums.beat).toBe("chase_beat");
  expect(rig.snapshot().tempo).toBe(128);
  expect(rig.snapshot().slots.inst[1]?.patch).toBe("bell_lead");
  harness.emitBar(2);
  expect(rig.snapshot().slots.inst[1]?.patch).toBe("$base");
  expect(rig.snapshot().slots.inst[2]?.pattern).toEqual([2, 2]);

  rig.state("$base");
  expect(rig.snapshot().activeState).toBe("$base");
  expect(rig.snapshot().tempo).toBe(108);
  expect(rig.snapshot().slots.fx.A).toBe("$base");
  expect(rig.snapshot().slots.drums.beat).toBe("$base");
  rig.dispose();

  const { loudness } = await play(rigText);
  expect(loudness?.lufs).toBeGreaterThan(-35);
});
