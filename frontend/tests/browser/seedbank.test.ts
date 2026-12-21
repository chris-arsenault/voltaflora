import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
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
import { agentTextToDocument, documentToAgentText } from "../../src/documents/agentGzip";
import { buildOfficialCatalogSeeds } from "../fixtures/officialCatalog";
import { startCatalogTestServer, type CatalogTestServer } from "./catalogTestServer";

let catalog: CatalogTestServer;
let appServer: ViteDevServer | PreviewServer;
let browser: Browser;
let appUrl: string;
let marketUrl: string;

const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";
const here = fileURLToPath(new URL(".", import.meta.url));
const errors: string[] = [];

const FX_RECIPE = [
  'Voltaflora fx 1 "Velvet Echo"',
  "Add syncdelay as dly",
  "Set dly.Feedback to 0.35",
  "Set dly.Mix to 1",
  "Connect fxin.Stereo to dly.In",
  "Connect dly.Out to fxout.In",
].join("\n");

async function startViteApp(): Promise<ViteDevServer | PreviewServer> {
  const options = { host: "127.0.0.1", port: 0, strictPort: false };
  if (process.env.VF_STAGE === "release") return preview({ preview: options });
  const dev = await createServer({ server: { ...options, watch: null } });
  return dev.listen();
}

beforeAll(async () => {
  catalog = await startCatalogTestServer();
  appServer = await startViteApp();
  appUrl = appServer.resolvedUrls!.local[0].replace(/\/$/, "");
  marketUrl = `${appUrl}/seedbank`;
  browser = await engines[engine as keyof typeof engines].launch();
});

afterAll(async () => {
  await browser?.close();
  await appServer?.close();
  await catalog?.stop();
});

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

async function createConfiguredContext(
  viewport = { width: 1920, height: 1080 }
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(
    (cfg) => {
      window.__APP_CONFIG__ = cfg;
      localStorage.setItem("voltaflora-orientation-1", "done");
    },
    catalog.runtimeConfig(appUrl, marketUrl)
  );
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on("pageerror", (err) => errors.push(err.message));
  return { context, page };
}

async function assertFullScreenLayoutAligned(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const overlay = document.querySelector(".mkOverlay-full") as HTMLElement;
    const header = document.querySelector(".mkHeaderInner") as HTMLElement;
    const dept = document.querySelector(".mkDeptSection .mkContainer") as HTMLElement;
    const main = document.querySelector(".mkMain") as HTMLElement;
    return {
      overlayScrollW: overlay.scrollWidth,
      overlayClientW: overlay.clientWidth,
      bodyOverflowY: getComputedStyle(document.body).overflowY,
      headerLeft: header.getBoundingClientRect().left,
      deptLeft: dept.getBoundingClientRect().left,
      deptRight: dept.getBoundingClientRect().right,
      mainLeft: main.getBoundingClientRect().left,
      mainRight: main.getBoundingClientRect().right,
    };
  });
  expect(metrics.overlayScrollW).toBeLessThanOrEqual(metrics.overlayClientW + 1);
  expect(metrics.bodyOverflowY).toBe("hidden");
  expect(Math.abs(metrics.headerLeft - metrics.mainLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(metrics.deptLeft - metrics.mainLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(metrics.deptRight - metrics.mainRight)).toBeLessThanOrEqual(1);
}

async function assertDrawerDetailStacked(page: Page): Promise<void> {
  await page.locator(".mkOverlay-drawer .mkCard .mkTitleLink").first().click();
  await page.locator(".mkOverlay-drawer .mkDocPreview").waitFor();
  const detail = await page.evaluate(() => {
    const drawer = document.querySelector(".mkOverlay-drawer") as HTMLElement;
    const stage = document.querySelector(".mkOverlay-drawer .mkDetailStage") as HTMLElement;
    const info = document.querySelector(".mkOverlay-drawer .mkDetailInfoCol") as HTMLElement;
    const title = document.querySelector(".mkOverlay-drawer .mkDetailTitle") as HTMLElement;
    return {
      scrollW: drawer.scrollWidth,
      clientW: drawer.clientWidth,
      drawerRight: drawer.getBoundingClientRect().right,
      stageBottom: stage.getBoundingClientRect().bottom,
      infoTop: info.getBoundingClientRect().top,
      titleRight: title.getBoundingClientRect().right,
    };
  });
  expect(detail.scrollW).toBeLessThanOrEqual(detail.clientW + 1);
  expect(detail.infoTop).toBeGreaterThanOrEqual(detail.stageBottom - 1);
  expect(detail.titleRight).toBeLessThanOrEqual(detail.drawerRight + 1);
}

async function verifyMyStudioPinAndImport(page: Page): Promise<void> {
  await page.click("[data-do=files]");
  await page.locator(".mkStudioPanel").waitFor();
  await page.locator(".mkStudioToolbar").getByRole("button", { name: "Pin Version" }).click();
  const pinDlg = page.getByRole("dialog", { name: "Pin project version" });
  await pinDlg.locator("input").fill("First Milestone");
  await pinDlg.getByRole("button", { name: "Pin Version" }).click();
  await expect.poll(() => page.locator(".mkPinCount", { hasText: "1 pinned" }).count()).toBe(1);

  await page.locator(".mkStudioToolbar").getByRole("button", { name: "Import…" }).click();
  const impDlg = page.getByRole("dialog", { name: "Import soundware or project" });
  await impDlg.locator("textarea").fill(FX_RECIPE);
  await impDlg.locator(".mkDocPreview").waitFor();
  await impDlg.getByRole("button", { name: "Load Effect into Studio" }).click();
  await expect.poll(() => impDlg.count()).toBe(0);
  const slotDlg = page.getByRole("dialog", { name: "Choose destination slot" });
  await slotDlg.waitFor();
  await slotDlg.getByRole("button", { name: /Load into Send A/ }).click();
  await expect.poll(() => slotDlg.count()).toBe(0);
}

async function countVisibleCards(page: Page, selector: string): Promise<number> {
  return page.evaluate((sel) => {
    return Array.from(document.querySelectorAll(sel)).filter((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    }).length;
  }, selector);
}

test("catalog requests start only when Seedbank is opened", async () => {
  const { context, page } = await createConfiguredContext();
  const requests: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (/^\/api\/(public\/)?(items|tags)$/.test(url.pathname)) requests.push(url);
  });
  try {
    await page.goto(appUrl);
    await page.locator(".marketNavLink").hover();
    await page.locator(".marketNavLink").focus();
    await page.click("[data-do=files]");
    await page.locator(".mkStudioPanel").waitFor();
    expect(requests).toEqual([]);

    await page.getByRole("tab", { name: "Seedbank" }).click();
    await page.locator(".mkCard .mkTitleLink").first().waitFor();
    expect(requests.map((url) => url.pathname)).toEqual(["/api/public/items"]);
    await page.keyboard.press("Escape");
    requests.length = 0;
    await page.click('[data-do="loadFx:A"]');
    await page.locator(".mkCard .mkTitleLink").first().waitFor();
    expect(requests.every((url) => url.searchParams.get("kind") === "fx")).toBe(true);
    expect(requests.length).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});

test("unified Studio Browser journey: My Studio pin/import, drawer detail stacking, full-screen alignment, facets, kit parts, and lossless load", async () => {
  const { context, page } = await createConfiguredContext({ width: 1920, height: 1080 });
  try {
    await page.goto(appUrl);
    await page.locator("#projectName").fill("Untouched Studio Session");
    await page.locator("#projectName").press("Tab");

    await verifyMyStudioPinAndImport(page);
    await expect.poll(() => page.locator(".mkOverlay-drawer").count()).toBe(0);

    await page.click('[data-do="loadFx:A"]');
    await page.locator(".mkOverlay-drawer .mkTargetPill", { hasText: "Target: Send A" }).waitFor();
    await page.locator(".mkOverlay-drawer .mkCard").first().waitFor();
    await assertDrawerDetailStacked(page);

    await page.getByRole("button", { name: /Full Screen/ }).click();
    await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/seedbank/);
    await page.getByRole("button", { name: /Back to catalog/ }).click();
    await page.locator(".mkOverlay-full .mkCard").first().waitFor();

    await assertFullScreenLayoutAligned(page);
    await page.click('.mkKindTab[data-kind="all"]');
    await expect.poll(() => page.locator(".mkOverlay-full .mkCard").count()).toBeGreaterThan(20);
    expect(await countVisibleCards(page, ".mkOverlay-full .mkCard")).toBeGreaterThanOrEqual(20);

    await page.setViewportSize({ width: 1280, height: 800 });
    await assertFullScreenLayoutAligned(page);

    for (const kind of ["all", "project", "patch", "fx", "kit", "sketch", "notes", "drums"]) {
      const tab = page.locator(`.mkKindTab[data-kind="${kind}"]`);
      expect(await tab.isVisible()).toBe(true);
      expect(Number(await tab.locator("small").textContent())).toBeGreaterThan(0);
    }

    await page.click('.mkKindTab[data-kind="all"]');
    await page.getByRole("searchbox", { name: "Search catalog" }).fill("Copper Bells");
    await page.locator('.mkSidebar .mkChip[data-val="resonator"]').first().click();
    await expect.poll(() => page.locator('.mkCard[data-slug="copper-bells"]').count()).toBe(1);
    await page.locator('.mkCard[data-slug="copper-bells"] .mkTitleLink').click();
    await page.getByRole("heading", { name: "Copper Bells" }).waitFor();
    expect(await page.locator(".mkDetailSection .mkCapBadge").count()).toBeGreaterThan(0);
    await page.getByRole("link", { name: /Use in Voltaflora/ }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
    const patchSlotDlg = page.getByRole("dialog", { name: "Choose destination slot" });
    // The dialog opens before it has read the Studio's slots.
    await patchSlotDlg.getByRole("button", { name: /Pad 01/ }).waitFor();
    await patchSlotDlg.getByRole("button", { name: /\+ New Instrument \(Inst 2\)/ }).click();
    await patchSlotDlg.getByRole("button", { name: "Add as Inst 2" }).click();
    await expect.poll(() => patchSlotDlg.count()).toBe(0);
    expect(await page.locator("#projectName").inputValue()).toBe("Untouched Studio Session");

    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.click(".marketNavLink");
    await page.locator(".mkOverlay-drawer .mkKindTab[data-kind='all']").click();
    await expect
      .poll(() => page.locator(".mkOverlay-drawer .mkCard-row").count())
      .toBeGreaterThan(20);
    expect(await countVisibleCards(page, ".mkOverlay-drawer .mkCard-row")).toBeGreaterThanOrEqual(
      12
    );

    await page.locator(".mkOverlay-drawer .mkKindTab[data-kind='kit']").click();
    await page.locator('.mkCard[data-slug="hybrid-modular-kit"] .mkTitleLink').click();
    await page.getByRole("heading", { name: "Hybrid Modular Kit" }).waitFor();
    await page.locator(".mkDocPreview").waitFor();
    await page.getByRole("heading", { name: "What’s inside" }).waitFor();
    await page.locator(".mkSubRow", { hasText: "Kit bus" }).waitFor();

    await page.getByRole("link", { name: "Use Effect in Voltaflora" }).click();
    const fxSlotDlg = page.getByRole("dialog", { name: "Choose destination slot" });
    await fxSlotDlg.waitFor();
    await fxSlotDlg.getByRole("button", { name: /Send B/ }).click();
    await fxSlotDlg.getByRole("button", { name: "Load into Send B" }).click();
    await expect.poll(() => fxSlotDlg.count()).toBe(0);
    await expect.poll(() => page.locator(".mkOverlay-drawer").count()).toBe(0);
    expect(await page.locator("#projectName").inputValue()).toBe("Untouched Studio Session");
  } finally {
    await context.close();
  }
});

test("OIDC PKCE auth journey: sign in, share privately then publicly from My Studio, star, and delete", async () => {
  const { context, page } = await createConfiguredContext({ width: 1440, height: 920 });
  const anon = await createConfiguredContext({ width: 1440, height: 920 });
  try {
    await page.goto(marketUrl);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.locator(".mkUserHandle", { hasText: "@studio_maker" }).waitFor();

    await page.getByRole("button", { name: "Share from My Studio" }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
    await page.locator(".mkSharePanel").waitFor();
    await page.getByRole("button", { name: "← My Studio" }).click();
    await page.locator(".mkStudioToolbar").getByRole("button", { name: "Import…" }).click();
    const impDlg = page.getByRole("dialog", { name: "Import soundware or project" });
    await impDlg.locator("textarea").fill(FX_RECIPE);
    await impDlg.getByRole("button", { name: "Save to My Cuts" }).click();

    const cut = page.locator(".mkLocalCard", { hasText: "Velvet Echo" });
    await cut.getByRole("button", { name: "Share" }).click();
    const form = page.getByRole("form", { name: "Share to Seedbank" });
    await form.getByLabel("Only me").check();
    await form.locator(".mkShareDetails summary").click();
    await form.getByLabel("Description").fill("Private stereo slapback");
    await form.getByRole("button", { name: "Warm", exact: true }).click();
    await form.getByLabel("1-bar audition notes").fill("Play C4 at 0 for 4\nPlay G4 at 8 for 4");
    await form.getByRole("button", { name: "Save to my account" }).click();
    await form.getByText("Saved. Only you can open it.").waitFor();
    await form.getByRole("button", { name: "View in Seedbank" }).click();
    await page.getByRole("heading", { name: "Velvet Echo" }).waitFor();
    await page.getByRole("button", { name: /Full Screen/ }).click();
    await page.getByRole("heading", { name: "Velvet Echo" }).waitFor();
    expect(await page.locator(".mkPrivatePill").isVisible()).toBe(true);
    const itemPath = new URL(page.url()).pathname;

    await anon.page.goto(`${appUrl}${itemPath}`);
    await anon.page.locator(".mkEmptyState").waitFor();

    await page.getByLabel("Item visibility").selectOption("public");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Saved changes.").waitFor();
    await expect.poll(() => page.locator(".mkPrivatePill").count()).toBe(0);

    const starBtn = page.locator(".mkDetailHero .mkStarBtn");
    await starBtn.click();
    await expect.poll(() => starBtn.textContent()).toContain("(1)");

    await anon.page.goto(`${appUrl}${itemPath}`);
    await anon.page.getByRole("heading", { name: "Velvet Echo" }).waitFor();

    await page.getByRole("button", { name: "Delete item" }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/seedbank");
  } finally {
    await anon.context.close();
    await context.close();
  }
});

async function verifyLinkOpensSignedOutButIsNotListed(page: Page, slug: string, title: string) {
  const form = page.getByRole("form", { name: "Share to Seedbank" });
  await form.getByText("Link only").waitFor();
  const { context, page: guest } = await createConfiguredContext({ width: 1440, height: 920 });
  try {
    await guest.goto(`${appUrl}/seedbank/items/${slug}`);
    await guest.getByRole("heading", { name: title }).waitFor();
    // One instrument can be taken from the project by itself.
    const part = guest.locator(".mkSubRow", { hasText: "Instrument 2" });
    await part.getByRole("link", { name: "Use Patch in Voltaflora" }).waitFor();
    await guest.goto(`${appUrl}/seedbank`);
    await guest.getByRole("searchbox", { name: "Search catalog" }).fill(title);
    await guest
      .getByText(/No .*(match|found)/i)
      .first()
      .waitFor();
    expect(await guest.locator(".mkCard").count()).toBe(0);
  } finally {
    await context.close();
  }
}

test("a multi-instrument project shares from the Saved menu and updates the same item", async () => {
  const { context, page } = await createConfiguredContext({ width: 1440, height: 920 });
  try {
    await page.goto(appUrl);
    await page.locator("#projectName").fill("Two Part Song");
    await page.locator("#projectName").press("Tab");
    await page.click('[data-do="addInst"]');
    const openShare = async () => {
      await page.locator(".projMenuBtn").click();
      await page.getByRole("menuitem", { name: "Share or export…" }).click();
      await page.getByRole("heading", { name: "Share “Two Part Song”" }).waitFor();
    };
    await openShare();
    await page.getByRole("button", { name: "Sign in to share" }).click();
    await page.locator(".authHandle", { hasText: "@studio_maker" }).waitFor();

    await openShare();
    const form = page.getByRole("form", { name: "Share to Seedbank" });
    const saved = page.waitForResponse((r) => r.request().method() === "POST");
    await form.getByRole("button", { name: "Share and copy link" }).click();
    const { item } = (await (await saved).json()) as { item: { slug: string } };
    await form.getByText(/^Shared\. /).waitFor();
    await verifyLinkOpensSignedOutButIsNotListed(page, item.slug, "Two Part Song");

    // Reopening finds the shared copy, so a second share cannot create a duplicate.
    await page.keyboard.press("Escape");
    await page.locator(".mkSharedPill").waitFor();
    await page.locator(".mkLocalCard.is-active").getByRole("button", { name: "Share" }).click();
    await form.getByLabel("Title").fill("Two Part Song, Revised");
    await form.getByLabel("Listed in Seedbank").check();
    await form.getByRole("button", { name: "Update shared copy" }).click();
    await form.getByText(/^Updated\. /).waitFor();
    await form.getByRole("button", { name: "View in Seedbank" }).click();
    await page.getByRole("heading", { name: "Two Part Song, Revised" }).waitFor();
    await page.getByRole("button", { name: /Back to catalog/ }).click();
    await page.getByRole("searchbox", { name: "Search catalog" }).fill("Two Part Song");
    await expect
      .poll(() => page.locator(".mkCard .mkTitleLink").allTextContents())
      .toEqual(["Two Part Song, Revised"]);
  } finally {
    await context.close();
  }
});

test.runIf(process.env.VF_STAGE === "release")(
  "emits code-split studio and seedbank assets for the unified app",
  async () => {
    const assets = await readdir(resolve(here, "../../dist/assets"));
    expect(assets.filter((f) => /^bootStudio-.*\.js$/.test(f))).toHaveLength(1);
    expect(assets.filter((f) => /^bootStudio-.*\.css$/.test(f))).toHaveLength(1);
    expect(assets.filter((f) => /^mountSeedbank-.*\.js$/.test(f))).toHaveLength(1);
    expect(assets.filter((f) => /^mountSeedbank-.*\.css$/.test(f))).toHaveLength(1);
    const rootFiles = await readdir(resolve(here, "../../dist"));
    expect(rootFiles).toContain("index.html");
  }
);

test("every built-in item comes back from the API as the same document", async () => {
  for (const seed of buildOfficialCatalogSeeds()) {
    const response = await fetch(`${catalog.apiBaseUrl}/api/public/items/${seed.slug}/document`);
    const { agentText } = (await response.json()) as { agentText: string };
    // The database lists some cables in another order, which changes nothing.
    const lines = (text: string) => text.split("\n").sort();
    const loaded = documentToAgentText(agentTextToDocument(agentText));
    expect(lines(loaded), seed.slug).toEqual(lines(documentToAgentText(seed.doc, seed.title)));
  }
});
