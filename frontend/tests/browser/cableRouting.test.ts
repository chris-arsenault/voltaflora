import { afterAll, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser } from "playwright";
import { createServer, preview, type PreviewServer, type ViteDevServer } from "vite";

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

test("cables between a send's terminals and its effect stay beside the cards", async () => {
  // A wide rack leaves a long empty run between the last card and the right edge.
  const page = await browser.newPage({ viewport: { width: 2560, height: 1200 } });
  try {
    page.setDefaultTimeout(20000);
    await page.addInitScript(() => localStorage.setItem("voltaflora-orientation-1", "done"));
    await page.goto(url);
    await page.locator('[data-zone="A"] .terminal.out').scrollIntoViewIfNeeded();
    const measure = () =>
      page.evaluate(() => {
        const zone = document.querySelector('[data-zone="A"]')!;
        const cards = [...zone.querySelectorAll(".signalPath > article")].map((el) =>
          el.getBoundingClientRect()
        );
        const right = Math.max(...cards.map((r) => r.right));
        const bottom = Math.max(...cards.map((r) => r.bottom));
        const mono = zone.querySelector('[data-port$=".Mono"] i')!.getBoundingClientRect();
        const ids = [...zone.querySelectorAll<HTMLElement>("article")].map((el) => el.dataset.id);
        const cables = [
          ...document.querySelectorAll<SVGGeometryElement>("#wires .wire .cord"),
        ].flatMap((path) => {
          const matrix = path.getScreenCTM()!;
          const length = path.getTotalLength();
          const points = Array.from({ length: 101 }, (_, i) =>
            path.getPointAtLength((length * i) / 100).matrixTransform(matrix)
          );
          const inside = (p: DOMPoint) =>
            document
              .elementsFromPoint(p.x, p.y)
              .some((el) => ids.includes(el.closest<HTMLElement>("article")?.dataset.id));
          if (!inside(points[0]) || !inside(points[100])) return [];
          return [
            {
              right: Math.max(...points.map((p) => p.x)) - right,
              below: Math.max(...points.map((p) => p.y)) - bottom,
              overMono: points.some(
                (p) => p.x > mono.left && p.x < mono.right && p.y > mono.top && p.y < mono.bottom
              ),
            },
          ];
        });
        return cables;
      });
    await expect.poll(async () => (await measure()).length).toBeGreaterThanOrEqual(2);
    for (const cable of await measure()) {
      expect(cable.right).toBeLessThanOrEqual(0);
      expect(cable.below).toBeLessThan(40);
      expect(cable.overMono).toBe(false);
    }
    if (process.env.VF_SHOT) await page.screenshot({ path: process.env.VF_SHOT });
  } finally {
    await page.close();
  }
});
