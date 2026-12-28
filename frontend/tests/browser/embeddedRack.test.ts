import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser, type Locator, type Page } from "playwright";
import { createServer, type ViteDevServer } from "vite";

let server: ViteDevServer;
let browser: Browser;
let baseUrl: string;
const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";
const errors: string[] = [];

const SINE_PROJECT = `Voltaflora project 1 "Sine Spectrum"
Master volume 0.35

Patch "Sine"
Voices 1
Add osc as osc
Set osc.Wave to Sine
Add spectrum as analyzer
Add vca as level
Set level.Level to 0.2
Connect osc.Out to level.In
Connect level.Out to analyzer.In
Connect note.Pitch to osc.Pitch
Connect level.Out to instrument

Sketch "Held A2"
Bars 1
Meter 4/4
Tempo 90
Playback clip
Play A2 at 0 for 16 velocity 1
`;

const EMBED_HARNESS_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8"><title>EmbeddedRack Harness</title>
    <style>
      body { background: #121518; margin: 0; padding: 16px; }
      .host-prose a { color: #2563eb; text-decoration: underline; }
      .rack-two { margin-top: 16px; }
    </style>
  </head>
  <body>
    <article class="host-prose" style="max-width: 720px; min-height: 2400px; margin: 0 auto;">
      <div id="embed-host"></div>
    </article>
    <script type="module">
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { EmbeddedRack } from "/src/embed/index.ts";

      const agentText = [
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

      const root = createRoot(document.getElementById("embed-host"));
      window.__unmountEmbeds = () => root.unmount();

      root.render(
        React.createElement(
          "div",
          null,
          React.createElement(EmbeddedRack, {
            className: "rack-one",
            agentText: window.__rackOneText ?? agentText,
            height: 520,
            openInVoltafloraUrl: "https://voltaflora.ahara.io/?open=lowpass-ex",
            policy: {
              modules: ["osc", "filter", "vca", "analyzer"],
              inspect: ["scope", "spectrum"],
              editable: {
                params: { "filter.Cutoff": [0.2, 0.75] },
                analog: ["filter"],
              },
            },
          }),
          React.createElement(EmbeddedRack, {
            className: "rack-two",
            agentText,
            title: "First Voice",
            height: 380,
            openInVoltafloraUrl: "https://voltaflora.ahara.io/?seed=first-voice",
            policy: {
              modules: ["osc", "env", "vca"],
              editable: {
                params: {
                  "osc.Tune": true,
                  "env.Attack": true,
                  "env.Decay": true,
                  "env.Release": true,
                  "vca.Level": true,
                },
                wires: ["vca.In", "osc.Pitch", "instrument"],
              },
            },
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

async function openHarnessPage(rackOneText?: string): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (err) => errors.push(err.message));
  if (rackOneText) {
    await page.addInitScript((agentText) => {
      (window as unknown as { __rackOneText: string }).__rackOneText = agentText;
    }, rackOneText);
  }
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

async function assertSingleRowAndCables(
  page: Page,
  selector: string,
  expectedNotes: number
): Promise<void> {
  const metrics = await page.locator(selector).evaluate((root) => {
    const rackRect = root.querySelector(".vf-rack")!.getBoundingClientRect();
    const board = root.querySelector(".vf-board") as HTMLElement;
    const wires = [...root.querySelectorAll<SVGGElement>(".vf-wire")];
    const maxWireBottom = Math.max(...wires.map((w) => w.getBoundingClientRect().bottom));
    const pills = [...root.querySelectorAll<HTMLElement>(".vf-note-source")];
    const sock = pills[0]!.querySelector(".vf-socket")!.getBoundingClientRect();
    const label = pills[0]!.querySelector(".vf-jack-label")!.getBoundingClientRect();
    const cardTops = [...root.querySelectorAll<HTMLElement>(".vf-modules > .vf-card")].map((c) =>
      Math.round(c.getBoundingClientRect().top)
    );
    return {
      noteCount: pills.length,
      rackBottom: rackRect.bottom,
      maxWireBottom,
      socketBeforeLabel: sock.right <= label.left + 2,
      uniqueRowCount: new Set(cardTops).size,
      horizontalOverflow: board.scrollWidth - board.clientWidth,
    };
  });
  expect(metrics.noteCount).toBe(expectedNotes);
  expect(metrics.maxWireBottom).toBeLessThanOrEqual(metrics.rackBottom + 4);
  expect(metrics.socketBeforeLabel).toBe(true);
  expect(metrics.uniqueRowCount).toBe(1);
  expect(metrics.horizontalOverflow).toBeLessThanOrEqual(1);
}

test("enforces default-locked controls, clamped parameter sweeps, reset, cables, and inspect panels", async () => {
  const page = await openHarnessPage();
  try {
    const box = await page.locator(".rack-one").boundingBox();
    expect(Math.round(box!.height)).toBe(520);
    expect(await page.locator(".rack-one svg.vf-wires .vf-wire").count()).toBeGreaterThanOrEqual(3);

    await assertSingleRowAndCables(page, ".rack-one", 1);
    await assertSingleRowAndCables(page, ".rack-two", 2);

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

    await cutoff.hover();
    await page.mouse.wheel(0, -200);
    expect(Number(await cutoff.getAttribute("aria-valuenow"))).toBeCloseTo(clampedHz, 0);
    await page.evaluate(() => window.scrollTo(0, 0));

    const dial = (await cutoff.locator("svg").boundingBox())!;
    const [x, y] = [dial.x + dial.width / 2, dial.y + dial.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y, { steps: 4 });
    await page.mouse.up();
    expect(Number(await cutoff.getAttribute("aria-valuenow"))).toBeLessThan(clampedHz);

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

function expectA2Peak(chart: Locator, range: "music" | "nyquist") {
  return expect
    .poll(() =>
      chart.evaluate((el, range) => {
        const canvas = el as HTMLCanvasElement;
        const { width, height } = canvas;
        const pixels = canvas.getContext("2d")!.getImageData(0, 0, width, height).data;
        const columns: number[] = [];
        // Measure the trace inside the plot, above -60 dBFS.
        const limit = 46 + 0.75 * (height - 82);
        for (let x = 60; x < width - 16; x++) {
          for (let y = 46; y < limit; y++) {
            const i = (y * width + x) * 4;
            if (pixels[i + 2] > 180 && pixels[i + 2] - pixels[i] > 65) {
              columns.push(x);
              break;
            }
          }
        }
        const contexts = (window as unknown as { __vfContexts: AudioContext[] }).__vfContexts;
        const position =
          range === "nyquist"
            ? 110 / (contexts[0].sampleRate / 2)
            : Math.log(110 / 20) / Math.log(5000 / 20);
        const expected = 60 + (width - 76) * position;
        return {
          hasPeak: columns.length > 0,
          offFrequency: columns.filter((x) => Math.abs(x - expected) >= 5),
        };
      }, range)
    )
    .toEqual({ hasPeak: true, offFrequency: [] });
}

// This playback check needs a headless engine with a working audio output on CI.
test.runIf(engine === "chromium")(
  "shows the same clean A2 peak in rack and master Music and Nyquist views",
  async () => {
    const page = await openHarnessPage(SINE_PROJECT);
    try {
      const master = page.locator('.rack-one canvas[data-inspect-target="spectrum"]');
      const rack = page.locator('.rack-one canvas[data-display="analyzer"]');
      await page.locator(".rack-one [data-testid=vf-play-toggle]").click();
      await expectA2Peak(master, "music");
      await expectA2Peak(rack, "music");

      for (const chart of [master, rack]) {
        await chart
          .locator("..")
          .getByRole("combobox", { name: "Spectrum range" })
          .selectOption("nyquist");
        await expectA2Peak(chart, "nyquist");
      }
    } finally {
      await page.close();
    }
  }
);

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
    const cardBefore = (await page.locator('.rack-one [data-id="osc"]').boundingBox())!.height;
    await playOne.click();
    await expect.poll(() => playOne.getAttribute("aria-pressed")).toBe("true");
    expect(await readCtxStates()).toHaveLength(1);
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          let frames = 10;
          const step = () => (--frames <= 0 ? resolve() : requestAnimationFrame(step));
          requestAnimationFrame(step);
        })
    );
    const cardAfter = (await page.locator('.rack-one [data-id="osc"]').boundingBox())!.height;
    expect(Math.abs(cardAfter - cardBefore)).toBeLessThanOrEqual(2);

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

test("disconnects and reconnects wires via output-first click, input-first click, and pointer drag", async () => {
  const page = await openHarnessPage();
  try {
    const wires = page.locator(".rack-two svg.vf-wires .vf-wire");
    const initialCount = await wires.count();
    const pitchOut = page.locator('.rack-two [data-port="note.Pitch"]');
    const pitchIn = page.locator('.rack-two [data-port="osc.Pitch"]');
    const mainOut = page.locator('.rack-two [data-port="vca.Out"]');
    const mainIn = page.locator('.rack-two [data-port="strips.Main"]');

    // 1. Click occupied input to unplug, then click output -> input to reconnect
    await pitchIn.click();
    await expect.poll(() => wires.count()).toBe(initialCount - 1);
    await pitchOut.click();
    await pitchIn.click();
    await expect.poll(() => wires.count()).toBe(initialCount);

    // 2. Click occupied input to unplug, then click empty input -> output to reconnect
    await pitchIn.click();
    await expect.poll(() => wires.count()).toBe(initialCount - 1);
    await pitchIn.click();
    await pitchOut.click();
    await expect.poll(() => wires.count()).toBe(initialCount);

    // 3. Drag occupied Audio Out input onto empty space to unplug, then drag vca.Out -> Audio Out In
    await mainIn.scrollIntoViewIfNeeded();
    const unplugBox = (await mainIn.boundingBox())!;
    await page.mouse.move(unplugBox.x + unplugBox.width / 2, unplugBox.y + unplugBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(unplugBox.x - 40, unplugBox.y - 60, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => wires.count()).toBe(initialCount - 1);

    // Re-measure both sockets after the unplug rerender so coordinates stay fresh in WebKit.
    await mainOut.scrollIntoViewIfNeeded();
    await mainIn.scrollIntoViewIfNeeded();
    const outBox = (await mainOut.boundingBox())!;
    const inBox = (await mainIn.boundingBox())!;
    await page.mouse.move(outBox.x + outBox.width / 2, outBox.y + outBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(inBox.x + inBox.width / 2, inBox.y + inBox.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => wires.count()).toBe(initialCount);
  } finally {
    await page.close();
  }
});
