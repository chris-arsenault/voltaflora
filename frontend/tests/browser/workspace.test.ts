import { bloom } from "../fixtures/presets";
import { startCatalogTestServer, type CatalogTestServer } from "./catalogTestServer";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
import { createServer, preview, type ViteDevServer, type PreviewServer } from "vite";

let catalog: CatalogTestServer;
let server: ViteDevServer | PreviewServer;
let browser: Browser;
let url: string;
const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";

beforeAll(async () => {
  catalog = await startCatalogTestServer();
  const options = { host: "127.0.0.1", port: 0, strictPort: false };
  server =
    process.env.VF_STAGE === "release"
      ? await preview({ preview: options })
      : await (await createServer({ server: { ...options, watch: null } })).listen();
  url = server.resolvedUrls!.local[0];
  browser = await engines[engine as keyof typeof engines].launch();
});
afterAll(async () => {
  await browser?.close();
  await server?.close();
  await catalog?.stop();
});

const errors: string[] = [];
afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});
async function openEditor() {
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(msg.text());
  });
  await page.addInitScript((cfg) => {
    window.__APP_CONFIG__ = cfg;
    localStorage.setItem("voltaflora-orientation-1", "done");
    const worklet = Object.getPrototypeOf(
      new OfflineAudioContext(2, 128, 44100).audioWorklet
    ) as Worklet;
    const load = worklet.addModule;
    worklet.addModule = async function (url, options) {
      await load.call(this, url, options);
      document.body.dataset.processor = String(url);
    };
    const native = AudioWorkletNode;
    window.AudioWorkletNode = class extends native {
      constructor(...args: ConstructorParameters<typeof native>) {
        super(...args);
        if (args[1] === "olos-analysis") {
          const data = document.body.dataset;
          data.analysers = String(Number(data.analysers ?? 0) + 1);
        }
        this.port.addEventListener("message", (event) => {
          if (event.data?.[13]?.peak > 0) document.body.dataset.audible = "true";
        });
        this.port.start();
      }
    };
  }, catalog.runtimeConfig(url));
  await page.goto(url);
  return page;
}

async function click(page: Page, ...selectors: string[]) {
  for (const selector of selectors) await page.click(selector);
}
test("review a song, play through the worklet, edit sequence views and recover after reload", async () => {
  const page = await openEditor();
  try {
    const guide = await page.evaluate(async () => {
      const response = await fetch("/agent-guide.md");
      return {
        status: response.status,
        type: response.headers.get("content-type"),
        head: (await response.text()).split("\n")[0],
      };
    });
    expect(guide.status).toBe(200);
    expect(guide.type).toContain("text/markdown");
    expect(guide.head).toBe("# Voltaflora 1 authoring guide for agents");
    await page.locator("#projectName").fill("Steps at dusk");
    await page.locator("#projectName").press("Tab");
    await page.click("[data-do=play]");
    await page.waitForFunction(() => document.body.dataset.processor);
    if (
      engine === "firefox" &&
      !(await page.evaluate(async () =>
        (await navigator.mediaDevices.enumerateDevices()).some(
          (device) => device.kind === "audiooutput"
        )
      ))
    ) {
      console.info("Verifying Firefox offline worklet output");
      // Firefox on Linux without an output device leaves live contexts suspended.
      // Exercise the same worklet through the browser's offline rendering graph.
      const peaks = await page.evaluate(async (g) => {
        const audio = new OfflineAudioContext(2, 44100, 44100);
        await audio.audioWorklet.addModule(document.body.dataset.processor!);
        const node = new AudioWorkletNode(audio, "voltaflora", { outputChannelCount: [2] });
        node.connect(audio.destination);
        node.port.postMessage({ g, mode: 0, run: true, reset: true });
        const buffer = await audio.startRendering();
        return [0, 1].map((i) =>
          buffer.getChannelData(i).some((sample) => Math.abs(sample) > 0.001)
        );
      }, bloom());
      expect(peaks).toEqual([true, true]);
    } else
      await page.waitForFunction(
        () =>
          document.querySelector("#clock")?.textContent !== "01.01.01" &&
          document.querySelector("[data-do=play]")?.getAttribute("aria-label") === "Pause" &&
          document.body.dataset.audible === "true"
      );
    await click(
      page,
      "[data-do=Composer]",
      '[data-cmd="page:Drums"]',
      '[data-cmd="page:Automation"]',
      "[data-do=drawer]",
      "[data-do=scratch]",
      "[data-do=scratch]",
      "[data-do=stop]"
    );
    await page.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem("voltaflora-scratch-1") || "{}").name === "Steps at dusk"
    );
    await page.reload();
    expect(await page.locator("#projectName").inputValue()).toBe("Steps at dusk");
  } catch (error) {
    console.error(
      await page.evaluate(() => ({ ...document.body.dataset })),
      await page.locator("#toast, #clock, [data-do=play]").allTextContents()
    );
    throw error;
  } finally {
    await page.close();
  }
});

test("insert a module, undo, switch to a drum pad, change tempo, and undo in one journey", async () => {
  const page = await openEditor();
  try {
    await page.waitForSelector("article[data-id]");
    const nodes = page.locator("article[data-id]");
    const before = await nodes.count();
    await click(page, '[data-do="add:main"]', '[data-do="new:osc"]');
    expect(await nodes.count()).toBe(before + 1);
    await click(page, "[data-do=undo]", "[data-do=kitRack]");
    expect(await page.locator("[data-do=kitRack]").getAttribute("aria-pressed")).toBe("true");
    await page.click("[data-do=mainRack]");
    expect(await nodes.count()).toBe(before);

    const bpm = page.locator("#bpm");
    const prior = await bpm.inputValue();
    await bpm.fill("153");
    await bpm.press("Tab");
    expect(await bpm.inputValue()).toBe("153");
    await page.click("[data-do=undo]");
    expect(await bpm.inputValue()).toBe(prior);
  } finally {
    await page.close();
  }
});

test("use the compact transport, swing settings and sequence at phone width", async () => {
  const page = await openEditor();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await click(page, "[data-do=transportMore]", ".swingBox summary", ".swingFeels button");
    expect(await page.locator(".swingBox summary output").textContent()).toBe("50%");
    await click(
      page,
      "[data-straight]",
      ".swingBox summary",
      "[data-do=transportMore]",
      "[data-do=Composer]"
    );
    expect(await page.locator('[data-cmd="page:Drums"]').isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});

async function dragGrip(page: Page, selector: string, dx: number, dy: number) {
  const box = (await page.locator(selector).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 3 });
  await page.mouse.up();
}

test("knob-like controls follow both drag axes and faders only the vertical one", async () => {
  const page = await openEditor();
  try {
    const read = async (selector: string) =>
      Number(await page.locator(selector).first().getAttribute("aria-valuenow"));
    await page.click("[data-do=Rack]");
    const knob = '[data-knob="vca.Level"]';
    await page.locator(knob + " svg").scrollIntoViewIfNeeded();
    const initial = await read(knob);
    await dragGrip(page, knob + " svg", 40, 0);
    const right = await read(knob);
    expect(right).toBeGreaterThan(initial);
    await dragGrip(page, knob + " svg", 0, 40);
    expect(await read(knob)).toBeCloseTo(initial, 3);
    await page.locator(knob).press("ArrowRight");
    expect(await read(knob)).toBeGreaterThan(initial);

    const arc = knob + " .depthArc";
    const depth = await read(arc);
    await dragGrip(page, arc + " .endHit", -40, 0);
    expect(await read(arc)).toBeLessThan(depth);

    const fader = '[data-knob="strips.MainVol"]';
    await page.locator(fader + " .cap").scrollIntoViewIfNeeded();
    const level = await read(fader);
    await dragGrip(page, fader + " .cap", 40, 0);
    expect(await read(fader)).toBeCloseTo(level, 2);
    await dragGrip(page, fader + " .cap", 0, 40);
    expect(await read(fader)).toBeLessThan(level);

    await page.click('[data-config="vca.Level"]');
    const base = page.locator("#baseline");
    const before = Number(await base.inputValue());
    await dragGrip(page, ".panelDial:has(#baseline) .dialFace", -30, 0);
    expect(Number(await base.inputValue())).toBeLessThan(before);
    await page.locator(".panelDial:has(#baseline) .dialFace").dblclick();
    expect(Number(await base.inputValue())).toBeCloseTo(
      Number(await base.getAttribute("data-default")),
      3
    );
    await dragGrip(page, ".panelDial:has([data-field=slew]) .dialFace", 30, 0);
    const slew = page.locator("[data-field=slew]");
    expect(Number(await slew.inputValue())).toBeGreaterThan(0);
    await page.locator(".panelDial:has([data-field=slew]) .dialFace").dblclick();
    expect(await slew.inputValue()).toBe("0");
    await page.keyboard.press("Escape");

    await page.click("[data-do=Composer]");
    await page.click('[data-cmd="page:Drums"]');
    await dragGrip(page, '[data-dsculpt="human"]', 58, 0);
    expect(await page.locator('[data-dsculpt="human"] b').textContent()).toBe("40%");

    await page.click('[data-cmd="page:Automation"]');
    await page.locator("[data-target]").first().click();
    await page
      .locator(".auPlot canvas[data-curve]")
      .first()
      .click({ position: { x: 200, y: 80 } });
    const point = page.locator("[data-edit=point]");
    const value = Number(await point.inputValue());
    await dragGrip(page, "[data-edit=point]", value > 0.5 ? -30 : 30, 0);
    expect(Math.abs(Number(await point.inputValue()) - value)).toBeCloseTo(30 / 145, 2);
    await page.locator(".auDial").dblclick();
    // The first target is Oscillator Wave, which defaults to 1 of 0-3.
    expect(Number(await point.inputValue())).toBeCloseTo(1 / 3, 2);
  } finally {
    await page.close();
  }
});

test("move and resize the floating Olos window, retain its position and fit a smaller screen", async () => {
  const page = await openEditor();
  try {
    await page.setViewportSize({ width: 720, height: 540 });
    await page.click("footer .openOlos");
    const panel = page.getByRole("dialog", { name: "Olos visualizer" });
    expect(await panel.evaluate((node) => node.matches(":modal"))).toBe(false);
    expect(await panel.locator("[data-do=play], [data-do=stop]").count()).toBe(0);
    await page.click("[data-do=Composer]");
    await page.click('[data-cmd="page:Drums"]');
    await page.click("[data-do=Rack]");
    await page.click("[data-do=files]");
    await page.locator(".mkStudioPanel").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".mkOverlay-drawer").waitFor({ state: "detached" });
    const before = (await panel.boundingBox())!;
    await dragGrip(page, ".olosMove", -44, -35);
    await dragGrip(page, ".olosResize", -75, -48);
    const after = (await panel.boundingBox())!;
    expect(after.x).toBeCloseTo(before.x - 44, 0);
    expect(after.y).toBeCloseTo(before.y - 35, 0);
    expect(after.width).toBeCloseTo(before.width - 75, 0);
    expect(after.height).toBeCloseTo(before.height - 48, 0);
    await page.locator(".olosMove").press("Escape");
    await panel.waitFor({ state: "detached" });
    await page.click("footer .openOlos");
    expect(await panel.boundingBox()).toEqual(after);
    await page.locator(".olosResize").press("ArrowRight");
    expect((await panel.boundingBox())!.width).toBeCloseTo(after.width + 10, 0);
    await page.setViewportSize({ width: 320, height: 360 });
    await page.waitForFunction(() => {
      const windowBox = document.querySelector(".olosWindow")!.getBoundingClientRect();
      const footer = document.querySelector("footer")!.getBoundingClientRect();
      return windowBox.right <= 320 && windowBox.bottom <= footer.top;
    });
    await panel.getByRole("button", { name: "Close visualizer" }).click();
    await panel.waitFor({ state: "detached" });
    await page.click("[data-do=files]");
    await page.locator(".mkStudioPanel").waitFor();
    expect(await page.locator(".mkStudioPanel").isVisible()).toBe(true);
  } finally {
    await page.close();
  }
});

test.runIf(engine === "chromium")(
  "Olos reads the live synth, follows transport, and reopens without duplicating analysis",
  async () => {
    const page = await openEditor();
    try {
      await page.setViewportSize({ width: 440, height: 460 });
      await page.click("#transport [data-do=play]");
      await page.waitForFunction(() => document.body.dataset.audible);
      expect(await page.getAttribute("body", "data-analysers")).toBeNull();
      await page.click("footer .openOlos");
      const panel = page.getByRole("dialog");
      const active = () =>
        page.waitForFunction(() => {
          const screen = document.querySelector("dialog[open] canvas[data-analysis=worklet]");
          return (
            screen &&
            !document.querySelector(".olosMessage") &&
            Number(getComputedStyle(screen).getPropertyValue("--level")) > 0
          );
        });
      await active();
      await panel.getByRole("button", { name: "Next scene" }).click();
      const tempo = page.locator("#bpm");
      await tempo.fill("153");
      await tempo.press("Tab");
      expect(await tempo.inputValue()).toBe("153");
      await active();
      await page.click("#transport [data-do=play]");
      await panel.getByText(/Press Play/).waitFor();
      await page.keyboard.press("Space");
      await active();
      await page.click("footer .openOlos");
      await page.locator(".olosWindow").waitFor({ state: "detached" });
      await page.evaluate(() => {
        delete document.body.dataset.audible;
      });
      await page.waitForFunction(() => document.body.dataset.audible);
      await page.click("footer .openOlos");
      await active();
      expect(await page.getAttribute("body", "data-analysers")).toBe("1");
      await page.click("#transport [data-do=stop]");
      await panel.getByText(/Press Play/).waitFor();
    } finally {
      await page.close();
    }
  }
);

test("fold piano roll without misaligned keys or drag jumps and author microtonal Hijaz notes", async () => {
  const page = await openEditor();
  try {
    await click(page, "[data-do=Composer]", "[data-pr=Fold]");
    await page.selectOption("[data-prfield=Root]", "B");
    await page.selectOption("[data-prfield=Scale]", "Major");
    const layout = await page.evaluate(() => {
      const keysBox = document.querySelector(".prKeys")!.getBoundingClientRect();
      const widths = [...document.querySelectorAll(".prKeys button")].map(
        (b) => b.getBoundingClientRect().width
      );
      return {
        scaleMode: document.querySelector(".piano")!.classList.contains("scaleMode"),
        fullWidth: widths.every((w) => Math.abs(w - keysBox.width) <= 3),
        octaves: document.querySelectorAll(".prRows .octave").length,
        outKey: document.querySelectorAll(".prKeys button.outKey").length,
      };
    });
    expect(layout.scaleMode).toBe(true);
    expect(layout.fullWidth).toBe(true);
    expect(layout.octaves).toBeGreaterThan(8);
    expect(layout.outKey).toBeGreaterThan(0);

    const c4 = page.locator('.prNote[aria-label^="C4 "]');
    const box = (await c4.boundingBox())!;
    const rowH = (await page.locator(".prRows > div").first().boundingBox())!.height;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - rowH, { steps: 3 });
    const duringY = (await page.locator(".prNote.picked").boundingBox())!.y;
    await page.mouse.up();
    const afterY = (await page.locator(".prNote.picked").boundingBox())!.y;
    expect(Math.abs(afterY - duringY)).toBeLessThanOrEqual(1);

    await page.click("[data-seq=clear]");
    await page.selectOption("[data-prfield=Root]", "D");
    await page.selectOption("[data-prfield=Scale]", "Hijaz");
    const sheetBox = (await page.locator(".prSheet").boundingBox())!;
    const microRow = (await page.locator('.prRows [data-row="63.25"]').boundingBox())!;
    await page.mouse.click(sheetBox.x + 60, microRow.y + microRow.height / 2);
    expect(await page.locator('.prNote[aria-label^="D♯4+25¢"]').count()).toBe(1);
    await page.keyboard.press("Shift+ArrowUp");
    expect(await page.locator('.prNote[aria-label^="D♯5+25¢"]').count()).toBe(1);
  } finally {
    await page.close();
  }
});
