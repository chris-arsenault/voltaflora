import assert from "node:assert/strict";
import { test } from "vitest";
import { blankRack, prepare } from "../src/documents/documents";
import type { ModuleNode } from "../src/engine/model";
import { make } from "../src/modules/modules";
import { measureAttack, resolveSamplerRollProfile } from "../src/modules/samplerTask";
import { traceModule } from "./traceModule";
import { maxWindowRms } from "./windowRms";

interface RollRender {
  readonly mono: Float32Array;
  readonly side: number;
  readonly gap: number;
  readonly hits: number;
}

function renderRoll(
  type: string,
  opts: { roll: number; gapMs: number; hits: number; sample?: unknown; pitch?: number }
): RollRender {
  const n = make(type);
  if (opts.sample !== undefined) n.sample = opts.sample as ModuleNode["sample"];
  const t = traceModule(type, {
    node: n,
    sr: 48000,
    params: { Roll: opts.roll },
    inputs: { Pitch: true, Velocity: true, Trigger: "trigger" },
  });
  t.setInput("Pitch", opts.pitch ?? 36);
  t.setInput("Velocity", 0.8);
  const gap = Math.round(opts.gapMs * 48);
  const mono = new Float32Array(gap * opts.hits);
  let side = 0;
  for (let i = 0; i < mono.length; i++) {
    t.setInput("Trigger", i % gap < 96 ? 1 : 0);
    t.step();
    const l = type === "sampler" ? t.outL("Stereo") : t.out("Out");
    const r = type === "sampler" ? t.outR("Stereo") : l;
    assert(Number.isFinite(l) && Number.isFinite(r), "non-finite sample during roll");
    mono[i] = (l + r) / 2;
    side += Math.abs(l - r) / mono.length;
  }
  t.destroy();
  return { mono, side, gap, hits: opts.hits };
}

/** Keeps the band above about 1 kHz, where a stick contact is heard over a low tone. */
function contactBand(roll: RollRender): RollRender {
  let mono = roll.mono;
  for (let pass = 0; pass < 2; pass++) {
    let low = 0;
    mono = mono.map((x) => {
      low += 0.13 * (x - low);
      return x - low;
    });
  }
  return { ...roll, mono };
}

/** Largest sudden bend in the waveform after the first stroke: smooth tones stay near zero. */
function sharpestStep({ mono, gap }: RollRender): number {
  let step = 0;
  for (let i = gap; i < mono.length; i++) {
    step = Math.max(step, Math.abs(mono[i] - 2 * mono[i - 1] + mono[i - 2]));
  }
  return step;
}

/** Median dB that each later stroke rises above the sound just before it. */
function strokeClarity({ mono, gap, hits }: RollRender): number {
  const rises: number[] = [];
  for (let h = 2; h < hits; h++) {
    const at = h * gap;
    const before = maxWindowRms(mono.subarray(at - (gap >> 2), at), gap >> 2);
    const stroke = maxWindowRms(mono.subarray(at, at + Math.round(gap * 0.6)), 96);
    rises.push(20 * Math.log10(stroke / Math.max(before, 1e-9)));
  }
  return rises.sort((a, b) => a - b)[rises.length >> 1];
}

test("rolls keep every stroke audible on Sampler, Snare, Crash, Metal, and Kick", () => {
  assert.equal(resolveSamplerRollProfile({ bank: "grand", version: 1 }), 0);
  assert.equal(resolveSamplerRollProfile({ bank: "snare_center", version: 1 }), 1);
  assert.equal(resolveSamplerRollProfile({ bank: "crash_crash", version: 1 }), 2);
  assert.equal(resolveSamplerRollProfile({ bank: "hh_closed", version: 1 }), 2);
  assert.equal(resolveSamplerRollProfile({ bank: "kick_snon", version: 1 }), 3);
  assert.equal(resolveSamplerRollProfile({ bank: "Timpani", version: 1 }), 3);

  // At 31 ms a roll must read as separate strokes, more clearly than plain restarts do.
  const voices: Array<[string, number | undefined, number]> = [
    ["snare", undefined, 7],
    ["metal", undefined, 8],
    ["crash", undefined, 6],
    ["kick", undefined, 5],
    ["sampler", 1, 7],
    ["sampler", 3, 5],
  ];
  for (const [type, sample, floor] of voices) {
    const render = (roll: number) => renderRoll(type, { roll, gapMs: 31.25, hits: 12, sample });
    const raw = strokeClarity(render(0));
    const rolled = strokeClarity(render(0.7));
    const label = `${type} ${sample ?? ""}: ${rolled.toFixed(1)} dB, restarts ${raw.toFixed(1)} dB`;
    assert(rolled > floor, `strokes blur together on ${label}`);
    assert(rolled > raw + 1, `Roll makes strokes less clear on ${label}`);
  }

  // A low tone's own cycle outlasts these windows, so judge the stick contact instead.
  for (const sample of [0, 4]) {
    const roll = renderRoll("sampler", { roll: 0.7, gapMs: 31.25, hits: 12, sample });
    const clarity = strokeClarity(contactBand(roll));
    assert(clarity > 9, `no stick contact on tone ${sample}: ${clarity.toFixed(1)} dB`);
  }

  // A bare tone has no sharp edge of its own, so any step in a roll is heard as a click.
  for (const [type, sample] of [["kick"], ["sampler", 0], ["sampler", 4]] as const) {
    const roll = renderRoll(type, { roll: 0.7, gapMs: 31.25, hits: 12, sample });
    const step = sharpestStep(roll);
    assert(step < 0.12, `${type} ${sample ?? ""} clicks: step ${step.toFixed(3)}`);
  }

  // Hands alternate in stereo on a roll. An isolated hit is untouched by Roll.
  assert(renderRoll("sampler", { roll: 0.7, gapMs: 31.25, hits: 12, sample: 1 }).side > 0.005);
  for (const type of ["snare", "metal", "crash", "kick", "sampler"]) {
    const dry = renderRoll(type, { roll: 0, gapMs: 300, hits: 1, sample: 1 }).mono;
    const wet = renderRoll(type, { roll: 1, gapMs: 300, hits: 1, sample: 1 }).mono;
    const change = dry.reduce((m, x, i) => Math.max(m, Math.abs(x - wet[i])), 0);
    assert(change < 0.01, `${type} single hit changed by ${change.toFixed(3)}`);
  }

  // Older drum patches missing Roll backfill to the 70% default cleanly.
  for (const kind of ["kick", "snare", "metal", "crash"]) {
    const rack = blankRack();
    const node = make(kind);
    delete node.p.Roll;
    rack.nodes.push(node);
    const restored = prepare(blankRack(), {
      voltaflora: 1,
      kind: "patch",
      name: "Legacy " + kind,
      patch: rack,
    }).g;
    assert.equal(restored.nodes.find((x: ModuleNode) => x.t === kind)!.p.Roll, 0.7);
  }
});

test("measures where a recording speaks and silences rolled tails on choke", () => {
  const rate = 48000;
  const late = new Float32Array(rate).fill(0);
  for (let i = 288; i < late.length; i++) late[i] = 0.8 * Math.exp(-(i - 288) / 4800);
  const attack = measureAttack({ left: late, right: late, rate });
  assert(attack.onset > 180 && attack.onset <= 288, `onset ${attack.onset}`);
  assert(attack.share > 0.9);

  const n = make("sampler");
  n.sample = 3;
  const t = traceModule("sampler", {
    node: n,
    sr: rate,
    params: { Roll: 0.7 },
    inputs: { Pitch: true, Velocity: true, Trigger: "trigger" },
  });
  t.setInput("Pitch", 36);
  t.setInput("Velocity", 1);
  const run = (frames: number) => {
    let peak = 0;
    for (let i = 0; i < frames; i++) {
      t.setInput("Trigger", i < 48 ? 1 : 0);
      t.step();
      peak = Math.max(peak, Math.abs(t.outL("Stereo")));
    }
    return peak;
  };
  for (let h = 0; h < 4; h++) assert(run(1500) > 0.05);
  t.state.playing = false;
  t.setInput("Trigger", 0);
  let after = 0;
  for (let i = 0; i < 4800; i++) {
    t.step();
    if (i > 2400) after = Math.max(after, Math.abs(t.outL("Stereo")));
  }
  t.destroy();
  assert(after < 0.001, `choked tail still sounds at ${after}`);
});
