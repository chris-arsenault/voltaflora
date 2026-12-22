import { expect, test } from "vitest";
import { Ensemble } from "../src/engine/ensemble";
import { make, types } from "../src/modules/modules";
import {
  drumEvents,
  everyMatches,
  flamTicks,
  parseEvery,
  rollShapes,
  unit,
} from "../src/sequencing/music";
import { describe as describeDoc, readDocument } from "../src/documents/recipe";
import { prepare } from "../src/documents/documents";
import { drumMarkup, resetDrums } from "../src/views/drumEditor";
import {
  clearDrumField,
  cycleStepEvery,
  cycleStepFlam,
  cycleStepRoll,
  drumMarksMarkup,
  drumPhraseRampSvg,
  everySubLaneMarkup,
  expressionStemMarkup,
  formatDragTag,
  humanizeControlMarkup,
  sculptPadHumanize,
  sculptStepFlam,
  sculptStepNudge,
  sculptStepRatchet,
  stepTileMarkup,
  strikeProfile,
  toggleStepAccent,
  toggleStepRatchet,
} from "../src/views/drumSculpt";
import { bloom } from "./fixtures/presets";
import type { DrumRow, ModuleNode, Session } from "../src/engine/model";

function renderStereo(project: Session, frames = 8000, sr = 48000) {
  const engine = new Ensemble(sr);
  engine.set(project);
  engine.running = true;
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  engine.render(left, right);
  return { left, right };
}

function rms(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) {
    expect(Number.isFinite(buf[i])).toBe(true);
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / Math.max(1, buf.length));
}

function makeSimpleRack(extraNodes: ModuleNode[], wires: Array<[string, string]>): Session {
  const base = bloom();
  const keep = base.nodes.filter((n) => ["strips", "summer", "kit"].includes(n.t));
  const stripsNode = keep.find((n) => n.t === "strips")!;
  const summerNode = keep.find((n) => n.t === "summer")!;
  stripsNode.channels = [];
  stripsNode.p = {
    MainVol: stripsNode.p.MainVol,
    MainPan: stripsNode.p.MainPan,
    DrumsVol: stripsNode.p.DrumsVol,
    DrumsPan: stripsNode.p.DrumsPan,
  };
  summerNode.channels = ["Main", "Drums"];
  summerNode.p = {};
  base.nodes = [...keep, ...extraNodes];
  base.wires = [
    ["strips.MainDry", "summer.Main"],
    ["kit.Pair", "strips.Drums"],
    ["strips.DrumsDry", "summer.Drums"],
    ...wires,
  ];
  base.mods = [];
  base.lanes = [[], []];
  base.clip = true;
  base.notes = [[[0, 48, 8, 0.9]], []];
  return base;
}

test("flam emits a softer grace note ahead of the main hit and wraps cleanly on step 0", () => {
  const song = bloom();
  const row: DrumRow = {
    sound: 1,
    division: "1/16",
    hits: [0, 24],
    steps: {
      0: { flam: 2, vel: 0.8 },
      24: { flam: 1, vel: 1 },
    },
  };
  const evs = drumEvents(row, song, 1, true);
  expect(evs).toHaveLength(4);

  // Step 4 (tick 24 => start 4) gets a tight grace hit 24 ticks earlier.
  const grace4 = evs.find((e) => e.tick === 24 && e.flam === 1)!;
  const main4 = evs.find((e) => e.tick === 24 && e.flam === 0)!;
  expect(grace4).toBeDefined();
  expect(main4).toBeDefined();
  expect(main4.start - grace4.start).toBeCloseTo(flamTicks[1] / unit, 5);
  expect(grace4.vel).toBeLessThan(main4.vel * 0.5);

  // Step 0 flam wraps to end of bar with cycleOffset = 1 so nth-bar conditions stay aligned.
  const grace0 = evs.find((e) => e.tick === 0 && e.flam === 1)!;
  expect(grace0.start).toBeCloseTo(16 - flamTicks[2] / unit, 5);
  expect(grace0.cycleOffset).toBe(1);
});

test("roll shapes shape velocity, timing acceleration/deceleration, and pitch", () => {
  const song = bloom();
  const makeRoll = (roll: (typeof rollShapes)[number]) =>
    drumEvents(
      {
        sound: 1,
        division: "1/4",
        hits: [0],
        steps: { 0: { repeat: 4, roll, vel: 1, pitch: 48 } },
      },
      song,
      1,
      true
    );

  const build = makeRoll("build");
  expect(build.map((e) => e.vel)).toSatisfy((vs: number[]) =>
    vs.every((v, i) => i === 0 || v > vs[i - 1])
  );

  const fade = makeRoll("fade");
  expect(fade.map((e) => e.vel)).toSatisfy((vs: number[]) =>
    vs.every((v, i) => i === 0 || v < vs[i - 1])
  );

  const rush = makeRoll("rush");
  const rushGaps = [
    rush[1].start - rush[0].start,
    rush[2].start - rush[1].start,
    rush[3].start - rush[2].start,
  ];
  expect(rushGaps[0]).toBeGreaterThan(rushGaps[1]);
  expect(rushGaps[1]).toBeGreaterThan(rushGaps[2]);
  expect(rush[3].vel).toBeGreaterThan(rush[0].vel);

  const bounce = makeRoll("bounce");
  const bounceGaps = [
    bounce[1].start - bounce[0].start,
    bounce[2].start - bounce[1].start,
    bounce[3].start - bounce[2].start,
  ];
  expect(bounceGaps[0]).toBeLessThan(bounceGaps[1]);
  expect(bounceGaps[1]).toBeLessThan(bounceGaps[2]);
  expect(bounce[3].vel).toBeLessThan(bounce[0].vel);

  const rise = makeRoll("rise");
  expect(rise.map((e) => e.pitch)).toEqual([48, 49, 50, 51]);
});

test("every A:B cycle condition parses, validates, and filters cycles in offline and live playback", () => {
  expect(parseEvery("4:4")).toEqual([4, 4]);
  expect(parseEvery("1:2")).toEqual([1, 2]);
  expect(parseEvery("5:4")).toBeNull();
  expect(parseEvery("1:1")).toBeNull();
  expect(parseEvery("0:4")).toBeNull();

  expect([0, 1, 2, 3, 4, 5, 6, 7].map((c) => everyMatches("4:4", c))).toEqual([
    false,
    false,
    false,
    true,
    false,
    false,
    false,
    true,
  ]);

  const song = bloom();
  song.bpm = 120;
  song.bars = 4;
  song.drums[0].hits = [0];
  song.drums[0].steps = { 0: { every: "4:4" } };
  song.drums[1].hits = [];
  song.drums[2].hits = [];

  // Offline 4-cycle expansion fires only on cycle 3 (bar 4, start = 48).
  const offline = drumEvents(song.drums[0], song, 4, false);
  expect(offline.map((e) => e.start)).toEqual([48]);

  // Real-time engine playback across 4 bars fires pad 0 exactly once (on bar 4).
  const sr = 24000;
  const engine = new Ensemble(sr);
  engine.set(song);
  engine.running = true;
  const barSamples = Math.round(sr * 2); // 120 BPM 4/4 => 2s per bar
  const l = new Float32Array(barSamples);
  const r = new Float32Array(barSamples);
  for (let bar = 0; bar < 4; bar++) {
    engine.render(l, r);
    const strikes = engine.kit[0].strikes ?? 0;
    if (bar < 3) expect(strikes).toBe(0);
    else expect(strikes).toBe(1);
  }
});

test("humanize introduces deterministic micro-timing and velocity variation without dropping hits", () => {
  const song = bloom();
  song.bpm = 120;
  song.bars = 2;
  song.drums[0].hits = [0, 24, 48, 72];
  song.drums[0].steps = {};
  song.drums[0].human = 80;
  song.drums[1].hits = [];
  song.drums[2].hits = [];

  const sr = 24000;
  const renderRun = () => {
    const eng = new Ensemble(sr);
    eng.set(song);
    eng.running = true;
    const hitFrames: number[] = [];
    const hitVels: number[] = [];
    const chunk = 64;
    const l = new Float32Array(chunk);
    const r = new Float32Array(chunk);
    let prevStrikes = 0;
    for (let f = 0; f < sr * 4; f += chunk) {
      eng.render(l, r);
      const s = eng.kit[0].strikes ?? 0;
      if (s > prevStrikes) {
        hitFrames.push(eng.kit[0].lastStrike ?? 0);
        hitVels.push(eng.kit[0].vol);
        prevStrikes = s;
      }
    }
    return { hitFrames, hitVels };
  };

  const run1 = renderRun();
  const run2 = renderRun();
  expect(run1.hitFrames).toHaveLength(8);
  // Deterministic across runs
  expect(run1).toEqual(run2);
  // Velocity varies across cycles rather than staying locked at 1.0
  expect(new Set(run1.hitVels.map((v) => v.toFixed(4))).size).toBeGreaterThan(2);
});

test("agent text round-trips flam, roll, every, and pad humanize and rejects invalid values", () => {
  const song = bloom();
  song.drums[1].human = 45;
  song.drums[1].hits = [24, 72];
  song.drums[1].steps = {
    24: { vel: 0.85, flam: 2 },
    72: { vel: 0.9, repeat: 4, roll: "rush", every: "4:4" },
  };

  const text = describeDoc(song, "drums");
  expect(text).toContain('"human":45');
  expect(text).toContain("flam 2");
  expect(text).toContain("roll rush");
  expect(text).toContain("every 4:4");

  const parsed = prepare(bloom(), readDocument(text)).g;
  expect(parsed.drums[1].human).toBe(45);
  expect(parsed.drums[1].steps[24]).toEqual({ vel: 0.85, flam: 2 });
  expect(parsed.drums[1].steps[72]).toEqual({
    vel: 0.9,
    repeat: 4,
    roll: "rush",
    every: "4:4",
  });

  expect(() => readDocument(text.replace("roll rush", "roll bogus"))).toThrow(/roll shape/i);
  expect(() => readDocument(text.replace("every 4:4", "every 5:4"))).toThrow(/every/i);
});

test("drum editor mirrors Piano Roll sculpting: outer-rim glyphs, live pins, lollipop velocity with accent/ramp, and dmMarks status bar", () => {
  resetDrums();
  const song = bloom();
  song.drums[0].human = 22;
  song.drums[0].hits = [0, 24];
  song.drums[0].steps = {
    0: { flam: 2, repeat: 4, roll: "rush", every: "4:4", shift: 36 },
  };
  const html = drumMarkup(song, 0);
  // Piano-Roll-style expression lane selector + bottom status bar (.dmStatus / .dmMarks)
  expect(html).toContain('data-dmaxis=""');
  expect(html).toContain('class="dmStatus"');
  expect(html).toContain('class="dmMarks"');
  expect(html).toContain('data-dmark="accent"');
  expect(html).toContain('data-dmark="flam"');
  expect(html).toContain('data-dmark="ratchet"');
  expect(html).toContain('data-dmark="roll"');
  expect(html).toContain('data-dmark="every"');
  // Outer-rim glyphs & live geometric pins directly on the drum grid
  expect(html).toContain("dmStep down flam chosen");
  expect(html).toContain('class="dmStrikes" data-roll="rush"');
  expect(html).toContain('class="dmNoteGrip"');
  expect(html).toContain('class="dmWavePins"');
  expect(html).toContain("dmCrestPin");
  expect(html).toContain("dmOnsetPin");
  expect(html).toContain("dmGateTick shifted");
  expect(html).toContain('class="dmEveryTag">4:4</span>');
  expect(html).toContain("<span>Humanize</span><b>22%</b>");
  expect(html).toContain("~22%");
  // Zero Roll/Every dropdowns
  expect(html).not.toContain('data-quick="roll"');
  expect(html).not.toContain('data-quick="every"');

  // Uncustomized hit stays clean (no mini-strike bars, no live pins, no flam pip, no every tag)
  const plainTile = stepTileMarkup(true, { vel: 0.8 });
  expect(plainTile).not.toContain("dmStrikes");
  expect(plainTile).not.toContain("dmWavePins");
  expect(plainTile).not.toContain("dmFlamPip");
  expect(plainTile).not.toContain("dmEveryTag");

  // Expression lane & status marks
  expect(expressionStemMarkup("Velocity", true, { vel: 0.75 }, 0)).toContain("dmStemAccent");
  expect(expressionStemMarkup("Ratchets", true, { repeat: 5, roll: "build" }, 0)).toContain(
    "×5 Build"
  );
  expect(expressionStemMarkup("Chance", true, { chance: 60 }, 0)).toContain("60%");
  expect(expressionStemMarkup("Nudge", true, { flam: 1, shift: -24 }, 0)).toContain("dmTimingFlam");
  expect(drumPhraseRampSvg(10, 40, 120, 10, 200, 60)).toContain("><<");
  expect(drumMarksMarkup(true, { repeat: 4, roll: "rush", flam: 2, every: "2:2" })).toContain(
    "Roll · Rush"
  );
  expect(everySubLaneMarkup([0, 6], 12, 12, new Set([0]), { 0: { every: "2:2" } }, 0)).toContain(
    'data-every-tick="0"'
  );
  expect(humanizeControlMarkup(0, 0)).toContain("<span>Humanize</span><b>0%</b>");
  expect(formatDragTag("ratchet", { repeat: 4, roll: "rush" })).toBe("×4 Rush");

  // Direct sculpting math helpers
  const rushBars = strikeProfile(4, "rush");
  expect(rushBars).toHaveLength(4);
  expect(rushBars[3].h).toBeGreaterThan(rushBars[0].h);

  const hit: Record<string, unknown> = {};
  expect(sculptStepRatchet(hit, 1, "even", -48, 72)).toEqual({ repeat: 4, roll: "rush" });
  expect(sculptStepFlam(hit, 0, -32)).toBe(2);
  expect(cycleStepFlam(hit)).toBe(3);
  expect(cycleStepFlam(hit)).toBe(0);
  expect(hit.flam).toBeUndefined();
  expect(sculptStepNudge(hit, 0, 20)).toBe(70);
  expect(sculptStepNudge(hit, 0, 1)).toBe(0);
  expect(cycleStepEvery(hit)).toBe("1:2");
  expect(cycleStepEvery(hit)).toBe("2:2");
  expect(toggleStepAccent(hit)).toBe(false);
  expect(toggleStepAccent(hit)).toBe(true);
  toggleStepRatchet(hit);
  expect(hit.repeat).toBeUndefined();
  expect(cycleStepRoll(hit)).toBe("build");
  expect(hit.repeat).toBe(4);
  clearDrumField(hit, "ratchet");
  expect(hit.repeat).toBeUndefined();
  expect(sculptPadHumanize(10, -28, 0)).toBe(30);
});

test("burst fires Count accelerating pulses, sweeps Ramp CV, and triggers End into Crash", () => {
  expect(types.burst).toBeDefined();
  expect(types.crash).toBeDefined();

  const burst = make("burst", "burst");
  burst.p.Count = (4 - 1) / 15; // 4 pulses
  burst.p.Time = 0.25; // short interval
  burst.p.Accel = 0.85; // accelerating escalation
  burst.p.Slope = 1; // 0 -> 1 crescendo ramp

  const snare = make("snare", "snare");
  const crash = make("crash", "crash");
  const mix = make("mix", "mix");

  // Classic d-d-d-d-SHHH escalation patch: Burst.Pulse -> Snare, Burst.Ramp -> Snare.Velocity, Burst.End -> Crash!
  const proj = makeSimpleRack(
    [burst, snare, crash, mix],
    [
      ["note.Trigger", "burst.Trigger"],
      ["burst.Pulse", "snare.Trigger"],
      ["burst.Ramp", "snare.Velocity"],
      ["burst.End", "crash.Trigger"],
      ["snare.Out", "mix.A"],
      ["crash.Out", "mix.B"],
      ["mix.Out", "strips.Main"],
    ]
  );

  const out = renderStereo(proj, 24000, 48000);
  expect(rms(out.left)).toBeGreaterThan(0.01);
});

test("crash supports both instant crash attack and reverse-swell riser mode", () => {
  const makeCrashProj = (swellNorm: number) => {
    const crash = make("crash", "crash");
    crash.p.Swell = swellNorm;
    crash.p.Decay = 0.5;
    crash.p.Shimmer = 0.6;
    return makeSimpleRack(
      [crash],
      [
        ["note.Trigger", "crash.Trigger"],
        ["note.Velocity", "crash.Velocity"],
        ["crash.Out", "strips.Main"],
      ]
    );
  };

  // Instant crash: strong energy in the first 50 ms
  const instant = renderStereo(makeCrashProj(0), 24000, 48000);
  const instantEarly = rms(instant.left.subarray(0, 2400));
  expect(instantEarly).toBeGreaterThan(0.02);

  // Reverse swell (~400 ms swell): quiet at the start, builds loudly near 400 ms
  const swell = renderStereo(makeCrashProj(0.2), 28000, 48000);
  const swellEarly = rms(swell.left.subarray(0, 2400));
  const swellPeak = rms(swell.left.subarray(16000, 22000));
  expect(swellPeak).toBeGreaterThan(swellEarly * 4);
});
