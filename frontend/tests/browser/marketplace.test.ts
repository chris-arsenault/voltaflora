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
let synthServer: ViteDevServer | PreviewServer;
let marketServer: ViteDevServer | PreviewServer;
let browser: Browser;
let synthUrl: string;
let marketUrl: string;

const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";
const here = fileURLToPath(new URL(".", import.meta.url));
const marketConfigPath = resolve(here, "../../vite.market.config.ts");
const errors: string[] = [];

async function startViteApp(configFile?: string): Promise<ViteDevServer | PreviewServer> {
  const options = { host: "127.0.0.1", port: 0, strictPort: false };
  if (process.env.VF_STAGE === "release") {
    return preview({ configFile, preview: options });
  }
  const dev = await createServer({ configFile, server: { ...options, watch: null } });
  return dev.listen();
}

beforeAll(async () => {
  catalog = await startCatalogTestServer();
  [synthServer, marketServer] = await Promise.all([startViteApp(), startViteApp(marketConfigPath)]);
  synthUrl = synthServer.resolvedUrls!.local[0].replace(/\/$/, "");
  marketUrl = marketServer.resolvedUrls!.local[0].replace(/\/$/, "");
  browser = await engines[engine as keyof typeof engines].launch();
});

afterAll(async () => {
  await browser?.close();
  await marketServer?.close();
  await synthServer?.close();
  await catalog?.stop();
});

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

async function createConfiguredContext(): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 920 } });
  await context.addInitScript(
    (cfg) => {
      window.__APP_CONFIG__ = cfg;
      localStorage.setItem("voltaflora-orientation-1", "done");
    },
    catalog.runtimeConfig(synthUrl, marketUrl)
  );
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  page.on("pageerror", (err) => errors.push(err.message));
  return { context, page };
}

test("browses all 7 document kinds, filters by search and module facets, and auditions live audio", async () => {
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

    await page.getByRole("button", { name: "Preview Copper Bells" }).first().click();
    const banner = page.locator(".mkAudioBanner");
    await expect.poll(() => banner.textContent()).toContain('Playing "Copper Bells"');
    expect(await banner.evaluate((el) => el.classList.contains("error"))).toBe(false);
    await banner.getByRole("button", { name: "Stop Audio" }).click();
    await expect.poll(() => banner.count()).toBe(0);
  } finally {
    await context.close();
  }
});

test("inspects normalized kit DAG sub-components and hands off to Voltaflora non-destructively", async () => {
  const { context, page } = await createConfiguredContext();
  try {
    await page.goto(synthUrl);
    await page.locator("#projectName").fill("Untouched Studio Session");
    await page.locator("#projectName").press("Tab");
    await page.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem("voltaflora-scratch-1") || "{}").name ===
        "Untouched Studio Session"
    );

    await page.goto(`${marketUrl}/items/hybrid-modular-kit`);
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
    await page.locator("dialog.loadConfirm[open]").waitFor();
    expect(await page.locator("#loadHeading").textContent()).toBe("Load effect?");
    expect(await page.locator("#projectName").inputValue()).toBe("Untouched Studio Session");
    await page.click("dialog.loadConfirm [data-cancel]");
    await expect.poll(() => page.evaluate(() => window.location.search)).toBe("");
    expect(await page.locator("#projectName").inputValue()).toBe("Untouched Studio Session");

    await page.goto(`${synthUrl}/?open=copper-tape-echo`);
    await page.locator("dialog.loadConfirm[open]").waitFor();
    expect(await page.locator("#loadSummary").textContent()).toContain("Copper Tape Echo");
    await page.click("dialog.loadConfirm [data-apply]");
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

test("signs in via OIDC PKCE on Marketplace, publishes private then shared effect, stars, and deletes", async () => {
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

    await anon.page.goto(`${marketUrl}${itemPath}`);
    await anon.page.locator(".mkEmptyState").waitFor();

    await page.getByLabel("Item visibility").selectOption("public");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.getByText("Saved changes.").waitFor();
    await expect.poll(() => page.locator(".mkPrivatePill").count()).toBe(0);

    const starBtn = page.locator(".mkDetailHero .mkStarBtn");
    await starBtn.click();
    await expect.poll(() => starBtn.textContent()).toContain("(1)");

    await anon.page.goto(`${marketUrl}${itemPath}`);
    await anon.page.getByRole("heading", { name: "Velvet Echo" }).waitFor();

    await page.getByRole("button", { name: "Delete item" }).click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  } finally {
    await anon.context.close();
    await context.close();
  }
});

test("preserves synth project across PKCE sign-in, loads Send A effect, and saves/deletes cloud item", async () => {
  const { context, page } = await createConfiguredContext();
  try {
    await page.goto(synthUrl);
    await page.locator("#projectName").fill("Cloud Session");
    await page.locator("#projectName").press("Tab");

    await page.click('[data-do="signIn"]');
    await page.locator(".authHandle", { hasText: "@studio_maker" }).waitFor();
    expect(await page.locator("#projectName").inputValue()).toBe("Cloud Session");

    await page.click('[data-do="loadFx:A"]');
    const desk = page.locator("dialog.fileDesk[open]");
    await desk.waitFor();
    await desk.getByRole("searchbox").fill("Cathedral Hall");
    await desk.getByRole("button", { name: "Cathedral Hall", exact: true }).click();
    await page.click("dialog.loadConfirm [data-apply]");
    await expect.poll(() => desk.count()).toBe(0);

    await page.click("[data-do=files]");
    await desk.waitFor();
    await desk.locator("[data-f=save]").click();
    await desk.locator('[data-f="type:fx"]').click();
    await desk.locator("#fileName").fill("Studio Send Hall");
    await desk.locator("#cloudSummary").fill("Saved from Voltaflora file desk");
    await desk.locator("#cloudVisibility").selectOption("public");
    await desk.locator("[data-f=cloudSave]").click();
    await expect
      .poll(() => desk.locator(".fileStatus").textContent())
      .toContain("Published to Marketplace:");
    await expect
      .poll(() => desk.locator(".cloudOwnedRow b", { hasText: "Studio Send Hall" }).count())
      .toBe(1);

    await desk.locator('[data-f^="cloudDel:"]').first().click();
    await expect.poll(() => desk.locator(".fileStatus").textContent()).toBe("Deleted cloud item.");
  } finally {
    await context.close();
  }
});

test.runIf(process.env.VF_STAGE === "release")(
  "emits single index-*.js and index-*.css assets for both synth and marketplace sites",
  async () => {
    for (const dir of ["dist", "dist-market"]) {
      const assets = await readdir(resolve(here, `../../${dir}/assets`));
      expect(assets.filter((f) => /^index-.*\.js$/.test(f))).toHaveLength(1);
      expect(assets.filter((f) => /^index-.*\.css$/.test(f))).toHaveLength(1);
    }
    const marketRoot = await readdir(resolve(here, "../../dist-market"));
    expect(marketRoot).toContain("index.html");
  }
);
