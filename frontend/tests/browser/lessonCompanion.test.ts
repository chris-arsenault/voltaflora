import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser } from "playwright";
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
      document.getElementById("cue-roll").addEventListener("click", () => {
        window.parent.postMessage({
          type: "pathiel:vf-spotlight",
          target: "roll",
          label: "Piano Roll cue"
        }, "*");
      });
      document.getElementById("cue-save").addEventListener("click", () => {
        window.parent.postMessage({
          type: "pathiel:vf-spotlight",
          target: "save-menu",
          label: "Pin Version menu"
        }, "*");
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

  // Clicking vf:save-menu spotlights the Saved button in the transport bar.
  await frame.locator("#cue-save").click();
  await spotlight.waitFor();
  await expect
    .poll(() => spotlight.locator(".driver-popover-title").textContent())
    .toBe("Pin Version menu");
  await page.keyboard.press("Escape");
  await expect.poll(() => spotlight.count()).toBe(0);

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
