import type { Page } from "playwright";
import { expect, test } from "vitest";
import { appUrl, createConfiguredContext } from "./seedbankApp";

async function shareMainPatch(page: Page, title: string, button: string): Promise<void> {
  await page.locator(".projMenuBtn").click();
  await page.getByRole("menuitem", { name: "Share or export…" }).click();
  await page.getByLabel("What to share").selectOption("patch:0");
  const form = page.getByRole("form", { name: "Share to Seedbank" });
  if (button !== "Share and copy link") await form.getByRole("button", { name: button }).click();
  await form.getByLabel("Title").fill(title);
  await form.getByLabel("Listed in Seedbank").check();
  await form.getByRole("button", { name: "Share and copy link" }).click();
  await form.getByText(/^Shared\. /).waitFor();
  await page.keyboard.press("Escape");
}

async function nudgeCutoff(page: Page): Promise<void> {
  const knob = page.locator('[data-id="filter"] [role="slider"][aria-label*="Cutoff"]').first();
  await knob.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
}

test("the tab and mixer mark only edits to the loaded instrument", async () => {
  const { context, page } = await createConfiguredContext();
  const expectLabel = async (label: string) => {
    expect(await page.locator('[data-do="mainRack"]').textContent()).toBe(label);
    expect(await page.locator('[data-channel="Main"] .channelHead strong').textContent()).toBe(
      label
    );
    expect(await page.locator("#instTitle").inputValue()).toBe("Confluence");
  };
  try {
    await page.goto(`${appUrl}/?open=confluence`);
    const slot = page.getByRole("dialog", { name: "Choose destination slot" });
    await slot.getByRole("button", { name: /^Load into/ }).click();
    await expect.poll(() => slot.count()).toBe(0);
    await expectLabel("Confluence");
    await page.locator('[data-knob="strips.MainVol"]').press("ArrowDown");
    await page.click('[data-do="muteInst:0"]');
    await expectLabel("Confluence");
    const cutoff = page.locator('[data-knob="filter.Cutoff"]');
    await cutoff.press("ArrowUp");
    await expectLabel("Confluence*");
    await page.click('[data-do="undo"]');
    await expectLabel("Confluence");
    await page.click('[data-do="redo"]');
    await expectLabel("Confluence*");
    await page.reload();
    await expectLabel("Confluence*");
    await cutoff.press("ArrowDown");
    await expectLabel("Confluence");
    await cutoff.press("ArrowUp");
    await page.goto(`${appUrl}/?open=copper-bells`);
    await slot.getByRole("button", { name: /^Load into/ }).click();
    await expect.poll(() => slot.count()).toBe(0);
    expect(await page.locator('[data-do="mainRack"]').textContent()).toBe("Copper Bells");
    expect(await page.locator('[data-channel="Main"] strong').textContent()).toBe("Copper Bells");
    await page.click('[data-do="undo"]');
    await expectLabel("Confluence*");
  } finally {
    await context.close();
  }
});

test("a tweaked Seedbank patch is shared as a variation on the original's card", async () => {
  const { context, page } = await createConfiguredContext({ width: 1440, height: 920 });
  try {
    await page.goto(`${appUrl}/?open=confluence`);
    const slot = page.getByRole("dialog", { name: "Choose destination slot" });
    await slot.getByRole("button", { name: /^Load into/ }).click();
    await expect.poll(() => slot.count()).toBe(0);
    await page.locator(".projMenuBtn").click();
    await page.getByRole("menuitem", { name: "Share or export…" }).click();
    await page.getByRole("button", { name: "Sign in to share" }).click();
    await page.locator(".authHandle", { hasText: "@studio_maker" }).waitFor();

    await nudgeCutoff(page);
    await shareMainPatch(page, "Wombat River", "Share and copy link");
    await nudgeCutoff(page);
    await shareMainPatch(page, "Wombat Delta", "Share as a separate item");

    await page.goto(`${appUrl}/seedbank`);
    await page.getByRole("searchbox", { name: "Search catalog" }).fill("Wombat");
    const card = page.locator(".mkCard");
    await card.getByText(/Matches its variation “Wombat/).waitFor();
    expect(await card.count()).toBe(1);
    expect(await card.locator(".mkTitleLink").textContent()).toBe("Confluence");
    expect(await card.locator(".mkVariationPill").textContent()).toBe("2 variations");

    await card.locator(".mkTitleLink").click();
    await page.getByRole("heading", { name: "Variations (2)" }).waitFor();
    const changes = await page.locator(".mkVariationRow .mkChanges").allTextContents();
    expect(changes).toHaveLength(2);
    for (const change of changes) expect(change).toMatch(/^filter Cutoff: .+ Hz → .+ Hz$/);

    await page.getByRole("button", { name: "Wombat River", exact: true }).click();
    await page.getByRole("heading", { name: "What’s different" }).waitFor();
    await page.getByRole("button", { name: "Variation of Confluence" }).click();
    await page.getByRole("heading", { name: "Confluence", exact: true }).waitFor();
  } finally {
    await context.close();
  }
});
