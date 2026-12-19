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

async function openPage(targetUrl = url): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("voltaflora-orientation-1", "done");
    (window as unknown as { __copiedUrl?: string }).__copiedUrl = "";
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as unknown as { __copiedUrl?: string }).__copiedUrl = text;
        },
      },
    });
  });
  await page.goto(targetUrl);
  return page;
}

async function readCopied(page: Page): Promise<string> {
  return page.evaluate(() => (window as unknown as { __copiedUrl?: string }).__copiedUrl ?? "");
}

test("copy project and patch share links, preserve local autosave on cancel, and apply on confirm", async () => {
  const author = await openPage();
  const recipient = await openPage();
  try {
    await author.locator("#projectName").fill("Shared Sunset");
    await author.locator("#projectName").press("Tab");
    await author.locator("#bpm").fill("144");
    await author.locator("#bpm").press("Tab");
    await author.click("[data-do=share]");
    await author.waitForFunction(() =>
      ((window as unknown as { __copiedUrl?: string }).__copiedUrl ?? "").includes("#v1.")
    );
    const projectUrl = await readCopied(author);
    expect(projectUrl.startsWith(url + "#v1.")).toBe(true);
    expect(await author.locator("#toast").textContent()).toContain("Project link copied");

    await author.click("[data-do=files]");
    await author.click("[data-f=save]");
    await author.click('[data-f="type:patch"]');
    await author.locator("#fileName").fill("Sunset Lead");
    await author.click("[data-f=link]");
    await author.waitForFunction(() =>
      document.querySelector(".fileStatus")?.textContent?.includes("Patch link copied")
    );
    const patchUrl = await readCopied(author);
    expect(patchUrl.startsWith(url + "#v1.")).toBe(true);
    expect(patchUrl.length).toBeLessThan(projectUrl.length);

    await recipient.locator("#projectName").fill("My Local Sketch");
    await recipient.locator("#projectName").press("Tab");
    await recipient.waitForFunction(
      () =>
        JSON.parse(localStorage.getItem("voltaflora-scratch-1") || "{}").name === "My Local Sketch"
    );

    await recipient.goto(projectUrl);
    await recipient.waitForSelector(".loadConfirm[open]");
    expect(await recipient.locator(".loadSource strong").textContent()).toBe("Shared Sunset");
    await recipient.click("[data-cancel]");
    await recipient.locator(".loadConfirm").waitFor({ state: "detached" });
    expect(recipient.url()).not.toContain("#v1.");
    expect(await recipient.locator("#projectName").inputValue()).toBe("My Local Sketch");
    expect(
      await recipient.evaluate(
        () => JSON.parse(localStorage.getItem("voltaflora-scratch-1") || "{}").name
      )
    ).toBe("My Local Sketch");

    await recipient.goto(projectUrl);
    await recipient.waitForSelector(".loadConfirm[open] [data-apply]");
    await recipient.click("[data-apply]");
    expect(recipient.url()).not.toContain("#v1.");
    expect(await recipient.locator("#projectName").inputValue()).toBe("Shared Sunset");
    expect(await recipient.locator("#bpm").inputValue()).toBe("144");

    await recipient.goto(patchUrl);
    await recipient.waitForSelector(".loadConfirm[open] [data-apply]");
    expect(await recipient.locator(".loadSource strong").textContent()).toBe("Sunset Lead");
    await recipient.click("[data-apply]");
    expect(await recipient.locator("#projectName").inputValue()).toBe("Shared Sunset");
    expect(await recipient.locator("#bpm").inputValue()).toBe("144");
  } finally {
    await author.close();
    await recipient.close();
  }
});
