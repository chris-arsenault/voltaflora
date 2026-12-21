import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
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

async function openPage(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("voltaflora-orientation-1", "done");
  });
  await page.goto(url);
  return page;
}

async function checkMobileSequenceTabs(page: Page) {
  for (const width of [320, 375, 390, 430, 540, 740]) {
    await page.setViewportSize({ width, height: 844 });
    for (const tab of ["Drums", "Automation"]) {
      await page.click(`[data-cmd="page:${tab}"]`);
      await page.click('[data-cmd="page:Roll"]');
      await page.getByRole("combobox", { name: "Polyphony" }).waitFor();
    }
    expect(await page.locator(".prNav").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true
    );
  }
}

test("add, duplicate, rename, mute, sequence, and remove 1-4 instruments without clobbering compositional sends", async () => {
  const page = await openPage();
  try {
    // Initially 1 instrument + "+" + "Drums", and compositional Send A exists
    expect(await page.locator('[data-do="mainRack"]').getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator('[data-do="mainRack"]').textContent()).toBe("Starter");
    expect(await page.locator('[data-channel="Main"] strong').textContent()).toBe("Starter");
    expect(await page.locator('[data-zone="A"]').count()).toBe(1);

    // Add Instrument 2 ("+") and rename it inline
    await page.click('[data-do="addInst"]');
    expect(await page.locator('[data-do="instRack:1"]').getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator('#rack article[data-id="instout"]').count()).toBe(1);
    expect(await page.locator('[data-zone="A"]').count()).toBe(1);

    await page.locator("#instTitle").fill("Bass Synth");
    await page.locator("#instTitle").press("Enter");
    expect(await page.locator('[data-do="instRack:1"]').textContent()).toBe("Bass Synth*");
    expect(await page.locator('[data-channel="Inst2"] strong').textContent()).toBe("Bass Synth*");
    expect(await page.locator('[data-channel="Inst2"] .feedLink').getAttribute("title")).toBe(
      "Show Bass Synth output"
    );

    // Duplicate Instrument 2 -> creates Instrument 3 ("Bass Synth copy")
    await page.click('[data-do="dupInst"]');
    expect(await page.locator('[data-do="instRack:2"]').getAttribute("aria-pressed")).toBe("true");
    expect(await page.locator('[data-channel="Inst3"]').count()).toBe(1);
    expect(await page.locator('[data-do="instRack:2"]').textContent()).toBe("Bass Synth copy");

    // Toggle Mute on Instrument 2 strip in the Mixer
    await page.click('[data-channel="Inst2"] [data-do="muteInst:1"]');
    expect(
      await page.locator('[data-channel="Inst2"] [data-do="muteInst:1"]').getAttribute("class")
    ).toContain("active");

    // Switch to Sequence: verify 3 instrument rows + 1 Drums row = 4 pattern rows
    await page.click('[data-do="Composer"]');
    expect(await page.locator(".prPatterns .patternCells").count()).toBe(4);
    expect(
      await page.locator('.seqLabel [data-do="muteInst:1"]').getAttribute("aria-pressed")
    ).toBe("true");

    expect(await page.locator('.seqRowHead [data-seq="notes"]').allTextContents()).toEqual([
      "Starter",
      "Bass Synth",
      "Bass Synth copy",
    ]);
    expect(
      await page.locator('.patternCell[data-inst="1"]').first().getAttribute("aria-label")
    ).toContain("Bass Synth");

    // Select Instrument 2 row in pattern strip and create a pattern in Bar 1
    await page.click('.seqLabel [data-seq="notes"][data-inst="1"]');
    await page.click('[data-seq="unique"]');
    expect(await page.locator('.patternCells [data-bar="0"][data-inst="1"] b').textContent()).toBe(
      "1"
    );

    // Switch back to Rack, select Instrument 1, and delete Instrument 1 (slot 0)!
    // Former Instrument 2 ("Bass Synth") promotes to slot 0 while Send A remains intact.
    await page.click('[data-do="Rack"]');
    await page.click('[data-do="mainRack"]');
    await page.click('[data-do="rmInst"]');
    expect(await page.locator("#instTitle").inputValue()).toBe("Bass Synth");
    expect(await page.locator('[data-do="mainRack"]').textContent()).toBe("Bass Synth*");
    expect(await page.locator('[data-channel="Main"] strong').textContent()).toBe("Bass Synth*");
    expect(await page.locator('[data-channel="Inst2"] strong').textContent()).toBe(
      "Bass Synth copy"
    );
    expect(await page.locator('[data-zone="A"]').count()).toBe(1);
    expect(await page.locator('[data-channel="Inst3"]').count()).toBe(0);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator("#instTitle").fill('A very long patch name with "quotes" & <strings>');
    await page.locator("#instTitle").press("Enter");
    const mark = page.locator('[data-do="mainRack"] [data-patch-mark]');
    expect(await mark.isVisible()).toBe(true);
    expect(await page.locator('[data-do="mainRack"]').textContent()).toBe(
      'A very long patch name with "quotes" & <strings>*'
    );
    await page.click('[data-do="Composer"]');
    expect(await page.locator('.seqRowHead [data-seq="notes"]').first().textContent()).toBe(
      'A very long patch name with "quotes" & <strings>'
    );
    await checkMobileSequenceTabs(page);
  } finally {
    await page.close();
  }
});
