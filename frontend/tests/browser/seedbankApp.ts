import { afterAll, afterEach, beforeAll, expect } from "vitest";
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

// Importing this file starts the app and a catalog of its own for that test file.
export let catalog: CatalogTestServer;
let appServer: ViteDevServer | PreviewServer;
let browser: Browser;
export let appUrl: string;
export let marketUrl: string;

const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";
const errors: string[] = [];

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

export async function createConfiguredContext(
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
