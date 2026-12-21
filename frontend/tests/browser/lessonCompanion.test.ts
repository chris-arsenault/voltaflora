import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser, type FrameLocator, type Page } from "playwright";
import { createServer, preview, type PreviewServer, type ViteDevServer } from "vite";

let server: ViteDevServer | PreviewServer;
let pathielStub: http.Server;
let browser: Browser;
let studioUrl: string;
let pathielOrigin: string;
const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";
const errors: string[] = [];

const STUB_IFRAME_HTML = `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Stub Pathiel Embed</title></head>
  <body style="background:#15191b;color:#e3eae8;font-family:sans-serif;padding:12px">
    <h1 id="title">Start your song</h1>
    <button id="cue-roll" type="button">Show Piano Roll</button>
    <button id="cue-save" type="button">Show Saved menu</button>
    <button id="cue-pin" type="button">Pin Version</button>
    <button id="cue-load-patch" type="button">Load patch</button>
    <button id="cue-add-module" type="button">+ Module</button>
    <button id="cue-add-inst" type="button">+ Instrument</button>
    <button id="cue-pad-load" type="button">Pad load patch</button>
    <button id="cue-ab-copy" type="button">A/B copy</button>
    <button id="cue-mixer-sends" type="button">Mixer sends</button>
    <button id="cue-voices" type="button">Voices</button>
    <button id="cue-mod-type" type="button">Filter by type</button>
    <button id="cue-knob-type" type="button">Cutoff by type</button>
    <button id="cue-missing-type" type="button">Missing module fallback</button>
    <button id="plain-studio-link" type="button">Continue song</button>
    <button id="next-lesson" type="button">Next lesson</button>
    <script>
      window.parent.postMessage({
        type: "pathiel:lesson-changed",
        id: "synth:mlu-start-your-song",
        title: "Start your song",
        topic: "synth:intro-first-sound",
        section: "route",
        path: "synth:intro-path"
      }, "*");
      const wire = (id, target, label) => {
        document.getElementById(id).addEventListener("click", () => {
          window.parent.postMessage({ type: "pathiel:vf-spotlight", target, label }, "*");
        });
      };
      wire("cue-roll", "roll", "Piano Roll cue");
      wire("cue-save", "save-menu", "Saved menu cue");
      wire("cue-pin", "pin-version", "Pin Version cue");
      wire("cue-load-patch", "load-patch", "Load patch cue");
      wire("cue-add-module", "add-module", "Add module cue");
      wire("cue-add-inst", "add-instrument", "Add instrument cue");
      wire("cue-pad-load", "pad-load-patch", "Pad load patch cue");
      wire("cue-ab-copy", "ab-copy", "A/B copy cue");
      wire("cue-mixer-sends", "mixer-sends", "Mixer sends cue");
      wire("cue-voices", "voices", "Voices cue");
      wire("cue-mod-type", "module-type:env", "Envelope type cue");
      wire("cue-knob-type", "knob-type:env.Release", "Release type cue");
      wire("cue-missing-type", "module-type:filter", "Missing filter fallback cue");
      document.getElementById("plain-studio-link").addEventListener("click", () => {
        window.parent.postMessage({ type: "pathiel:vf-workspace", workspace: "synth:intro-path" }, "*");
      });
      document.getElementById("next-lesson").addEventListener("click", () => {
        window.parent.postMessage({
          type: "pathiel:lesson-changed",
          id: "synth:mlu-next-step",
          title: "Sculpt the bassline",
          topic: "synth:intro-first-sound",
          section: "route",
          path: "synth:intro-path"
        }, "*");
      });
    </script>
  </body>
</html>`;

beforeAll(async () => {
  const options = { host: "127.0.0.1", port: 0, strictPort: false };
  server =
    process.env.VF_STAGE === "release"
      ? await preview({ preview: options })
      : await (await createServer({ server: { ...options, watch: null } })).listen();
  studioUrl = server.resolvedUrls!.local[0];

  pathielStub = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(STUB_IFRAME_HTML);
  });
  await new Promise<void>((resolve) => pathielStub.listen(0, "127.0.0.1", resolve));
  const addr = pathielStub.address() as AddressInfo;
  pathielOrigin = `http://127.0.0.1:${addr.port}`;

  browser = await engines[engine as keyof typeof engines].launch();
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
  await new Promise<void>((resolve) => pathielStub?.close(() => resolve()));
});

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

const STUDIO_TARGET_CHECKS: [string, string, string][] = [
  ["#cue-save", "Saved menu cue", ".projMenuBtn"],
  ["#cue-pin", "Pin Version cue", '[data-help-id="pin-version"]'],
  ["#cue-load-patch", "Load patch cue", '[data-do="loadMain"]'],
  ["#cue-add-module", "Add module cue", '[data-do="add:main"]'],
  ["#cue-add-inst", "Add instrument cue", '[data-do="addInst"]'],
  ["#cue-voices", "Voices cue", '[data-zone="main"] [data-do="voice"]'],
  ["#cue-ab-copy", "A/B copy cue", '[data-do="cloneBank"]'],
  ["#cue-mixer-sends", "Mixer sends cue", '[data-zone="mix"] .sendBank'],
  ["#cue-pad-load", "Pad load patch cue", ".padLine.current .padLoad"],
  ["#cue-mod-type", "Envelope type cue", '[data-zone="main"] article[data-type="env"]'],
  [
    "#cue-knob-type",
    "Release type cue",
    '[data-zone="main"] article[data-type="env"] [data-knob$=".Release"]',
  ],
  ["#cue-missing-type", "Missing filter fallback cue", '[data-do="add:main"]'],
];

async function assertStudioTargets(page: Page, frame: FrameLocator): Promise<void> {
  const spotlight = page.locator(".driver-popover.voltaflora-spotlight");
  for (const [btnSel, expectedTitle, expectedTarget] of STUDIO_TARGET_CHECKS) {
    await frame.locator(btnSel).click();
    await spotlight.waitFor();
    await expect
      .poll(() => spotlight.locator(".driver-popover-title").textContent())
      .toBe(expectedTitle);
    await expect
      .poll(() =>
        page.evaluate((sel) => {
          const el = document.querySelector(sel);
          return Boolean(el?.classList.contains("driver-active-element"));
        }, expectedTarget)
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => spotlight.count()).toBe(0);
  }
}

async function assertTutorialLinkControls(page: Page, frame: FrameLocator): Promise<void> {
  await frame.locator("#plain-studio-link").click();
  await page.locator(".projMenuBtn").click();
  await page.locator('[data-help-id="pin-version"]').click();
  const retainCheckbox = page.getByLabel(/Retain as Pathiel tutorial target/i);
  await retainCheckbox.waitFor();
  await expect.poll(() => retainCheckbox.isChecked()).toBe(true);
  await page.getByRole("button", { name: "Cancel" }).click();
}

test("docks Pathiel lesson companion without reparenting main and drives on-demand spotlights", async () => {
  const context = await browser.newContext({ viewport: { width: 1360, height: 840 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (err) => errors.push(err.message));

  const query = new URLSearchParams({
    lesson: "synth:mlu-start-your-song",
    topic: "synth:intro-first-sound",
    section: "route",
    path: "synth:intro-path",
    pathielOrigin,
  });
  await page.goto(`${studioUrl}?${query.toString()}`);

  const drawer = page.locator(".lessonDrawer");
  await drawer.waitFor();

  // Verify layout: studio shrinks beside the drawer, and <main> identity stays intact.
  await expect
    .poll(() => page.evaluate(() => document.body.classList.contains("has-lesson-drawer")))
    .toBe(true);
  await page.evaluate(() => {
    (window as unknown as { __mainRef?: Element | null }).__mainRef =
      document.querySelector("main");
  });

  // Iframe posts lesson-changed on load, updating the drawer header title.
  await expect.poll(() => page.locator(".lessonDrawerTitle").textContent()).toBe("Start your song");

  // Clicking a vf:roll cue inside the iframe switches to Sequence Roll and shows the spotlight.
  const frame = page.frameLocator(".lessonDrawerFrame");
  await frame.locator("#cue-roll").click();
  const spotlight = page.locator(".driver-popover.voltaflora-spotlight");
  await spotlight.waitFor();
  await expect
    .poll(() => spotlight.locator(".driver-popover-title").textContent())
    .toBe("Piano Roll cue");
  await expect.poll(() => page.locator(".piano").isVisible()).toBe(true);

  // Pressing Escape dismisses the spotlight while leaving the learner on the Piano Roll.
  await page.keyboard.press("Escape");
  await expect.poll(() => spotlight.count()).toBe(0);
  await expect.poll(() => page.locator(".piano").isVisible()).toBe(true);

  await assertStudioTargets(page, frame);
  await assertTutorialLinkControls(page, frame);

  // Navigating to the next lesson inside the iframe syncs title and ?lesson= query param.
  await frame.locator("#next-lesson").click();
  await expect
    .poll(() => page.locator(".lessonDrawerTitle").textContent())
    .toBe("Sculpt the bassline");
  await expect
    .poll(() => new URL(page.url()).searchParams.get("lesson"))
    .toBe("synth:mlu-next-step");

  // Collapsing and expanding preserves the exact <main> DOM element.
  await page.getByRole("button", { name: "Collapse lesson drawer" }).click();
  await expect.poll(() => page.locator(".lessonDrawerPill").isVisible()).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector("main") ===
          (window as unknown as { __mainRef?: Element | null }).__mainRef
      )
    )
    .toBe(true);

  await page.locator(".lessonDrawerExpand").click();
  await drawer.waitFor();
  await page.getByRole("button", { name: "Close lesson companion" }).click();
  await expect.poll(() => drawer.count()).toBe(0);
  await expect.poll(() => new URL(page.url()).searchParams.has("lesson")).toBe(false);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.querySelector("main") ===
          (window as unknown as { __mainRef?: Element | null }).__mainRef
      )
    )
    .toBe(true);

  await context.close();
});
