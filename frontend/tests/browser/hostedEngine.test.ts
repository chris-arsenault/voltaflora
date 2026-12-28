import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit, type Browser } from "playwright";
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

const TONE_PROJECT = `Voltaflora project 1 "Hosted Check"
Master volume 0.5

Patch "Sine"
Voices 1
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
Tempo 90
Playback clip
Play A2 at 0 for 16 velocity 1
`;

const RIG_TONE_PROJECT = `Voltaflora project 1 "Hosted Rig Check"
Master volume 0.5

Patch "Sine"
Voices 1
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
Tempo 90
Playback clip
Play A2 at 0 for 16 velocity 1

Bench patch "warm"
Voices 1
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
`;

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
    const full = path.join(ENGINE_DIR, file);
    readFile(full)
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

function buildRigHtml(engineUrl: string): string {
  return `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Hosted Rig Test</title></head>
  <body>
    <button id="play-rig" type="button">Play Rig</button>
    <script type="module">
      import { createSynth, createRig } from ${JSON.stringify(engineUrl)};

      const doc = ${JSON.stringify(RIG_TONE_PROJECT)};
      window.__rigLoaded = typeof createSynth === "function" && typeof createRig === "function";

      document.getElementById("play-rig").addEventListener("click", async () => {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.connect(ctx.destination);
        const rig = createRig({ document: doc, context: ctx, destination: analyser });
        window.__rig = rig;
        window.__ctx = ctx;
        window.__analyser = analyser;
        try {
          await rig.play();
          rig.cue("boost");
          rig.layer("muffle", true);
          const afterLayerOn = rig.snapshot();
          rig.layer("muffle", false);
          const afterLayerOff = rig.snapshot();
          rig.state("warm", { fade: 0.05 });
          const afterState = rig.snapshot();
          window.__rigResult = {
            ok: true,
            state: ctx.state,
            afterLayerOn,
            afterLayerOff,
            afterState,
          };
        } catch (err) {
          window.__rigResult = {
            ok: false,
            state: ctx.state,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      });
    </script>
  </body>
</html>`;
}

function createAppServer(engineUrl: string): Server {
  const synthHtml = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Hosted Engine Test</title></head>
  <body>
    <button id="play" type="button">Play</button>
    <script type="module">
      import { createSynth } from ${JSON.stringify(engineUrl)};

      const doc = ${JSON.stringify(TONE_PROJECT)};
      window.__engineLoaded = typeof createSynth === "function";

      document.getElementById("play").addEventListener("click", async () => {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.connect(ctx.destination);
        const synth = createSynth({ document: doc, context: ctx, destination: analyser });
        window.__synth = synth;
        window.__ctx = ctx;
        window.__analyser = analyser;
        try {
          await synth.play();
          synth.set({ "level.Level": 0.5 }, { fade: 0.05 });
          synth.setTempo(110);
          window.__playResult = { ok: true, state: ctx.state };
        } catch (err) {
          window.__playResult = {
            ok: false,
            state: ctx.state,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      });
    </script>
  </body>
</html>`;
  const rigHtml = buildRigHtml(engineUrl);
  return http.createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(reqPath === "/rig" ? rigHtml : synthHtml);
  });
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
  requestedAssets.clear();
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  try {
    await page.goto(`${appOrigin}/`);
    await page.waitForFunction(
      () => (window as unknown as { __engineLoaded?: boolean }).__engineLoaded === true
    );
    await page.click("#play");
    await page.waitForFunction(
      () => (window as unknown as { __playResult?: unknown }).__playResult !== undefined
    );

    const result = await page.evaluate(
      () =>
        (window as unknown as { __playResult: { ok: boolean; state: string; error?: string } })
          .__playResult
    );

    expect(errors).toEqual([]);
    const fetched = [...requestedAssets];
    expect(fetched).toContain("engine.js");
    expect(fetched.some((f) => /^voltaflora-worklet\.[a-f0-9]+\.js$/.test(f))).toBe(true);
    expect(fetched.some((f) => /^dsp_kernel\.[a-f0-9]+\.wasm$/.test(f))).toBe(true);

    if (engineName === "chromium") {
      expect(result.ok).toBe(true);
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
    } else if (!result.ok) {
      // Headless Linux runners without an audio device leave AudioContext suspended.
      expect(result.state).toBe("suspended");
    }

    await page.evaluate(async () => {
      const w = window as unknown as {
        __synth?: { stop: () => void; dispose: () => void };
        __ctx?: AudioContext;
      };
      w.__synth?.stop();
      w.__synth?.dispose();
      await w.__ctx?.close();
    });
  } finally {
    await page.close();
  }
});

test("loads and runs createRig cross-origin from the hosted ESM engine bundle", async () => {
  requestedAssets.clear();
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));

  try {
    await page.goto(`${appOrigin}/rig`);
    await page.waitForFunction(
      () => (window as unknown as { __rigLoaded?: boolean }).__rigLoaded === true
    );
    await page.click("#play-rig");
    await page.waitForFunction(
      () => (window as unknown as { __rigResult?: unknown }).__rigResult !== undefined
    );

    const result = await page.evaluate(
      () =>
        (
          window as unknown as {
            __rigResult: {
              ok: boolean;
              state: string;
              error?: string;
              afterLayerOn?: { activeLayers: string[] };
              afterLayerOff?: { activeLayers: string[] };
              afterState?: {
                activeState: string;
                tempo: number;
                slots: { inst: Record<number, { patch: string }> };
              };
            };
          }
        ).__rigResult
    );

    expect(errors).toEqual([]);
    const fetched = [...requestedAssets];
    expect(fetched).toContain("engine.js");
    expect(fetched.some((f) => /^voltaflora-worklet\.[a-f0-9]+\.js$/.test(f))).toBe(true);
    expect(fetched.some((f) => /^dsp_kernel\.[a-f0-9]+\.wasm$/.test(f))).toBe(true);

    if (result.ok) {
      expect(result.afterLayerOn?.activeLayers).toEqual(["muffle"]);
      expect(result.afterLayerOff?.activeLayers).toEqual([]);
      expect(result.afterState?.activeState).toBe("warm");
      expect(result.afterState?.tempo).toBe(115);
      expect(result.afterState?.slots.inst[1].patch).toBe("warm");
    }

    if (engineName === "chromium") {
      expect(result.ok).toBe(true);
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
    } else if (!result.ok) {
      expect(result.state).toBe("suspended");
    }

    await page.evaluate(async () => {
      const w = window as unknown as {
        __rig?: { stop: () => void; dispose: () => void };
        __ctx?: AudioContext;
      };
      w.__rig?.stop();
      w.__rig?.dispose();
      await w.__ctx?.close();
    });
  } finally {
    await page.close();
  }
});
