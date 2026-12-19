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

async function openDiagnosticPage(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("voltaflora-orientation-1", "done");
    const native = AudioWorkletNode;
    window.AudioWorkletNode = class extends native {
      constructor(...args: ConstructorParameters<typeof native>) {
        super(...args);
        if (args[1] === "voltaflora") {
          (window as unknown as { __vfNode?: AudioWorkletNode }).__vfNode = this;
        }
      }
    };
  });
  await page.goto(url);
  return page;
}

const PASTED_PROJECT = `Voltaflora project 1 "Pasted Full Song"
Master volume 0.6

Patch "Pasted Synth"
Voices 1
Add osc as lead
Add vca as amp
Set amp.Level to 0.4
Connect lead.Out to amp.In
Connect amp.Out to instrument

Sketch "Pasted Sequence"
Bars 4
Meter 4/4
Tempo 128
Playback clip
Play C3 at 0 for 4 velocity 0.8
Pad 1 plays kick on 1/16
Hits 1 at 0 4 8 12
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16

Kit "Pasted Kit"

Pad 1 {"name":"Kick","level":1,"pan":0,"gate":100,"choke":0}
Add kick as body
Connect note.Trigger to body.Trigger
Connect note.Pitch to body.Pitch
Connect note.Velocity to body.Velocity
Connect body.Out to instrument

Kit bus "Pasted Bus"
Connect kit.Pair to instrument
`;

test("pasting a project from the Rack tab defaults to Load project and surfaces audioprocessor error diagnostics", async () => {
  const page = await openDiagnosticPage();
  try {
    await page.click("[data-do=files]");
    await page.click("[data-f=paste]");
    await page.fill(".fileDesk textarea", PASTED_PROJECT);
    await page.click("[data-f=review]");

    await page.waitForSelector(".loadConfirm[open]");
    expect(await page.locator("#loadHeading").textContent()).toBe("Load project?");

    await page.locator(".loadConfirm .fileKinds button", { hasText: "Patch" }).click();
    expect(await page.locator("#loadHeading").textContent()).toBe("Load patch?");
    expect(await page.locator("#loadSummary p").textContent()).toContain(
      "Imports only the patch from this project; choose Project above to load its full sequence and drum kit."
    );

    await page.locator(".loadConfirm .fileKinds button", { hasText: "Project" }).click();
    await page.click(".loadConfirm [data-apply]");
    expect(await page.locator("#projectName").inputValue()).toBe("Pasted Full Song");
    expect(await page.locator("#bpm").inputValue()).toBe("128");

    await page.click("[data-do=play]");
    await page.waitForFunction(() =>
      Boolean((window as unknown as { __vfNode?: AudioWorkletNode }).__vfNode)
    );

    await page.evaluate(() => {
      const node = (window as unknown as { __vfNode?: AudioWorkletNode }).__vfNode!;
      node.dispatchEvent(new Event("processorerror"));
    });

    expect(await page.locator("#cpuLoad").textContent()).toBe("ERR");
    const cpuButton = page.locator("#cpuLoad").locator("..");
    expect(await cpuButton.evaluate((el) => el.classList.contains("overload"))).toBe(true);
    expect(await cpuButton.locator("span").textContent()).toBe("AUDIO ERR");
    expect(await page.locator("#toast").textContent()).toContain("Audio processor crashed");
  } finally {
    await page.close();
  }
});
