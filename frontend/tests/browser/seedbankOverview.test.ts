import { expect, test } from "vitest";
import type { Page } from "playwright";
import { createConfiguredContext, marketUrl } from "./seedbankApp";

async function checkCredits(page: Page) {
  const credits = page.locator("footer .siteCredits:visible");
  await expect.poll(() => credits.count()).toBe(1);
  expect(await credits.locator("span").allTextContents()).toEqual([
    "Maintained by Ahara",
    "© 2026 Chris Arsenault",
  ]);
  expect(await credits.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

test("Seedbank opens by type and keeps results behind a choice or search", async () => {
  const { context, page } = await createConfiguredContext({ width: 1440, height: 900 });
  try {
    await page.goto(marketUrl);
    const types = page.getByRole("navigation", { name: "Browse by type" });
    await types.locator("small:not(:empty)").first().waitFor();
    expect(await page.locator(".mkSplash").innerText()).toContain("shared sound library");
    await checkCredits(page);
    expect(await types.getByRole("button").count()).toBe(7);
    expect(await page.locator(".mkGrid, .mkSidebar, .mkDeptBar").count()).toBe(0);
    const patches = types.getByRole("button", { name: /^Patches/ });
    const count = Number(await patches.locator("small").textContent());
    expect(count).toBeGreaterThan(0);
    await patches.press("Enter");
    await expect.poll(() => page.locator(".mkCard").count()).toBe(count);
    await checkCredits(page);
    expect(page.url()).toBe(`${marketUrl}?kind=patch`);
    expect(await page.locator('.mkKindTab[data-kind="all"]').count()).toBe(0);

    await page.goBack();
    await types.waitFor();
    await page.goForward();
    await page.locator(".mkCard").first().waitFor();
    const search = page.getByRole("searchbox");
    await search.fill("Copper Bells");
    await page.getByRole("button", { name: "Reset all", exact: true }).first().click();
    await expect.poll(() => page.locator(".mkCard").count()).toBe(count);
    await page.locator(".mkBrand").click();
    await types.waitFor();
    expect(page.url()).toBe(marketUrl);

    await search.fill("Copper Bells");
    await page.getByRole("heading", { name: "Search results" }).waitFor();
    await page.locator('.mkCard[data-slug="copper-bells"]').waitFor();
    await page.getByRole("button", { name: "Clear search" }).click();
    await types.waitFor();

    await page.setViewportSize({ width: 390, height: 844 });
    await checkCredits(page);
    expect(await page.locator(".mkSplash").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true
    );
    const last = types.getByRole("button", { name: /^Drums/ });
    expect(await last.evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(390);
    await last.click();
    await page.locator(".mkCard").first().waitFor();
    expect(await page.locator(".mkSidebar").isVisible()).toBe(false);
    await page.getByRole("button", { name: "Show filters" }).click();
    await page.locator(".mkSidebar").waitFor();
    await page.getByRole("button", { name: /Overview/ }).click();
    await types.waitFor();
  } finally {
    await context.close();
  }
});

test("patch categories match the filters and explicit sorts keep one ordered list", async () => {
  const { context, page } = await createConfiguredContext();
  try {
    await page.goto(`${marketUrl}?kind=patch`);
    const groups = page.locator(".mkSoundGroup");
    await groups.first().waitFor();
    const categories = page.locator(".mkSidebar .mkDirItem");
    expect(await groups.locator("h3").allTextContents()).toEqual(
      await categories.locator("span").allTextContents()
    );
    const cards = page.locator(".mkCard");
    const slugs = () =>
      cards.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-slug")).sort());
    const all = await slugs();
    const first = await groups.first().locator(".mkTitleLink").allTextContents();
    await categories.first().click();
    await expect.poll(() => groups.count()).toBe(1);
    expect(await page.locator(".mkTitleLink").allTextContents()).toEqual(first);
    await categories.first().click();
    await expect.poll(slugs).toEqual(all);
    await page.getByRole("combobox", { name: "Sort order" }).selectOption("title");
    await expect.poll(slugs).toEqual(all);
    expect(await groups.count()).toBe(0);
    await page.getByRole("combobox", { name: "Sort order" }).selectOption("featured");
    await groups.first().waitFor();
    await groups.first().locator(".mkTitleLink").first().click();
    await page.getByRole("button", { name: /Back to catalog/ }).click();
    await expect.poll(slugs).toEqual(all);
    await groups.first().waitFor();
  } finally {
    await context.close();
  }
});

test("What’s inside keeps tracks with their sequence and opens each part independently", async () => {
  const { context, page } = await createConfiguredContext({ width: 1440, height: 900 });
  try {
    await page.goto(`${marketUrl}/items/daybreak-project`);
    const section = page.locator(".mkParts");
    await section.waitFor();
    await page.locator(".mkDocPreview").waitFor();
    expect(await page.locator(".mkParts ~ .mkTechnical").count()).toBe(1);
    const group = (name: string) =>
      section.locator(".mkPartGroup").filter({
        has: page.getByRole("heading", { name, exact: true }),
      });
    await group("Instruments").locator('[data-part="instrument-1"]').waitFor();
    await group("Effects").locator('[data-part="send-a"]').waitFor();
    const sequence = group("Sequence");
    const track = sequence.locator('[data-part="notes-1"]');
    expect(await track.locator(".mkPartName").textContent()).toContain("Daybreak");
    await sequence.locator('[data-part="drums"]').waitFor();
    const href = await track.getByRole("link", { name: /Use Notes/ }).getAttribute("href");
    const params = new URL(href!).searchParams;
    expect(params.get("part")).toBe("notes-1");
    expect(params.get("target")).toBe("notes");
    const preview = page.waitForResponse((res) =>
      res.url().endsWith("/daybreak-project/document?part=instrument-1")
    );
    await group("Instruments").getByRole("button", { name: "Preview Daybreak" }).click();
    expect((await preview).ok()).toBe(true);
    await group("Instruments").getByRole("button", { name: "Stop Daybreak" }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await section.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await sequence.getByRole("button", { name: "Open Daybreak Sequence" }).click();
    await group("Note tracks").locator('[data-part="notes-1"]').waitFor();
    await group("Drum patterns").locator('[data-part="drums"]').waitFor();
  } finally {
    await context.close();
  }
});

test("a live-style item page keeps the slot picker and both Studio drawers mounted", async () => {
  const { context, page } = await createConfiguredContext({ width: 390, height: 844 });
  try {
    const url = marketUrl + "/items/copper-bells";
    // Public share pages serve a generic root instead of the two Vite mounts.
    await page.addInitScript(() => {
      document.addEventListener("readystatechange", () => {
        if (document.readyState !== "interactive") return;
        document.querySelector("#studioRoot")!.id = "root";
        document.querySelector("#marketRoot")!.remove();
      });
    });
    await page.goto(url);
    await page.locator("#root").waitFor({ state: "attached" });
    const use = page.getByRole("link", { name: /Use in Voltaflora/ });
    await page.locator(".mkDocPreview-graph").waitFor();
    await checkCredits(page);
    for (const width of [320, 390, 430, 540, 768]) {
      await page.setViewportSize({ width, height: 844 });
      for (const el of [page.locator("h1"), use]) {
        const box = await el.boundingBox();
        expect(box!.width).toBeGreaterThan(100);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      expect(
        await page.locator(".mkOverlay").evaluate((el) => el.scrollWidth <= el.clientWidth)
      ).toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    const tech = page.locator(".mkTechnical");
    expect(await tech.locator(".mkSpecGrid").isVisible()).toBe(false);
    await tech.locator("summary").click();
    const counts = await tech
      .locator(".mkSpecTile", { hasText: "Signal Topology" })
      .locator("strong")
      .innerText();
    expect(await page.locator(".mkPreviewTag").innerText()).toBe(counts);
    await use.click();
    const dialog = page.getByRole("dialog", { name: "Choose destination slot" });
    await dialog.getByRole("button", { name: "Load into Inst 1" }).click();
    await expect.poll(() => page.locator("#instTitle").inputValue()).toBe("Copper Bells");
    await checkCredits(page);
    await page.click('[data-do="files"]');
    await page.locator(".mkStudioPanel").waitFor();
    await checkCredits(page);
    await page.keyboard.press("Escape");
    await page.click(".marketNavLink");
    await page.locator(".mkTypeButton").first().waitFor();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('[data-do="loadMain"]');
    const groups = page.locator(".mkOverlay-drawer .mkSoundGroup");
    await expect.poll(() => groups.count()).toBeGreaterThan(1);
    expect(await groups.locator(".mkKindBadge, .mkCatInline").count()).toBe(0);
    await page.getByRole("combobox", { name: "Sort order" }).selectOption("title");
    await expect.poll(() => groups.count()).toBe(0);
    await page.locator(".mkCard-row .mkTitleLink").first().waitFor();
  } finally {
    await context.close();
  }
});
