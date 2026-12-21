import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
} from "playwright";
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

const tourPopup = (page: Page) => page.locator(".driver-popover.voltaflora-tour");
const nextFocused = (page: Page) =>
  page.evaluate(() => document.activeElement?.classList.contains("driver-popover-next-btn"));

async function openContextPage(
  width: number,
  height: number,
  hasTouch = false
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(url);
  return { context, page };
}

async function walkTour(page: Page, width: number, height: number): Promise<string[]> {
  const titles: string[] = [];
  for (let step = 0; step < 30; step++) {
    const popup = tourPopup(page);
    await popup.waitFor();
    await expect.poll(() => nextFocused(page)).toBe(true);
    const title = (await popup.locator(".driver-popover-title").textContent()) ?? "";
    const box = (await popup.boundingBox())!;
    expect(box.x, title).toBeGreaterThanOrEqual(0);
    expect(box.y, title).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, title).toBeLessThanOrEqual(width + 1);
    expect(box.y + box.height, title).toBeLessThanOrEqual(height + 1);
    titles.push(title);

    const doneBtn = popup.getByRole("button", { name: "Done", exact: true });
    if (await doneBtn.count()) {
      await doneBtn.click();
      break;
    }
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => popup.locator(".driver-popover-title").textContent()).not.toBe(title);
  }
  await expect.poll(() => tourPopup(page).count()).toBe(0);
  return titles;
}

/** Strip lazy selection IDs assigned when the piano roll first mounts. */
function withoutLazyNoteIds(rawJson: string | null): unknown {
  const parsed = JSON.parse(rawJson || "{}");
  const stripNotes = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const entry of list) {
      if (Array.isArray(entry) && entry[4] && typeof entry[4] === "object") {
        const rest = { ...(entry[4] as Record<string, unknown>) };
        delete rest.id;
        if (Object.keys(rest).length === 0) entry.length = 4;
        else entry[4] = rest;
      }
    }
  };
  stripNotes(parsed?.sketch?.notes?.notes);
  if (Array.isArray(parsed?.instruments)) {
    for (const inst of parsed.instruments) stripNotes(inst?.notes?.notes);
  }
  return parsed;
}

test("offers the tour once, walks every workspace area without mutating the project, and restores UI state", async () => {
  const { context, page } = await openContextPage(1440, 960);
  try {
    await page.locator("#projectName").fill("Existing Session");
    await page.locator("#projectName").press("Tab");
    await page.locator("#bpm").fill("132");
    await page.locator("#bpm").press("Tab");
    await page.click('[data-do="fold:sends"]');
    expect(
      await page.locator('[data-zone="sends"]').evaluate((el) => el.classList.contains("shut"))
    ).toBe(true);
    await page.waitForFunction(() => {
      const saved = JSON.parse(localStorage.getItem("voltaflora-scratch-1") || "{}");
      return saved.name === "Existing Session" && saved.sketch?.bpm === 132;
    });
    const beforeSaved = withoutLazyNoteIds(
      await page.evaluate(() => localStorage.getItem("voltaflora-scratch-1"))
    );

    const offer = page.getByRole("region", { name: "Tour offer" });
    await offer.getByRole("button", { name: "Take the tour", exact: true }).click();
    const popup = tourPopup(page);
    await popup.waitFor();
    expect(await popup.getAttribute("role")).toBe("dialog");
    expect(await popup.getAttribute("aria-modal")).toBe("false");

    const titles = await walkTour(page, 1440, 960);
    for (const expected of [
      "Welcome to Voltaflora",
      "Transport and timing",
      "Project, undo and master volume",
      "Rack and Sequence",
      "Note input",
      "Instruments and voice controls",
      "Modules, cables and modulation",
      "A/B variations",
      "Drum kit and pads",
      "Effect sends",
      "Compositional mixer",
      "Piano roll",
      "Pattern strip",
      "Drum step editor",
      "Parameter automation",
      "Scratchpad audition loop",
      "Visualizer and audio load",
      "Share, Files and agent text",
      "Help and shortcuts",
    ]) {
      expect(titles).toContain(expected);
    }

    // Session data and transient panels/folds return to their exact pre-tour state.
    expect(await page.locator("#projectName").inputValue()).toBe("Existing Session");
    expect(await page.locator("#bpm").inputValue()).toBe("132");
    const afterSaved = withoutLazyNoteIds(
      await page.evaluate(() => localStorage.getItem("voltaflora-scratch-1"))
    );
    expect(afterSaved).toEqual(beforeSaved);
    expect(
      await page.locator("[data-do=Rack]").evaluate((el) => el.classList.contains("here"))
    ).toBe(true);
    expect(await page.locator('[data-do="mainRack"]').getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator("#tracks.revealed").count()).toBe(0);
    expect(await page.locator("#scratch").count()).toBe(0);
    expect(
      await page.locator('[data-zone="sends"]').evaluate((el) => el.classList.contains("shut"))
    ).toBe(true);
    expect(await offer.count()).toBe(0);

    await page.reload();
    await page.locator("#projectName").waitFor();
    expect(await page.getByRole("region", { name: "Tour offer" }).count()).toBe(0);
  } finally {
    await context.close();
  }
});

test("opens Help with ?, searches guides and shortcuts, and allows live cable inspection during try-it steps", async () => {
  const { context, page } = await openContextPage(1440, 960);
  try {
    await page
      .getByRole("region", { name: "Tour offer" })
      .getByRole("button", { name: "Not now", exact: true })
      .click();
    expect(await page.getByRole("region", { name: "Tour offer" }).count()).toBe(0);

    await page.keyboard.press("Shift+?");
    const help = page.locator("dialog.helpDialog[open]");
    await help.waitFor();
    await help.getByRole("button", { name: "Shortcuts and gestures", exact: true }).click();
    expect(await help.locator(".helpShortcuts kbd").first().isVisible()).toBe(true);

    const search = help.getByRole("searchbox", { name: "Search help" });
    await search.fill("microtonal");
    await help.getByRole("list", { name: "Search results" }).waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => search.inputValue()).toBe("");
    expect(await help.isVisible()).toBe(true);

    await help.getByRole("button", { name: "Take the tour", exact: true }).click();
    await expect.poll(() => help.count()).toBe(0);
    await tourPopup(page).waitFor();

    const title = tourPopup(page).locator(".driver-popover-title");
    while ((await title.textContent()) !== "Modules, cables and modulation") {
      await expect.poll(() => nextFocused(page)).toBe(true);
      const prev = await title.textContent();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => title.textContent()).not.toBe(prev);
    }
    await expect.poll(() => nextFocused(page)).toBe(true);

    // Hovering and clicking a cable during the interactive patching stop opens live signal inspection.
    const cableMidpoint = await page.evaluate(() => {
      const chosen =
        document.querySelector<SVGGeometryElement>('#wires .cableHit[data-edge="2"]') ??
        document.querySelector<SVGGeometryElement>("#wires .cableHit")!;
      const pt = chosen.getPointAtLength(chosen.getTotalLength() * 0.5);
      const svgRect = chosen.ownerSVGElement!.getBoundingClientRect();
      return { x: svgRect.left + pt.x, y: svgRect.top + pt.y };
    });
    await page.mouse.move(cableMidpoint.x - 4, cableMidpoint.y - 4);
    await page.mouse.move(cableMidpoint.x, cableMidpoint.y);
    await expect.poll(() => page.locator("#controlHint:popover-open").count()).toBe(1);
    await page.mouse.click(cableMidpoint.x, cableMidpoint.y);
    await expect.poll(() => page.locator("#cableMenu:popover-open").count()).toBe(1);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator("#cableMenu:popover-open").count()).toBe(0);
    expect(await title.textContent()).toBe("Modules, cables and modulation");

    await page.keyboard.press("Escape");
    await expect.poll(() => tourPopup(page).count()).toBe(0);
  } finally {
    await context.close();
  }
});

test("fits every tour step inside a phone viewport and restores compact transport", async () => {
  const { context, page } = await openContextPage(390, 844, true);
  try {
    await page
      .getByRole("region", { name: "Tour offer" })
      .getByRole("button", { name: "Take the tour", exact: true })
      .click();
    const titles = await walkTour(page, 390, 844);
    expect(titles).toContain("Drum kit and pads");
    expect(titles).toContain("Piano roll");
    expect(titles).toContain("Parameter automation");
    expect(
      await page.locator("#transport").evaluate((el) => el.classList.contains("expanded"))
    ).toBe(false);
  } finally {
    await context.close();
  }
});
