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

async function startViteApp(): Promise<ViteDevServer | PreviewServer> {
  const options = { host: "127.0.0.1", port: 0, strictPort: false };
  if (process.env.VF_STAGE === "release") {
    return preview({ preview: options });
  }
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
  viewport = { width: 1440, height: 920 }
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
  page.setDefaultTimeout(25000);
  page.on("pageerror", (err) => errors.push(err.message));
  return { context, page };
}

test("browses all 7 document kinds on /market, filters by search and module facets, and auditions with zero layout shift", async () => {
  const { context, page } = await createConfiguredContext();
  try {
    await page.goto(marketUrl);
    await page.locator(".mkCard").first().waitFor();

    for (const kind of ["all", "project", "patch", "fx", "kit", "sketch", "notes", "drums"]) {
      const tab = page.locator(`.mkKindTab[data-kind="${kind}"]`);
      expect(await tab.isVisible()).toBe(true);
      expect(Number(await tab.locator("small").textContent())).toBeGreaterThan(0);
    }

    await page.click('.mkKindTab[data-kind="fx"]');
    await page.locator('.mkCard[data-slug="copper-tape-echo"]').waitFor();
    expect(await page.locator('.mkCard[data-slug="cathedral-hall"]').isVisible()).toBe(true);

    await page.click('.mkKindTab[data-kind="all"]');
    await page.getByRole("searchbox", { name: "Search catalog" }).fill("Copper Bells");
    await page.click('.mkSidebar .mkChip[data-val="resonator"]');
    await expect.poll(() => page.locator('.mkCard[data-slug="copper-bells"]').count()).toBe(1);

    await page.mouse.move(0, 0);
    const deptBefore = await page
      .locator('.mkKindTab[data-kind="all"]')
      .evaluate((el) => (el as HTMLElement).offsetTop);
    const cardBefore = await page
      .locator('.mkCard[data-slug="copper-bells"]')
      .evaluate((el) => (el as HTMLElement).offsetTop);

    await page.getByRole("button", { name: "Preview Copper Bells" }).first().click();
    const banner = page.locator(".mkAudioBanner");
    await expect.poll(() => banner.textContent()).toContain('Playing "Copper Bells"');
    expect(await banner.evaluate((el) => el.classList.contains("error"))).toBe(false);

    const deptDuring = await page
      .locator('.mkKindTab[data-kind="all"]')
      .evaluate((el) => (el as HTMLElement).offsetTop);
    const cardDuring = await page
      .locator('.mkCard[data-slug="copper-bells"]')
      .evaluate((el) => (el as HTMLElement).offsetTop);
    expect(deptDuring).toBe(deptBefore);
    expect(cardDuring).toBe(cardBefore);

    await banner.getByRole("button", { name: "Stop Audio" }).click();
    await expect.poll(() => banner.count()).toBe(0);

    const cardAfter = await page
      .locator('.mkCard[data-slug="copper-bells"]')
      .evaluate((el) => (el as HTMLElement).offsetTop);
    expect(cardAfter).toBe(cardBefore);
  } finally {
    await context.close();
  }
});

test("opens right-hand Studio drawer, expands to /market, inspects kit DAG, and loads directly in the same tab", async () => {
  const { context, page } = await createConfiguredContext();
  try {
    await page.goto(appUrl);
    await page.locator("#projectName").fill("Untouched Studio Session");
    await page.locator("#projectName").press("Tab");

    await page.locator(".marketNavLink").click();
    await page.locator(".mkOverlay-drawer .mkCard").first().waitFor();
    expect(await page.locator("#rack").isVisible()).toBe(true);

    await page.getByRole("button", { name: /Full Screen/ }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/seedbank");
    await page.locator(".mkOverlay-full .mkCard").first().waitFor();

    await page.click('.mkKindTab[data-kind="kit"]');
    await page.locator('.mkCard[data-slug="hybrid-modular-kit"] .mkTitleLink').click();
    await page.getByRole("heading", { name: "Hybrid Modular Kit" }).waitFor();
    await page.getByText(/Normalized Component Graph/).waitFor();
    expect(await page.getByText("Pad 05 Synth Patch").isVisible()).toBe(true);
    expect(await page.getByText("Kit Bus Effect").isVisible()).toBe(true);
    expect(
      await page.getByRole("button", { name: /Catalog: Wide Ensemble Chorus/ }).isVisible()
    ).toBe(true);

    await page.getByRole("button", { name: "Preview Kit Bus Effect" }).click();
    await expect
      .poll(() => page.locator(".mkAudioBanner").textContent())
      .toContain('Playing "Kit Bus Effect"');
    await page.locator(".mkAudioBanner").getByRole("button", { name: "Stop Audio" }).click();

    await page.getByRole("link", { name: "Use Effect in Voltaflora" }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
    expect(await page.locator("#projectName").inputValue()).toBe("Untouched Studio Session");

    await page.goto(`${appUrl}/?open=copper-tape-echo`);
    await expect.poll(() => page.evaluate(() => window.location.search)).toBe("");
    expect(await page.locator("#projectName").inputValue()).toBe("Untouched Studio Session");
  } finally {
    await context.close();
  }
});

const FX_RECIPE = [
  'Voltaflora fx 1 "Velvet Echo"',
  "Add syncdelay as dly",
  "Set dly.Feedback to 0.35",
  "Set dly.Mix to 1",
  "Connect fxin.Stereo to dly.In",
  "Connect dly.Out to fxout.In",
].join("\n");

test("signs in via OIDC PKCE on /market, publishes private then shared effect, stars, and deletes", async () => {
  const { context, page } = await createConfiguredContext();
  const anon = await createConfiguredContext();
  try {
    await page.goto(marketUrl);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.locator(".mkUserHandle", { hasText: "@studio_maker" }).waitFor();

    await page.getByRole("button", { name: "+ Publish" }).click();
    const modal = page.getByRole("dialog", { name: "Publish to catalog" });
    await modal.locator("textarea").fill(FX_RECIPE);
    await modal.locator("select").selectOption("private");
    await modal.getByPlaceholder(/Musical character/).fill("Private stereo slapback");
    await modal.getByPlaceholder("fm, pad, ambient").fill("delay, custom");
    await modal.getByRole("button", { name: "Save to Catalog" }).click();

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

test("preserves synth project across PKCE sign-in, pins versions, loads Send A via drawer, and imports agent text", async () => {
  const { context, page } = await createConfiguredContext();
  try {
    await page.goto(appUrl);
    await page.locator('[data-do="signIn"]').waitFor();
    await page.locator("#projectName").fill("Cloud Session");
    await page.locator("#projectName").press("Tab");

    await page.click('[data-do="signIn"]');
    await page.locator(".authHandle", { hasText: "@studio_maker" }).waitFor();
    await expect.poll(() => page.locator("#projectName").inputValue()).toBe("Cloud Session");

    await page.click('[data-do="loadFx:A"]');
    await page.locator(".mkOverlay-drawer .mkTargetPill", { hasText: "Target: Send A" }).waitFor();
    await page.locator(".mkOverlay-drawer").getByRole("searchbox").fill("Cathedral Hall");
    await page.locator('.mkOverlay-drawer .mkCard[data-slug="cathedral-hall"]').waitFor();
    await page
      .locator('.mkOverlay-drawer .mkCard[data-slug="cathedral-hall"]')
      .getByRole("link", { name: /Use in Voltaflora/ })
      .click();
    await expect.poll(() => page.locator(".mkOverlay-drawer").count()).toBe(0);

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
  } finally {
    await context.close();
  }
});

test.runIf(process.env.VF_STAGE === "release")(
  "emits code-split studio and marketplace assets for the unified app",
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

test("aligns header, departments, and main content with zero overflow or overlap at 1920px and 1280px", async () => {
  const shotDir = process.env.CAPTURE_MARKET_SHOTS;
  for (const vp of [
    { width: 1920, height: 1080, tag: "1920" },
    { width: 1280, height: 800, tag: "1280" },
  ]) {
    const { context, page } = await createConfiguredContext({ width: vp.width, height: vp.height });
    try {
      await page.goto(marketUrl);
      await page.locator(".mkOverlay-full .mkCard").first().waitFor();

      const metrics = await page.evaluate(() => {
        const overlay = document.querySelector(".mkOverlay-full") as HTMLElement;
        const headerInner = document.querySelector(".mkHeaderInner") as HTMLElement;
        const deptContainer = document.querySelector(".mkDeptSection .mkContainer") as HTMLElement;
        const main = document.querySelector(".mkMain") as HTMLElement;
        const deptCards = Array.from(document.querySelectorAll(".mkDeptCard")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        const spotCards = Array.from(document.querySelectorAll(".mkSpotCard")).map((el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
        });
        return {
          overlayScrollW: overlay.scrollWidth,
          overlayClientW: overlay.clientWidth,
          docScrollW: document.documentElement.scrollWidth,
          docClientW: document.documentElement.clientWidth,
          bodyOverflowY: getComputedStyle(document.body).overflowY,
          headerRect: headerInner.getBoundingClientRect(),
          deptRect: deptContainer.getBoundingClientRect(),
          mainRect: main.getBoundingClientRect(),
          deptCards,
          spotCards,
        };
      });

      if (shotDir) {
        await page.screenshot({ path: `${shotDir}/market-${vp.tag}.png` });
      }

      expect(metrics.overlayScrollW).toBeLessThanOrEqual(metrics.overlayClientW + 1);
      expect(metrics.docScrollW).toBeLessThanOrEqual(metrics.docClientW + 1);
      expect(metrics.bodyOverflowY).toBe("hidden");

      expect(Math.abs(metrics.headerRect.left - metrics.mainRect.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(metrics.deptRect.left - metrics.mainRect.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(metrics.deptRect.right - metrics.mainRect.right)).toBeLessThanOrEqual(1);

      for (const card of metrics.deptCards) {
        expect(card.right).toBeLessThanOrEqual(metrics.deptRect.right + 1);
        expect(card.left).toBeGreaterThanOrEqual(metrics.deptRect.left - 1);
      }
      for (let i = 1; i < metrics.spotCards.length; i++) {
        const prev = metrics.spotCards[i - 1];
        const curr = metrics.spotCards[i];
        if (Math.abs(prev.top - curr.top) < 5) {
          expect(curr.left).toBeGreaterThanOrEqual(prev.right - 1);
        }
      }
    } finally {
      await context.close();
    }
  }
});

test("stacks drawer detail view single-column with read-only document preview and zero overflow", async () => {
  const shotDir = process.env.CAPTURE_MARKET_SHOTS;
  const { context, page } = await createConfiguredContext({ width: 1920, height: 1080 });
  try {
    await page.goto(appUrl);
    await page.locator(".marketNavLink").click();
    await page.locator(".mkOverlay-drawer .mkCard").first().waitFor();
    if (shotDir) {
      await page.screenshot({ path: `${shotDir}/drawer-1920.png` });
    }
    await page.locator(".mkOverlay-drawer .mkCard .mkTitleLink").first().click();
    await page.locator(".mkOverlay-drawer .mkDocPreview").waitFor();
    if (shotDir) {
      await page.screenshot({ path: `${shotDir}/drawer-detail-1920.png` });
    }
    const drawerDetail = await page.evaluate(() => {
      const drawer = document.querySelector(".mkOverlay-drawer") as HTMLElement;
      const stage = document.querySelector(".mkOverlay-drawer .mkDetailStage") as HTMLElement;
      const info = document.querySelector(".mkOverlay-drawer .mkDetailInfoCol") as HTMLElement;
      const title = document.querySelector(".mkOverlay-drawer .mkDetailTitle") as HTMLElement;
      return {
        scrollW: drawer.scrollWidth,
        clientW: drawer.clientWidth,
        drawerRight: drawer.getBoundingClientRect().right,
        stageRect: stage.getBoundingClientRect(),
        infoRect: info.getBoundingClientRect(),
        titleRight: title.getBoundingClientRect().right,
      };
    });
    expect(drawerDetail.scrollW).toBeLessThanOrEqual(drawerDetail.clientW + 1);
    expect(drawerDetail.infoRect.top).toBeGreaterThanOrEqual(drawerDetail.stageRect.bottom - 1);
    expect(drawerDetail.titleRight).toBeLessThanOrEqual(drawerDetail.drawerRight + 1);
  } finally {
    await context.close();
  }
});
