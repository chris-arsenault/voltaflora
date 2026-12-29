import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ENGINE_DIR = path.join(ROOT, "dist/engine/v1");
const engines = { chromium, firefox, webkit };
const engineName = process.env.BROWSER || "chromium";

const MIME: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".ts": "text/plain; charset=utf-8",
};

const BASE_BODY = `Master volume 0.5

Patch "Sine"
Voices 4
Add osc as osc
Set osc.Wave to Sine
Add vca as level
Set level.Level to 0.4
Connect note.Pitch to osc.Pitch
Connect osc.Out to level.In
Connect level.Out to instrument

Sketch "Hold"
Bars 1
Meter 4/4
Tempo 140
Key D Minor
Playback clip
Play A2 at 0 for 16 velocity 1
`;

const TONE_PROJECT = `Voltaflora project 1 "Hosted Check"\n${BASE_BODY}`;

const RIG_TONE_PROJECT = `Voltaflora project 1 "Hosted Rig Check"
${BASE_BODY}
Bench patch "warm"
Voices 4
Add osc as osc
Set osc.Wave to Tri
Add vca as level
Set level.Level to 0.45
Connect note.Pitch to osc.Pitch
Connect osc.Out to level.In
Connect level.Out to instrument

State "warm" {"tempo":115,"inst":{"1":{"patch":"warm"}}}
Cue "boost" {"fade":0.05,"set":{"level.Level":0.55}}
Layer "muffle" {"fade":0.05,"set":{"level.Level":0.25}}
Layer "phrygian" {"key":{"root":"D","scale":"Phrygian"}}
`;

interface KeyInfo {
  root: number;
  scale: string;
  transpose?: number;
}

interface SynthRunResult {
  ok: boolean;
  state: string;
  error?: string;
  hasApis?: boolean;
  initialKey?: KeyInfo;
  remappedKey?: KeyInfo;
  restoredKey?: KeyInfo;
}

interface RigSnapSubset {
  activeState?: string;
  activeLayers?: string[];
  tempo?: number;
  slots: { inst: Record<number, { patch?: string; key: KeyInfo }> };
}

interface RigRunResult {
  ok: boolean;
  state: string;
  error?: string;
  hasApis: boolean;
  initialKey: KeyInfo;
  afterPhrygianOn: RigSnapSubset;
  afterPhrygianOff: RigSnapSubset;
  afterLayerOn: RigSnapSubset;
  afterLayerOff: RigSnapSubset;
  afterState: RigSnapSubset;
}

let assetServer: Server;
let appServer: Server;
let assetOrigin: string;
let appOrigin: string;
let browser: Browser;
const requestedAssets = new Set<string>();

function listen(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port));
  });
}

function createAssetServer(): Server {
  return http.createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (!reqPath.startsWith("/engine/v1/")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const file = path.basename(reqPath);
    readFile(path.join(ENGINE_DIR, file))
      .then((body) => {
        requestedAssets.add(file);
        res.writeHead(200, {
          "Content-Type": MIME[path.extname(file)] ?? "application/octet-stream",
        });
        res.end(body);
      })
      .catch(() => {
        res.writeHead(404);
        res.end();
      });
  });
}

function buildSynthHtml(engineUrl: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Hosted Engine Test</title></head>
<body><button id="play" type="button">Play</button><script type="module">
import { createSynth } from ${JSON.stringify(engineUrl)};
const doc = ${JSON.stringify(TONE_PROJECT)};
window.__loaded = typeof createSynth === "function";
document.getElementById("play").addEventListener("click", async () => {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.connect(ctx.destination);
  const beats = [];
  window.__beats = beats;
  const synth = createSynth({
    document: doc, context: ctx, destination: analyser,
    onBeat(beat, bar) { beats.push({ beat, bar }); },
  });
  window.__handle = synth; window.__ctx = ctx; window.__analyser = analyser;
  try {
    await synth.play();
    synth.set({ "level.Level": 0.5 }, { fade: 0.05 });
    synth.setTempo(150);
    const initialKey = synth.getKey();
    synth.setKey({ root: "D", scale: "Phrygian" });
    const remappedKey = synth.getKey();
    synth.trigger({ degree: [0, 2, 4], octave: 4, duration: "1/8", quantize: "immediate" });
    synth.trigger({ drum: "kick", velocity: 0.9, quantize: "immediate" });
    synth.setKey(null);
    const restoredKey = synth.getKey();
    window.__result = {
      ok: true, state: ctx.state,
      hasApis: typeof synth.setKey === "function" && typeof synth.getKey === "function" && typeof synth.trigger === "function",
      initialKey, remappedKey, restoredKey,
    };
  } catch (err) {
    window.__result = { ok: false, state: ctx.state, error: err instanceof Error ? err.message : String(err) };
  }
});
</script></body></html>`;
}

function buildRigHtml(engineUrl: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Hosted Rig Test</title></head>
<body><button id="play" type="button">Play Rig</button><script type="module">
import { createSynth, createRig } from ${JSON.stringify(engineUrl)};
const doc = ${JSON.stringify(RIG_TONE_PROJECT)};
window.__loaded = typeof createSynth === "function" && typeof createRig === "function";
document.getElementById("play").addEventListener("click", async () => {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  analyser.connect(ctx.destination);
  const beats = [];
  window.__beats = beats;
  const rig = createRig({
    document: doc, context: ctx, destination: analyser,
    onBeat(beat, bar) { beats.push({ beat, bar }); },
  });
  window.__handle = rig; window.__ctx = ctx; window.__analyser = analyser;
  try {
    await rig.play();
    const initialKey = rig.snapshot().slots.inst[1].key;
    rig.layer("phrygian", true);
    const afterPhrygianOn = rig.snapshot();
    rig.trigger({ degree: [0, 2, 4], octave: 4, duration: "1/8", quantize: "immediate" });
    rig.trigger({ drum: "kick", velocity: 0.85, quantize: "immediate" });
    rig.layer("phrygian", false);
    const afterPhrygianOff = rig.snapshot();
    rig.cue("boost");
    rig.layer("muffle", true);
    const afterLayerOn = rig.snapshot();
    rig.layer("muffle", false);
    const afterLayerOff = rig.snapshot();
    rig.state("warm", { fade: 0.05 });
    const afterState = rig.snapshot();
    window.__result = {
      ok: true, state: ctx.state,
      hasApis: typeof rig.trigger === "function" && typeof rig.synth.setKey === "function" && typeof rig.synth.getKey === "function",
      initialKey, afterPhrygianOn, afterPhrygianOff, afterLayerOn, afterLayerOff, afterState,
    };
  } catch (err) {
    window.__result = { ok: false, state: ctx.state, error: err instanceof Error ? err.message : String(err) };
  }
});
</script></body></html>`;
}

function createAppServer(engineUrl: string): Server {
  const synthHtml = buildSynthHtml(engineUrl);
  const rigHtml = buildRigHtml(engineUrl);
  return http.createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(reqPath === "/rig" ? rigHtml : synthHtml);
  });
}

function assertHostedAssets(): void {
  const fetched = [...requestedAssets];
  expect(fetched).toContain("engine.js");
  expect(fetched.some((f) => /^voltaflora-worklet\.[a-f0-9]+\.js$/.test(f))).toBe(true);
  expect(fetched.some((f) => /^dsp_kernel\.[a-f0-9]+\.wasm$/.test(f))).toBe(true);
}

async function verifyAudioAndBeats(page: Page, ok: boolean, state: string): Promise<void> {
  if (engineName !== "chromium") {
    if (!ok) expect(state).toBe("suspended");
    return;
  }
  expect(ok).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const analyser = (window as unknown as { __analyser: AnalyserNode }).__analyser;
        const buf = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i]));
        return peak > 0.05;
      })
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const beats = (window as unknown as { __beats: Array<{ beat: number; bar: number }> })
          .__beats;
        return beats.some((b) => Number.isInteger(b.beat) && b.beat >= 1 && b.bar >= 1);
      })
    )
    .toBe(true);
}

async function runHostedPage<T extends { ok: boolean; state: string }>(
  route: string,
  verify: (result: T) => void
): Promise<void> {
  requestedAssets.clear();
  const page = await browser.newPage();
  const errors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  try {
    await page.goto(`${appOrigin}${route}`);
    await page.waitForFunction(
      () => (window as unknown as { __loaded?: boolean }).__loaded === true
    );
    await page.click("#play");
    await page.waitForFunction(
      () => (window as unknown as { __result?: unknown }).__result !== undefined
    );
    const result = await page.evaluate(() => (window as unknown as { __result: T }).__result);

    expect(errors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    assertHostedAssets();
    verify(result);
    await verifyAudioAndBeats(page, result.ok, result.state);

    await page.evaluate(async () => {
      const w = window as unknown as {
        __handle?: { stop: () => void; dispose: () => void };
        __ctx?: AudioContext;
      };
      w.__handle?.stop();
      w.__handle?.dispose();
      await w.__ctx?.close();
    });
    expect(errors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  } finally {
    await page.close();
  }
}

beforeAll(async () => {
  execFileSync(process.execPath, [path.join(ROOT, "build-engine.ts")], {
    cwd: ROOT,
    stdio: "pipe",
  });
  assetServer = createAssetServer();
  const assetPort = await listen(assetServer);
  assetOrigin = `http://127.0.0.1:${assetPort}`;
  appServer = createAppServer(`${assetOrigin}/engine/v1/engine.js`);
  const appPort = await listen(appServer);
  appOrigin = `http://127.0.0.1:${appPort}`;
  browser = await engines[engineName as keyof typeof engines].launch();
});

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => appServer?.close(() => resolve()));
  await new Promise<void>((resolve) => assetServer?.close(() => resolve()));
});

test("loads and runs the hosted standalone ESM engine cross-origin without a bundler", async () => {
  await runHostedPage<SynthRunResult>("/", (result) => {
    if (!result.ok) return;
    expect(result.hasApis).toBe(true);
    expect(result.initialKey).toEqual({ root: 2, scale: "Minor", transpose: 0 });
    expect(result.remappedKey).toEqual({ root: 2, scale: "Phrygian", transpose: 0 });
    expect(result.restoredKey).toEqual({ root: 2, scale: "Minor", transpose: 0 });
  });
});

test("loads and runs createRig cross-origin from the hosted ESM engine bundle", async () => {
  await runHostedPage<RigRunResult>("/rig", (result) => {
    if (!result.ok) return;
    expect(result.hasApis).toBe(true);
    expect(result.initialKey).toEqual({ root: 2, scale: "Minor" });
    expect(result.afterPhrygianOn.slots.inst[1].key).toEqual({ root: 2, scale: "Phrygian" });
    expect(result.afterPhrygianOff.slots.inst[1].key).toEqual({ root: 2, scale: "Minor" });
    expect(result.afterLayerOn.activeLayers).toEqual(["muffle"]);
    expect(result.afterLayerOff.activeLayers).toEqual([]);
    expect(result.afterState.activeState).toBe("warm");
    expect(result.afterState.tempo).toBe(115);
    expect(result.afterState.slots.inst[1].patch).toBe("warm");
    expect(result.afterState.slots.inst[1].key).toEqual({ root: 2, scale: "Minor" });
  });
});
