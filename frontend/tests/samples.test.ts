import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { test, vi } from "vitest";
import { execFileSync } from "node:child_process";
import {
  banks,
  asset,
  installBank,
  previewBanks,
  ready,
  releaseUnused,
} from "../src/samples/sampleBanks";
import type { ModuleNode } from "../src/engine/model";
import { make, actual, norm, types } from "../src/modules/modules";
import { resolveSamplerRollProfile } from "../src/modules/samplerTask";
import { blankRack, prepare } from "../src/documents/documents";
import { readDocument, describe } from "../src/documents/recipe";
import { traceModule } from "./traceModule";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

function maxWindowRms(buf: Float32Array, winSamples: number): number {
  const w = Math.min(buf.length, Math.max(1, winSamples));
  let sum = 0;
  for (let i = 0; i < w; i++) sum += buf[i] * buf[i];
  let best = sum;
  for (let i = w; i < buf.length; i++) {
    sum += buf[i] * buf[i] - buf[i - w] * buf[i - w];
    if (sum > best) best = sum;
  }
  return Math.sqrt(Math.max(0, best) / w);
}

function assertPercussionZoneLevel(
  key: string,
  group: string,
  i: number,
  buf: Float32Array,
  rate: number
): void {
  if (group === "Keys" || group === "Release") return;
  const winRms = maxWindowRms(buf, Math.round(rate * 0.03));
  assert(winRms >= 0.16, `${key} zone ${i} too quiet (${winRms.toFixed(3)})`);
  let zPeak = 0;
  for (let s = 0; s < buf.length; s++) zPeak = Math.max(zPeak, Math.abs(buf[s]));
  assert(zPeak <= 0.965, `${key} zone ${i} exceeded soft ceiling (${zPeak.toFixed(3)})`);
}

function verifyKeysPlayback(
  n: ModuleNode,
  bank: { layers: number; zones: ReadonlyArray<{ lo: number; hi: number; layer: number }> }
): void {
  const keysPlay = traceModule("sampler", {
    node: n,
    sr: 48000,
    params: { Blend: 1, Crossfade: 12, Mode: 2 },
    inputs: { Pitch: true, Velocity: true, Rate: true, Gate: true, Trigger: "trigger" },
  });
  keysPlay.setInput("Rate", 1);
  keysPlay.setInput("Gate", 1);
  for (let key = 21; key <= 108; key += 3) {
    for (const vel of [0.2, 0.68, 1]) {
      keysPlay.setInput("Pitch", key);
      keysPlay.setInput("Velocity", vel);
      keysPlay.setInput("Trigger", 0);
      keysPlay.step();
      keysPlay.setInput("Trigger", 1);
      keysPlay.step();
      const z = bank.zones[Number(keysPlay.state.zone)];
      assert(z.lo <= key && key <= z.hi);
      assert.equal(z.layer, Math.round(vel * (bank.layers - 1)));
      assert(Number.isFinite(keysPlay.outL("Stereo")));
    }
  }
  keysPlay.destroy();
}

test("sample-check", async () => {
  let total = 0,
    peak = 0;
  for (const [key, bank] of Object.entries(banks)) {
    const rate = bank.group === "Keys" ? 32000 : 44100;
    const data = execFileSync(
      ffmpeg.path,
      [
        "-v",
        "error",
        "-i",
        fileURLToPath(new URL("../public/audio/" + key + "-1.mp3", import.meta.url)),
        "-ar",
        String(rate),
        "-ac",
        "1",
        "-f",
        "f32le",
        "-",
      ],
      { maxBuffer: 128e6 }
    );
    const left = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
    installBank(key, { left, right: left, rate });
    const n = make("sampler");
    n.sample = { bank: key, name: bank.name, version: 1 };
    const g = blankRack();
    g.nodes.push(n);
    const saved = readDocument(describe(g, "patch"));
    assert.deepEqual(
      prepare(blankRack(), saved).g.nodes.find((x: ModuleNode) => x.t === "sampler")?.sample,
      n.sample
    );
    const zonePlay = traceModule("sampler", {
      node: n,
      sr: 48000,
      inputs: {
        Pitch: true,
        Velocity: true,
        Rate: true,
        Gate: true,
        Trigger: "trigger",
        Select: "integer",
      },
    });
    zonePlay.setInput("Rate", 1);
    zonePlay.setInput("Gate", 1);
    for (const [i, z] of bank.zones.entries()) {
      const buf = asset(key, i)!;
      assert(Math.abs(buf.left.length - z.duration * rate) < 2, key);
      zonePlay.setInput("Pitch", z.root);
      zonePlay.setInput("Velocity", 0.85);
      zonePlay.setInput("Select", i);
      zonePlay.setInput("Trigger", 0);
      zonePlay.step();
      zonePlay.setInput("Trigger", 1);
      let sum = 0;
      for (let j = 0; j < 9000; j++) {
        zonePlay.step();
        const x = zonePlay.out("Mono");
        assert(Number.isFinite(x), key);
        peak = Math.max(peak, Math.abs(x));
        sum += x * x;
      }
      assert(sum > 0.00001, key + " silent " + i);
      assertPercussionZoneLevel(key, bank.group, i, buf.left, rate);
      total++;
    }
    zonePlay.destroy();
    if (bank.group === "Keys") verifyKeysPlayback(n, bank);
  }
  console.log("Passed", total, "recorded zones in", Object.keys(banks).length, "banks. Peak", peak);
});

test("previews load the recordings in layers, kit pads and the kit bus", async () => {
  releaseUnused([]);
  const keys = Object.keys(banks)
    .filter((key) => key !== "grand" && key !== "release")
    .slice(0, 4);
  assert.equal(keys.length, 4);
  const rack = (bank: string) => {
    const g = blankRack();
    const n = make("sampler");
    n.sample = { bank, name: banks[bank].name, version: 1 };
    g.nodes.push(n);
    return g;
  };
  const g = rack(keys[0]);
  g.layers = [rack(keys[1])];
  g.kit = { pads: [{ patch: rack(keys[2]) }], bus: rack(keys[3]) };

  const pcm = new Float32Array(8);
  vi.stubGlobal("fetch", async () => new Response(new ArrayBuffer(8)));
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      decodeAudioData = async () => ({ numberOfChannels: 1, getChannelData: () => pcm });
    }
  );
  try {
    const release = await previewBanks(g);
    assert.deepEqual(keys.filter(ready), keys);
    release();
    assert.deepEqual(keys.filter(ready), []);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("sampler quad Gain, Drive punch, idempotent percussion conditioning, and legacy patch default", () => {
  const gainSpec = types.sampler.params.Gain;
  assert.equal(norm(gainSpec, 1), 0.5);
  assert.equal(actual(gainSpec, 0), 0);
  assert.equal(actual(gainSpec, 0.5), 1);
  assert.equal(actual(gainSpec, 1), 4);

  // Percussion conditioning does not mutate the source recording buffer.
  const bankKey = "hh_closed";
  const rate = 44100;
  const totalSamples = Math.ceil(
    Math.max(...banks[bankKey].zones.map((z) => z.start + z.duration)) * rate
  );
  const srcL = new Float32Array(totalSamples);
  const srcR = new Float32Array(totalSamples);
  const z0Start = Math.round(banks[bankKey].zones[0].start * rate);
  for (let i = 0; i < 1400; i++) {
    srcL[z0Start + i] = i === 10 ? 0.6 : 0.06 * Math.sin(i * 0.2);
    srcR[z0Start + i] = i === 12 ? -0.5 : 0.06 * Math.cos(i * 0.23);
  }
  const origPeakSample = srcL[z0Start + 10];
  installBank(bankKey, { left: srcL, right: srcR, rate });
  const firstZone = asset(bankKey, 0)!;
  assert.equal(srcL[z0Start + 10], origPeakSample);
  assert(maxWindowRms(firstZone.left, Math.round(rate * 0.03)) > 0.2);
  installBank(bankKey, { left: srcL, right: srcR, rate });
  assert.equal(asset(bankKey, 0)!.left[10], firstZone.left[10]);

  // Sampler Gain up to 4x and Drive soft saturation in WASM playback.
  const n = make("sampler");
  n.sample = 1; // Synth snare
  const runHit = (params: Record<string, number>) => {
    const t = traceModule("sampler", {
      node: n,
      sr: 48000,
      params,
      inputs: { Pitch: true, Velocity: true, Gate: true, Trigger: "trigger" },
    });
    t.setInput("Pitch", 36);
    t.setInput("Velocity", 1);
    t.setInput("Gate", 1);
    t.setInput("Trigger", 0);
    t.step();
    t.setInput("Trigger", 1);
    let sumSq = 0;
    let pk = 0;
    for (let i = 0; i < 2400; i++) {
      t.step();
      const x = t.out("Mono");
      pk = Math.max(pk, Math.abs(x));
      sumSq += x * x;
    }
    t.destroy();
    return { rms: Math.sqrt(sumSq / 2400), pk };
  };
  const base = runHit({ Gain: 1, Drive: 1 });
  const boosted = runHit({ Gain: 4, Drive: 1 });
  assert(Math.abs(boosted.rms / base.rms - 4) < 0.05);
  const driven = runHit({ Gain: 1, Drive: 4 });
  assert(driven.rms > base.rms * 1.6);
  assert(driven.pk <= 1.05);

  // Older saved sampler patches without Drive default cleanly to Drive = 1x (normalized 0).
  const legacy = blankRack();
  const legacyNode = make("sampler");
  delete legacyNode.p.Drive;
  legacy.nodes.push(legacyNode);
  const restored = prepare(blankRack(), {
    voltaflora: 1,
    kind: "patch",
    name: "Legacy",
    patch: legacy,
  }).g;
  const restoredSampler = restored.nodes.find((x: ModuleNode) => x.t === "sampler")!;
  assert.equal(restoredSampler.p.Drive, 0);
  assert.equal(actual(types.sampler.params.Drive, restoredSampler.p.Drive), 1);
  assert.equal(actual(types.sampler.params.Roll, restoredSampler.p.Roll), 0.7);
});

function stepRollStrike(
  t: ReturnType<typeof traceModule>,
  isSampler: boolean,
  spacing: number
): { rms: number; tailRms: number; stereoDiff: number } {
  let sumSq = 0;
  let tailSq = 0;
  let stereoDiff = 0;
  const half = Math.floor(spacing / 2);
  for (let i = 0; i < spacing; i++) {
    t.setInput("Trigger", i < 48 ? 1 : 0);
    t.step();
    const l = isSampler ? t.outL("Stereo") : t.out("Out");
    const r = isSampler ? t.outR("Stereo") : l;
    assert(Number.isFinite(l) && Number.isFinite(r), "non-finite sample during roll");
    const m = 0.5 * (l + r);
    sumSq += m * m;
    if (i >= half) tailSq += m * m;
    stereoDiff += Math.abs(l - r);
  }
  return {
    rms: Math.sqrt(sumSq / spacing),
    tailRms: Math.sqrt(tailSq / (spacing - half)),
    stereoDiff: stereoDiff / spacing,
  };
}

function renderRapidRoll(
  type: string,
  params: Record<string, number>,
  setup?: (node: ModuleNode) => void
): { firstRms: number; lateRms: number; lateTailRms: number; stereoDiff: number } {
  const n = make(type);
  setup?.(n);
  const isSampler = type === "sampler";
  const inputs: Record<string, true | string> = isSampler
    ? { Pitch: true, Velocity: true, Gate: true, Trigger: "trigger" }
    : { Pitch: true, Velocity: true, Trigger: "trigger" };
  const t = traceModule(type, { node: n, sr: 48000, params, inputs });
  t.setInput("Pitch", 36);
  t.setInput("Velocity", 0.55);
  if (isSampler) t.setInput("Gate", 1);

  const spacing = 1920; // 40 ms between hits (16th-triplet / 32nd roll)
  const first = stepRollStrike(t, isSampler, spacing);
  let last = first;
  for (let h = 1; h < 6; h++) last = stepRollStrike(t, isSampler, spacing);
  t.destroy();
  return {
    firstRms: first.rms,
    lateRms: last.rms,
    lateTailRms: last.tailRms,
    stereoDiff: last.stereoDiff,
  };
}

test("roll and ratchet second-order physics on Sampler, Snare, Crash, Metal, and Kick", () => {
  assert.equal(resolveSamplerRollProfile({ bank: "grand", version: 1 }), 0);
  assert.equal(resolveSamplerRollProfile({ bank: "snare_center", version: 1 }), 1);
  assert.equal(resolveSamplerRollProfile({ bank: "crash_crash", version: 1 }), 2);
  assert.equal(resolveSamplerRollProfile({ bank: "hh_closed", version: 1 }), 2);
  assert.equal(resolveSamplerRollProfile({ bank: "kick_snon", version: 1 }), 3);
  assert.equal(resolveSamplerRollProfile({ bank: "Timpani", version: 1 }), 3);

  // Sampler snare & cymbal rolls overlap tails and build continuous sustain + stereo life.
  const smpSnareRaw = renderRapidRoll("sampler", { Roll: 0 }, (n) => {
    n.sample = 1;
  });
  const smpSnareRoll = renderRapidRoll("sampler", { Roll: 1 }, (n) => {
    n.sample = 1;
  });
  const smpHatRaw = renderRapidRoll("sampler", { Roll: 0 }, (n) => {
    n.sample = 3;
  });
  const smpHatRoll = renderRapidRoll("sampler", { Roll: 1 }, (n) => {
    n.sample = 3;
  });
  const crashRoll = renderRapidRoll("crash", { Roll: 0.85, Swell: 0, Decay: 1400 });
  const snareRaw = renderRapidRoll("snare", { Roll: 0 });
  const snareRoll = renderRapidRoll("snare", { Roll: 0.85 });
  const metalRaw = renderRapidRoll("metal", { Roll: 0 });
  const metalRoll = renderRapidRoll("metal", { Roll: 0.85 });
  const kickRoll = renderRapidRoll("kick", { Roll: 0.8 });

  assert(smpSnareRoll.lateTailRms > 0.12 && smpSnareRoll.stereoDiff > 0.01);
  assert(smpSnareRaw.stereoDiff < 1e-6);
  assert(smpHatRoll.lateTailRms > smpHatRaw.lateTailRms * 1.15);
  assert(smpHatRoll.stereoDiff > 0.01 && smpHatRaw.stereoDiff < 1e-6);
  assert(crashRoll.lateRms > crashRoll.firstRms * 1.4);
  assert(snareRoll.lateRms > snareRaw.lateRms * 1.4);
  assert(metalRoll.lateRms > metalRaw.lateRms * 1.2);
  assert(kickRoll.lateRms > 0.05);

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
