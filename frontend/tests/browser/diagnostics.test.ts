import { readFile } from "node:fs/promises";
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

async function importProject(page: Page) {
  await page.click("[data-do=files]");
  await page.locator(".mkStudioToolbar").getByRole("button", { name: "Import…" }).click();
  const imp = page.getByRole("dialog", { name: "Import soundware or project" });
  await imp.locator("textarea").fill(PASTED_PROJECT);
  await imp.locator(".mkDocPreview").waitFor();
  await imp.getByRole("button", { name: "Open as New Project" }).click();
  await expect.poll(() => page.locator("#projectName").inputValue()).toBe("Pasted Full Song");
  expect(await page.locator("#bpm").inputValue()).toBe("128");
}

test.each([
  { action: "MP3 audio", extension: "mp3" },
  { action: "WAV audio", extension: "wav" },
])("My Studio exports stereo .$extension before playback", async ({ action, extension }) => {
  const page = await openDiagnosticPage();
  try {
    await importProject(page);
    await page.locator(".projMenuBtn").click();
    await page.getByRole("menuitem", { name: "Share or export…" }).click();
    const pending = page.waitForEvent("download");
    await page.getByRole("button", { name: action }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe(`Pasted Full Song.${extension}`);
    const bytes = await readFile(await download.path());
    if (extension === "mp3") {
      // MPEG-1 Layer III frame header, excluding the CRC protection bit.
      expect(bytes.readUInt16BE(0) & 0xfffe).toBe(0xfffa);
    } else {
      expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
    }
    const audio = await page.evaluate(async (base64) => {
      const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const decoded = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(data.buffer);
      return {
        channels: decoded.numberOfChannels,
        duration: decoded.duration,
        audible: decoded.getChannelData(0).some((s) => Math.abs(s) > 0.01),
      };
    }, bytes.toString("base64"));
    expect(audio.channels).toBe(2);
    expect(audio.audible).toBe(true);
    // Four bars at 128 BPM, allowing for MP3 encoder delay and padding.
    expect(Math.abs(audio.duration - 7.5)).toBeLessThan(0.1);
  } finally {
    await page.close();
  }
});

test("importing a pasted project previews live content, opens as a new project, and surfaces audioprocessor error diagnostics", async () => {
  const page = await openDiagnosticPage();
  try {
    await importProject(page);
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
