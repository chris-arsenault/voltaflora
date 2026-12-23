import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { insertion } from "../src/editor/patchEdit";
import { upgradeDelayText } from "../src/documents/delayUpgrade";
import { prepare } from "../src/documents/documents";
import { describe as describeDocument, readDocument } from "../src/documents/recipe";
import type { ModuleNode } from "../src/engine/model";
import { norm } from "../src/engine/values";
import { delayControlLabel, delayControlShown } from "../src/modules/delayLayout";
import { divisions } from "../src/modules/divisions";
import { make, types } from "../src/modules/modules";
import { bloom } from "./fixtures/presets";
import { traceModule } from "./traceModule";

const SR = 48000;
const division = (label: string) => divisions.findIndex((d) => d.label === label);

interface DelayOptions {
  params?: Record<string, number>;
  options?: Partial<ModuleNode>;
  input?: string;
  bpm?: number;
}

function delay({ params = {}, options = {}, input = "audio", bpm = 120 }: DelayOptions) {
  return traceModule("delay", {
    node: { ...make("delay"), ...options },
    params: { Mix: 1, ...params },
    inputs: { In: input },
    sr: SR,
    bpm,
  });
}

/** Sends one click and lists the repeats louder than 0.01 as [ms, level] for each side. */
function repeats(setup: DelayOptions, seconds: number, click: [number, number] = [1, 0]) {
  const m = delay(setup);
  const sides: [number, number][][] = [[], []];
  for (let i = 0; i < seconds * SR; i++) {
    const on = i === 0;
    if (setup.input === "stereo") m.setStereo("In", on ? click[0] : 0, on ? click[1] : 0);
    else m.setInput("In", on ? 1 : 0);
    m.step();
    [m.outL("Pair"), m.outR("Pair")].forEach((level, side) => {
      if (Math.abs(level) > 0.01) sides[side].push([(i / SR) * 1000, level]);
    });
  }
  m.destroy();
  return sides.map((side) => side.map(([ms, level]) => [Math.round(ms), +level.toFixed(2)]));
}

test("mono and per-voice cables keep one time, and a stereo cable swaps to left and right", () => {
  const params = { Time: 100, TimeR: 150, Feedback: 0, Cross: 0 };
  expect(repeats({ params }, 0.3)).toEqual([[[100, 1]], [[100, 1]]]);
  expect(repeats({ params, input: "stereo" }, 0.3, [1, 1])).toEqual([[[100, 1]], [[150, 1]]]);
  expect(repeats({ params, options: { mode: "Split" } }, 0.3)).toEqual([[[100, 1]], [[150, 1]]]);
  const linked = { params, input: "stereo", options: { mode: "Linked" } };
  expect(repeats(linked, 0.3, [1, 0.5])).toEqual([[[100, 1]], [[100, 0.5]]]);
});

test("crosstalk passes repeats between the sides, and ping pong alternates them", () => {
  const params = { Time: 100, TimeR: 100, Feedback: 0.5, Cross: 1 };
  const [crossL, crossR] = repeats({ params, input: "stereo" }, 0.35);
  expect(crossL.map(([ms]) => ms)).toEqual([100, 300]);
  expect(crossR.map(([ms]) => ms)).toEqual([200]);
  const ping = { ...params, TimeR: 150, Cross: 0, PingPong: 1 };
  const [pingL, pingR] = repeats({ params: ping, input: "stereo" }, 0.55, [1, 1]);
  expect(pingL.map(([ms]) => ms)).toEqual([100, 350]);
  expect(pingR.map(([ms]) => ms)).toEqual([250, 500]);
});

test("synced times follow the tempo", () => {
  const params = { Division: division("1/8."), DivisionR: division("1/4T"), Feedback: 0 };
  for (const bpm of [90, 120, 175]) {
    const setup = { params, bpm, options: { sync: true, mode: "Split" } };
    const [[[left]], [[right]]] = repeats(setup, 0.7);
    expect(Math.abs(left - 45000 / bpm)).toBeLessThanOrEqual(1);
    expect(Math.abs(right - 40000 / bpm)).toBeLessThanOrEqual(1);
  }
  const m = delay({ params, bpm: 120, options: { sync: true } });
  for (let i = 0; i < 2000; i++) m.step();
  m.setHost("host.bpm", 60);
  for (let i = 0; i < 2000; i++) m.step();
  m.setInput("In", 1);
  m.step();
  m.setInput("In", 0);
  let peak = 0;
  for (let i = 1; i <= SR; i++) {
    m.step();
    if (Math.abs(m.out("Out")) > 0.5) peak = i;
  }
  m.destroy();
  expect(Math.abs(peak - 0.75 * SR)).toBeLessThanOrEqual(1);
});

/** Pitch of a 440 Hz tone shortly after the time doubles, from its zero crossings. */
function pitchAfterJump(Type: number): number {
  const m = delay({ params: { Type, Age: 0, Feedback: 0, Time: 200 } });
  const tone = (i: number) => m.setInput("In", 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR));
  let i = 0;
  for (; i < 0.6 * SR; i++) {
    tone(i);
    m.step();
  }
  m.setParam("Time", 400);
  const from = i + 0.12 * SR;
  let last = 0;
  const crossings: number[] = [];
  for (; i < from + 0.06 * SR; i++) {
    tone(i);
    m.step();
    const out = m.out("Out");
    if (i > from && last <= 0 && out > 0) crossings.push(i);
    last = out;
  }
  m.destroy();
  return ((crossings.length - 1) * SR) / (crossings.at(-1)! - crossings[0]);
}

test("Tape and BBD transpose the repeats when the time moves, and Clean never does", () => {
  expect(Math.abs(pitchAfterJump(0) - 440)).toBeLessThan(2);
  expect(pitchAfterJump(1)).toBeLessThan(330);
  expect(Math.abs(pitchAfterJump(2) - 220)).toBeLessThan(5);
});

test("every Type settles on the exact time and holds at full feedback without running away", () => {
  for (const Type of [0, 1, 2]) {
    const m = delay({ params: { Type, Age: 0, Time: 120, Feedback: 1 } });
    for (let i = 0; i < SR; i++) m.step();
    m.setParam("Time", 60);
    for (let i = 0; i < 4 * SR; i++) m.step();
    expect(Math.abs((m.state.lag as number) - 0.06 * SR), "Type " + Type).toBeLessThan(2);
    let peak = 0;
    for (let i = 0; i < 6 * SR; i++) {
      m.setInput("In", i < SR ? Math.sin(i * 0.07) : 0);
      m.step();
      peak = Math.max(peak, Math.abs(m.out("Out")));
    }
    expect(peak).toBeLessThan(2.1);
    m.destroy();
  }
});

test("the card shows the times that are in use", () => {
  const n = make("delay");
  const shown = (domain?: string) =>
    Object.keys(n.p)
      .filter((key) => delayControlShown(n, key, domain))
      .map((key) => delayControlLabel(n, key, domain));
  const common = ["Feedback", "Tone", "Mix", "Type"];
  expect(shown("audio")).toEqual(["Time", ...common]);
  const sides = ["Left", "Right", "Feedback", "Cross", "Ping\u00a0pong", ...common.slice(1)];
  expect(shown("stereo")).toEqual(sides);
  n.sync = true;
  expect(delayControlShown(n, "Division", "audio")).toBe(true);
  expect(delayControlShown(n, "Time", "audio")).toBe(false);
  n.p.PingPong = 1;
  expect(delayControlShown(n, "Cross", "stereo")).toBe(false);
});

test("inserting a delay keeps mono cables mono and stereo cables stereo", () => {
  const g = bloom();
  const at = (end: (wire: string[]) => boolean) => g.wires.findIndex(end);
  const mono = insertion(
    g,
    at(([, to]) => to === "filter.In"),
    make("delay", "echo")
  );
  expect(mono?.wires).toContainEqual(["echo.Out", "filter.In"]);
  const stereo = insertion(
    g,
    at(([from]) => from.endsWith(".Stereo")),
    make("delay", "echo")
  );
  expect(stereo?.output).toBe("Pair");
});

const schema = (name: string) =>
  readFile(fileURLToPath(new URL("../../backend/schema/" + name, import.meta.url)), "utf8");

test("text with Sync delay and Ping pong converts as the API converts it", async () => {
  const upgraded = upgradeDelayText(await schema("delay_upgrade.before.txt"));
  await expect(upgraded).toMatchFileSnapshot("../../backend/schema/delay_upgrade.after.txt");
  expect(upgradeDelayText(upgraded)).toBe(upgraded);
  readDocument(upgraded);
});

test("a JSON file with Sync delay opens as the same patch as its text", () => {
  const send = [
    'Voltaflora patch 1 "Old"',
    "Send A",
    "Add syncdelay in A",
    "Set syncdelay.Left to 1/8",
    "Set syncdelay.Feedback to 0.6",
    "Connect Ain.Stereo to syncdelay.In",
    "Connect syncdelay.Out to Aout.In",
    "Map note.Velocity to syncdelay.Feedback by 0.5",
  ].join("\n");
  const doc = readDocument(send);
  const fromText = describeDocument(prepare(bloom(), doc).g, "patch");
  // The same patch, as the previous version saved it.
  const n = doc.patch.nodes.find((x: ModuleNode) => x.t === "delay");
  delete n.sync;
  delete n.mode;
  Object.assign(n, { t: "syncdelay", id: "syncdelay" });
  n.p = {
    Left: n.p.Division,
    Right: n.p.DivisionR,
    Feedback: n.p.Feedback / 0.94,
    Cross: n.p.Cross,
    Mix: n.p.Mix,
    Type: 0,
    Age: 0.42,
  };
  const old = (path: string) =>
    path.replace("delay.Pair", "syncdelay.Out").replace(/^delay/, "syncdelay");
  doc.patch.wires = doc.patch.wires.map((wire: string[]) => wire.map(old));
  doc.patch.mods[0].dest = "syncdelay.Feedback";
  doc.patch.mods[0].depth /= 0.94;
  expect(describeDocument(prepare(bloom(), doc).g, "patch")).toBe(fromText);
  expect(fromText).toContain("Set delay.Mix to 0.32");
});

test("a project loads when a send and another instrument both have a delay", () => {
  const text = [
    'Voltaflora project 1 "Two delays"',
    "Instruments 2",
    'Patch "Main"',
    "Send A",
    "Add delay in A",
    "Connect Ain.Stereo to delay.In",
    "Connect delay.Pair to Aout.In",
    'Instrument 2 "Second"',
    "Add osc",
    "Add delay",
    "Connect osc.Out to delay.In",
    "Connect delay.Out to instrument",
    'Sketch "Loop"',
    "Tempo 120",
    "Bars 1",
  ].join("\n");
  const { g } = prepare(bloom(), readDocument(text));
  const send = g.nodes.find((n: ModuleNode) => n.t === "delay" && n.section === "A")!;
  expect(g.wires).toContainEqual(["Ain.Stereo", send.id + ".In"]);
  expect(g.wires).toContainEqual([send.id + ".Pair", "Aout.In"]);
  const second = g.layers[0].nodes.find((n: ModuleNode) => n.t === "delay")!;
  expect(second.id).not.toBe(send.id);
});

test("older mono delays keep their sound settings", () => {
  const g = bloom();
  g.nodes.push({ ...make("delay", "old"), p: { Time: 0.4, Feedback: 0.3, Mix: 0.2 } });
  const { p } = prepare(bloom(), readDocument(describeDocument(g, "patch"))).g.nodes.find(
    (n: ModuleNode) => n.id === "old"
  )!;
  expect(p.Time).toBeCloseTo(0.4);
  expect(p.Tone).toBe(norm(types.delay.params.Tone, 20000));
});
