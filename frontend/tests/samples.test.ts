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
import { make } from "../src/modules/modules";
import { blankRack, prepare } from "../src/documents/documents";
import { readDocument, describe } from "../src/documents/recipe";
import { traceModule } from "./traceModule";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
test("sample-check", async () => {
  let total = 0,
    peak = 0;
  for (const [key, bank] of Object.entries<any>(banks)) {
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
      prepare(blankRack(), saved).g.nodes.find((x: any) => x.t === "sampler").sample,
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
      total++;
    }
    zonePlay.destroy();
    if (bank.group === "Keys") {
      const keysPlay = traceModule("sampler", {
        node: n,
        sr: 48000,
        params: { Blend: 1, Crossfade: 12, Mode: 2 },
        inputs: { Pitch: true, Velocity: true, Rate: true, Gate: true, Trigger: "trigger" },
      });
      keysPlay.setInput("Rate", 1);
      keysPlay.setInput("Gate", 1);
      for (let key = 21; key <= 108; key += 3)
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
      keysPlay.destroy();
    }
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
