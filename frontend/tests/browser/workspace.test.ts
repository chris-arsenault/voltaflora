import { readFile } from "node:fs/promises";
import { bloom } from "../../src/library/sketch";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
import { createServer, preview, type ViteDevServer, type PreviewServer } from "vite";

let server: ViteDevServer | PreviewServer;
let browser: Browser;
let url: string;
const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";

beforeAll(async () => {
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
  await page.addInitScript(() => {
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
        this.port.addEventListener("message", (event) => {
          if (event.data?.[13]?.peak > 0) document.body.dataset.audible = "true";
        });
        this.port.start();
      }
    };
  });
  await page.goto(url);
  return page;
}

async function click(page: Page, ...selectors: string[]) {
  for (const selector of selectors) await page.click(selector);
}
test("review a song, play through the worklet, edit sequence views and recover after reload", async () => {
  const page = await openEditor();
  try {
    await click(
      page,
      "[data-do=files]",
      "[data-f=text]",
      "[data-f=song]",
      "[data-f=review]",
      "[data-apply]",
      "[data-do=play]"
    );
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

test("export all saves and merge on a new origin only after approval", async () => {
  const source = await openEditor();
  const target = await openEditor();
  try {
    await source.evaluate(() => localStorage.setItem("voltaflora-stars-1", '["test favorite"]'));
    await click(source, "[data-do=files]", "[data-f=save]");
    const download = source.waitForEvent("download");
    await source.click("[data-f=backup]");
    const buffer = await readFile(await (await download).path());
    await target.click("[data-do=files]");
    await target.setInputFiles("#vfImport", {
      name: "library.json",
      mimeType: "application/json",
      buffer,
    });
    await target.waitForSelector("[data-apply]");
    expect(await target.evaluate(() => localStorage.getItem("voltaflora-library-1"))).toBeNull();
    await target.click("[data-apply]");
    expect(await target.evaluate(() => localStorage.getItem("voltaflora-stars-1"))).toBe(
      '["test favorite"]'
    );
    expect(
      await target.evaluate(() => JSON.parse(localStorage.getItem("voltaflora-library-1")!)[0].kind)
    ).toBe("project");
  } finally {
    await source.close();
    await target.close();
  }
});
test("decode a shipped piano recording and download stereo audio", async () => {
  const page = await openEditor();
  try {
    expect(
      await page.evaluate(async () => {
        const audio = new OfflineAudioContext(2, 128, 44100);
        const response = await fetch("/audio/grand-1.mp3");
        const decoded = await audio.decodeAudioData(await response.arrayBuffer());
        return decoded.duration;
      })
    ).toBeGreaterThan(1);
    await click(page, "[data-do=files]", "[data-f=save]");
    const download = page.waitForEvent("download");
    await page.click("[data-f=wav]");
    const buffer = await readFile(await (await download).path());
    expect(buffer.toString("ascii", 0, 4)).toBe("RIFF");
    expect(buffer.readUInt16LE(22)).toBe(2);
    expect(buffer.readUInt32LE(24)).toBe(44100);
    expect(buffer.subarray(44).some((byte) => byte !== 0)).toBe(true);
  } finally {
    await page.close();
  }
});

test("search, favorite, cancel a patch load, change tempo and undo", async () => {
  const page = await openEditor();
  try {
    await page.click("[data-do=files]");
    const search = page.getByRole("searchbox");
    await search.fill("Acid Bloom");
    await page.getByRole("button", { name: "Favorite Acid Bloom", exact: true }).click();
    await page.getByRole("button", { name: /Favorites/ }).click();
    await search.press("Enter");
    await page.click("[data-cancel]");
    expect(await search.inputValue()).toBe("Acid Bloom");
    await page.click("[data-do=close]");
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

test("insert a module, undo, switch to a drum pad and return to Main", async () => {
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
