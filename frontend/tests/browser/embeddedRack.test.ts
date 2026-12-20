import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let browser: Browser;
let baseUrl: string;
const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";
const errors: string[] = [];

const EMBED_HARNESS_HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>EmbeddedRack Harness</title></head>
  <body>
    <div id="embed-host"></div>
    <script type="module">
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { decomposeDocument } from "/src/documents/componentGraph.ts";
      import { agentTextToDocument } from "/src/documents/agentGzip.ts";
      import { EmbeddedRack } from "/src/embed/index.ts";

      const patchText = [
        'Voltaflora patch 1 "Low-Pass Exercise"',
        "Voices 2",
        "Add osc as osc",
        "Set osc.Wave to Saw",
        "Add filter as filter",
        "Set filter.Cutoff to 1200",
        "Set filter.Res to 0.25",
        "Add env as env",
        "Add vca as vca",
        "Set vca.Level to 0.7",
        "Connect note.Pitch to osc.Pitch",
        "Connect note.Gate to env.Gate",
        "Connect osc.Out to filter.In",
        "Connect filter.Out to vca.In",
        "Connect env.Env to vca.CV",
        "Connect vca.Out to instrument",
      ].join("\\n");

      const doc = agentTextToDocument(patchText);
      const bundle = await decomposeDocument(doc);
      const root = createRoot(document.getElementById("embed-host"));
      window.__unmountEmbeds = () => root.unmount();

      root.render(
        React.createElement(
          "div",
          null,
          React.createElement(EmbeddedRack, {
            className: "rack-one",
            bundle,
            height: 520,
            openInVoltafloraUrl: "https://voltaflora.ahara.io/?open=lowpass-ex",
            policy: {
              modules: ["osc", "filter", "vca"],
              inspect: ["scope", "spectrum"],
              editable: {
                params: { "filter.Cutoff": [0.2, 0.75] },
                analog: ["filter"],
              },
            },
          }),
          React.createElement(EmbeddedRack, {
            className: "rack-two",
            bundle,
            title: "Second Exercise",
            height: 420,
          })
        )
      );
    </script>
  </body>
</html>`;

beforeAll(async () => {
  const dev = await createServer({
    server: { host: "127.0.0.1", port: 0, strictPort: false, watch: null },
  });
  server = await dev.listen();
  baseUrl = server.resolvedUrls!.local[0];
  browser = await engines[engine as keyof typeof engines].launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

async function openHarnessPage(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (err) => errors.push(err.message));
  await page.addInitScript(() => {
    const NativeCtx = window.AudioContext;
    const contexts: AudioContext[] = [];
    (window as unknown as { __vfContexts: AudioContext[] }).__vfContexts = contexts;
    window.AudioContext = class extends NativeCtx {
      constructor(opts?: AudioContextOptions) {
        super(opts);
        contexts.push(this);
      }
    };
  });
  await page.route(`${baseUrl}__embed-harness`, async (route) => {
    const body = await server.transformIndexHtml("/__embed-harness", EMBED_HARNESS_HTML);
    await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
  });
  await page.goto(`${baseUrl}__embed-harness`);
  await page.locator(".rack-one [data-testid=vf-rack]").waitFor();
  await page.locator(".rack-two [data-testid=vf-rack]").waitFor();
  return page;
}

test("enforces default-locked controls, clamped parameter sweeps, reset, cables, and inspect panels", async () => {
  const page = await openHarnessPage();
  try {
    const box = await page.locator(".rack-one").boundingBox();
    expect(Math.round(box!.height)).toBe(520);
    expect(await page.locator(".rack-one svg.vf-wires .vf-wire").count()).toBeGreaterThanOrEqual(3);
    expect(await page.locator(".rack-one canvas[data-inspect-target]").count()).toBe(2);
    expect(await page.locator(".rack-one [data-testid=vf-open-link]").getAttribute("href")).toBe(
      "https://voltaflora.ahara.io/?open=lowpass-ex"
    );

    const lockedKnob = page.locator('.rack-one [data-knob="osc.Wave"]');
    expect(await lockedKnob.getAttribute("aria-disabled")).toBe("true");

    const cutoff = page.locator('.rack-one [data-knob="filter.Cutoff"]');
    expect(await cutoff.getAttribute("aria-disabled")).toBe("false");
    const initialHz = Number(await cutoff.getAttribute("aria-valuenow"));
    const maxHz = Number(await cutoff.getAttribute("aria-valuemax"));

    await cutoff.focus();
    await page.keyboard.press("End");
    const clampedHz = Number(await cutoff.getAttribute("aria-valuenow"));
    expect(clampedHz).toBeCloseTo(maxHz, 0);
    expect(clampedHz).toBeLessThan(18000);

    const anaBtn = page.locator('.rack-one [data-analog-toggle="filter"]');
    expect(await anaBtn.getAttribute("aria-pressed")).toBe("false");
    await anaBtn.click();
    expect(await anaBtn.getAttribute("aria-pressed")).toBe("true");

    await page.locator(".rack-one [data-testid=vf-reset]").click();
    expect(Number(await cutoff.getAttribute("aria-valuenow"))).toBeCloseTo(initialHz, 0);
    expect(await anaBtn.getAttribute("aria-pressed")).toBe("false");
  } finally {
    await page.close();
  }
});

test("lazy-boots AudioContext on Play, pauses sibling embedded racks, and closes on unmount", async () => {
  const page = await openHarnessPage();
  try {
    const readCtxStates = () =>
      page.evaluate(() =>
        (window as unknown as { __vfContexts: AudioContext[] }).__vfContexts.map((c) => c.state)
      );

    expect(await readCtxStates()).toEqual([]);

    const playOne = page.locator(".rack-one [data-testid=vf-play-toggle]");
    const playTwo = page.locator(".rack-two [data-testid=vf-play-toggle]");
    await playOne.click();
    await expect.poll(() => playOne.getAttribute("aria-pressed")).toBe("true");
    expect(await readCtxStates()).toHaveLength(1);

    await playTwo.click();
    await expect.poll(() => playTwo.getAttribute("aria-pressed")).toBe("true");
    await expect.poll(() => playOne.getAttribute("aria-pressed")).toBe("false");

    await page.evaluate(() => {
      (window as unknown as { __unmountEmbeds: () => void }).__unmountEmbeds();
    });
    await expect
      .poll(async () => (await readCtxStates()).every((state) => state === "closed"))
      .toBe(true);
  } finally {
    await page.close();
  }
});
