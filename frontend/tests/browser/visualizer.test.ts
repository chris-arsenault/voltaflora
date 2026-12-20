import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser } from "playwright";
import { documentOf } from "../../src/documents/documents";
import { starterSession } from "../../src/editor/starter";
import { make } from "../../src/modules/modules";
import { createServer, preview, type PreviewServer, type ViteDevServer } from "vite";

let server: ViteDevServer | PreviewServer;
let browser: Browser;
let url: string;
const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";
const errors: string[] = [];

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

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

test("centers the Visualizer button in the footer and pulses its border to BPM during play", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("voltaflora-orientation-1", "done"));
  try {
    await page.goto(url);
    const button = page.locator("footer .openOlos");
    await button.waitFor();

    for (const width of [1280, 720, 390]) {
      await page.setViewportSize({ width, height: 800 });
      const info = await button.evaluate((el) => {
        const foot = document.querySelector("footer")!.getBoundingClientRect();
        const box = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {
          offset: Math.abs(box.left + box.width / 2 - (foot.left + foot.width / 2)),
          ghost: el.classList.contains("ghost"),
          playing: el.classList.contains("playing"),
          borderWidth: style.borderTopWidth,
          borderColor: style.borderTopColor,
          backgroundImage: style.backgroundImage,
        };
      });
      expect(info.offset).toBeLessThan(1.5);
      expect(info.ghost).toBe(false);
      expect(info.playing).toBe(false);
      expect(info.borderWidth).toBe("1px");
      expect(info.borderColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(info.backgroundImage).toContain("linear-gradient");
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click("#transport [data-do=play]");
    await page.locator("footer .openOlos.playing").waitFor();

    const pulseAtDefaultBpm = await button.evaluate((el) => ({
      beat: (el as HTMLElement).style.getPropertyValue("--beat"),
      animationName: getComputedStyle(el).animationName,
    }));
    expect(pulseAtDefaultBpm.animationName).toBe("olosBeatPulse");
    expect(pulseAtDefaultBpm.beat).toBe("0.5769s");

    await page.locator("#bpm").fill("150");
    await page.locator("#bpm").press("Tab");
    await expect
      .poll(() => button.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--beat")))
      .toBe("0.4000s");

    await page.click("#transport [data-do=stop]");
    await expect.poll(() => page.locator("footer .openOlos.playing").count()).toBe(0);
  } finally {
    await page.close();
  }
});

test("upgrades unversioned OG-shell favicon links to ?v=2 and records cache eviction", async () => {
  const context = await browser.newContext({ viewport: { width: 1024, height: 720 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("voltaflora-orientation-1", "done"));
  try {
    await page.route(
      (target) => target.pathname === "/",
      async (route) => {
        const resp = await route.fetch();
        const html = (await resp.text()).replaceAll("?v=2", "");
        await route.fulfill({ response: resp, body: html });
      }
    );
    await page.goto(url);
    await page.locator("footer .openOlos").waitFor();

    const hrefs = await page.evaluate(() =>
      [
        ...document.head.querySelectorAll<HTMLLinkElement>(
          'link[rel="icon"], link[rel="apple-touch-icon"]'
        ),
      ].map((link) => link.getAttribute("href"))
    );
    expect(hrefs).toEqual([
      "/favicon.svg?v=2",
      "/favicon-32x32.png?v=2",
      "/favicon-16x16.png?v=2",
      "/favicon.ico?v=2",
      "/apple-touch-icon.png?v=2",
    ]);
    await expect
      .poll(() => page.evaluate(() => localStorage.getItem("voltaflora-favicon-rev")), {
        timeout: 5000,
      })
      .toBe("2");
  } finally {
    await context.close();
  }
});

test("starts the displays when a saved Duplex is drawn before the audio kernel loads", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  const saved = starterSession();
  saved.nodes.push(make("complex"));
  await page.addInitScript(
    (doc) => {
      localStorage.setItem("voltaflora-orientation-1", "done");
      localStorage.setItem("voltaflora-scratch-1", doc);
    },
    JSON.stringify(documentOf(saved, "project"))
  );
  let releaseKernel = () => {};
  const kernelHeld = new Promise<void>((release) => (releaseKernel = release));
  await page.route(/dsp_kernel.*\.wasm/, async (route) => {
    if (route.request().resourceType() === "fetch") await kernelHeld;
    await route.continue();
  });
  try {
    await page.goto(url);
    const duplex = page.locator('[data-display="complex"]');
    await duplex.waitFor();
    // The clock is written by the same animation loop that feeds every display.
    await page.locator("#clock", { hasText: "01.01.01" }).waitFor();
    const image = () => duplex.evaluate((el) => (el as HTMLCanvasElement).toDataURL());
    const beforeKernel = await image();
    releaseKernel();
    await expect.poll(image).not.toBe(beforeKernel);
    await page.evaluate(() => (document.querySelector("#clock")!.textContent = "waiting"));
    await expect.poll(() => page.locator("#clock").textContent()).toBe("01.01.01");
  } finally {
    releaseKernel();
    await page.close();
  }
});
