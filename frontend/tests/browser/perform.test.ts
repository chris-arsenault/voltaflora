import { readFile } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { chromium, firefox, webkit, type Browser, type Page } from "playwright";
import { createServer, preview, type PreviewServer, type ViteDevServer } from "vite";
import { startCatalogTestServer, type CatalogTestServer } from "./catalogTestServer";

type WorkletLogEntry = {
  swap?: { scope?: string; quantize?: string; fade?: number };
  ramps?: unknown[];
  musical?: Array<{
    kind?: string;
    bpm?: number;
    key?: { root: number; scale: string } | null;
    instrument?: number;
    quantize?: string;
  }>;
  changes?: Array<[number, string, string, ...unknown[]]>;
};

let catalog: CatalogTestServer;
let server: ViteDevServer | PreviewServer;
let browser: Browser;
let url: string;
const errors: string[] = [];

const PURE_PATCH_TEXT = [
  'Voltaflora patch 1 "Imported Sine"',
  "Add osc",
  "Add vca",
  "Connect note.Pitch to osc.Pitch",
  "Connect note.Gate to vca.CV",
  "Connect osc.Out to vca.In",
  "Connect vca.Out to instrument",
].join("\n");

const engines = { chromium, firefox, webkit };
const engine = process.env.BROWSER || "chromium";

beforeAll(async () => {
  catalog = await startCatalogTestServer();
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
  await catalog?.stop();
});

afterEach(() => {
  expect(errors.splice(0)).toEqual([]);
});

async function openEditor(): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 } });
  page.setDefaultTimeout(20000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") console.error(msg.text());
  });
  await page.addInitScript((cfg) => {
    window.__APP_CONFIG__ = cfg;
    localStorage.setItem("voltaflora-orientation-1", "done");
    const log: WorkletLogEntry[] = [];
    const win = window as unknown as {
      __vfWorkletLog?: WorkletLogEntry[];
      __vfVoltafloraPort?: MessagePort;
    };
    win.__vfWorkletLog = log;
    const NativeNode = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends NativeNode {
      constructor(...args: ConstructorParameters<typeof NativeNode>) {
        super(...args);
        if (args[1] === "voltaflora") win.__vfVoltafloraPort = this.port;
      }
    };
    const origPost = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (msg: unknown, ...rest: unknown[]) {
      if (msg && typeof msg === "object" && !Array.isArray(msg)) {
        const rec = msg as Record<string, unknown>;
        if (rec.swap || rec.ramps || rec.musical || rec.changes) {
          log.push({
            swap: rec.swap as WorkletLogEntry["swap"],
            ramps: rec.ramps as unknown[] | undefined,
            musical: rec.musical as WorkletLogEntry["musical"],
            changes: rec.changes as WorkletLogEntry["changes"],
          });
        }
      }
      return origPost.apply(this, [msg, ...rest] as Parameters<typeof origPost>);
    };
  }, catalog.runtimeConfig(url));
  await page.goto(url);
  await page.waitForSelector("article[data-id]");
  return page;
}

async function expectVisible(page: Page, selector: string): Promise<void> {
  const loc = page.locator(selector);
  await loc.waitFor({ state: "visible" });
  expect(await loc.isVisible()).toBe(true);
}

async function readRackKnob(page: Page, knob: string): Promise<number> {
  await page.click("[data-do=Rack]");
  const loc = page.locator(`[data-knob="${knob}"]`).first();
  await loc.waitFor();
  return Number(await loc.getAttribute("aria-valuenow"));
}

async function stashSlot(page: Page, slotValue: string, benchId: string): Promise<void> {
  await page.click('[data-bench="toggle-stash"]');
  await page.selectOption('[data-bench="slot"]', slotValue);
  await page.fill('[data-bench="stash-id"]', benchId);
  await page.click('[data-bench="stash-submit"]');
}

async function exportAgentText(page: Page): Promise<string> {
  await page.click(".projMenuBtn");
  await page.getByRole("menuitem", { name: "Share or export…" }).click();
  const exportBtn = page.getByRole("button", { name: "Agent text (.txt)" });
  await exportBtn.waitFor();
  const [download] = await Promise.all([page.waitForEvent("download"), exportBtn.click()]);
  const text = await readFile((await download.path())!, "utf8");
  await page.keyboard.press("Escape");
  await exportBtn.waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  await page.locator(".mkOverlay-drawer").waitFor({ state: "detached" });
  return text;
}

async function importAgentTextAsNewProject(page: Page, text: string): Promise<void> {
  await page.click("[data-do=files]");
  const importBtn = page.getByRole("button", { name: "Import…" });
  await importBtn.waitFor();
  await importBtn.click();
  const modal = page.locator(".mkImportModal");
  await modal.waitFor();
  await modal.locator("textarea").fill(text);
  const openBtn = modal.getByRole("button", { name: "Open as New Project" });
  await openBtn.waitFor();
  await openBtn.click();
  await modal.waitFor({ state: "detached" });
  if (await page.locator(".mkOverlay-drawer").isVisible()) {
    await page.keyboard.press("Escape");
    await page.locator(".mkOverlay-drawer").waitFor({ state: "detached" });
  }
}

async function startLivePlayback(page: Page): Promise<boolean> {
  const hasAudioOutput =
    engine !== "firefox" ||
    (await page.evaluate(async () =>
      (await navigator.mediaDevices.enumerateDevices()).some((d) => d.kind === "audiooutput")
    ));
  await page.click("[data-do=play]");
  if (hasAudioOutput) {
    await page.waitForFunction(() => document.querySelector("#clock")?.textContent !== "01.01.01");
  } else {
    await page.waitForFunction(() =>
      Boolean((window as unknown as { __vfVoltafloraPort?: MessagePort }).__vfVoltafloraPort)
    );
  }
  await clearWorkletLog(page);
  return hasAudioOutput;
}

async function clearWorkletLog(page: Page): Promise<void> {
  await page.evaluate(() => {
    ((window as unknown as { __vfWorkletLog?: WorkletLogEntry[] }).__vfWorkletLog ?? []).length = 0;
  });
}

async function readWorkletLog(page: Page): Promise<WorkletLogEntry[]> {
  return page.evaluate(
    () => (window as unknown as { __vfWorkletLog?: WorkletLogEntry[] }).__vfWorkletLog ?? []
  );
}

function parseRigLine(exported: string, prefix: string): Record<string, unknown> {
  const line = exported.split("\n").find((l) => l.startsWith(prefix)) ?? "";
  return JSON.parse(line.slice(prefix.length)) as Record<string, unknown>;
}

async function authorCoreRig(page: Page, targetVca: string): Promise<void> {
  await stashSlot(page, "inst1:patch", "Stage Lead");
  await stashSlot(page, "fx:A", "Send A Dub");
  await page.click('[data-deck="new-transition"]');
  await page.fill('[data-tr-field="name"]', "Smooth");
  await page.fill('[data-tr-field="fade"]', "0.5");
  await page.selectOption('[data-tr-field="quantize"]', "bar");
  await page.fill('[data-tr-field="step-bar"]', "1");
  await page.selectOption('[data-tr-field="step-target"]', "set");
  await page.click('[data-deck="add-step"]');
  await page.click('[data-deck="save-transition"]');

  await page.click('[data-deck="new-state"]');
  await page.fill('[data-deck-field="name"]', "Opening");
  await page.selectOption('[data-deck-field="transition"]', "Smooth");
  await page.click('[data-deck="save-state"]');

  await page.click('[data-deck="new-cue"]');
  await page.fill('[data-deck-field="name"]', "Drop");
  await page.fill('[data-deck-field="tempo"]', "146");
  await page.selectOption('[data-deck-field="fxA"]', "Send A Dub");
  await page.click('[data-deck="save-cue"]');

  await page.click('[data-deck="new-layer"]');
  await page.fill('[data-deck-field="name"]', "Boost");
  await page.selectOption('[data-deck-field="knob-addr"]', "vca.Level");
  await page.fill('[data-deck-field="knob-val"]', targetVca);
  await page.click('[data-deck="add-knob"]');
  await page.click('[data-deck="save-layer"]');
}

test("Perform tab: Bench stash, Transitions/States/Cues/Layers live triggers, Layer restore, Undo/Redo, and Agent text round-trip", async () => {
  const page = await openEditor();
  try {
    const initialVca = await readRackKnob(page, "vca.Level");
    const targetVca = initialVca > 0.8 ? "0.25" : "0.95";
    await page.click("[data-do=Perform]");
    await expectVisible(page, ".performView");
    await authorCoreRig(page, targetVca);

    await page.click('[data-deck="trigger-state"][data-name="Opening"]');
    expect(await page.locator("[data-perf-active-state]").textContent()).toBe("Opening");
    const prevBpm = await page.locator("#bpm").inputValue();
    await page.click('[data-deck="trigger-cue"][data-name="Drop"]');
    expect(await page.locator("#bpm").inputValue()).toBe("146");

    await page.click("[data-do=undo]");
    expect(await page.locator("#bpm").inputValue()).toBe(prevBpm);
    await page.click("[data-do=redo]");
    expect(await page.locator("#bpm").inputValue()).toBe("146");

    await page.click('[data-deck="trigger-layer"][data-name="Boost"]');
    expect(await page.locator("[data-perf-active-layers]").textContent()).toContain("Boost");
    expect(await readRackKnob(page, "vca.Level")).toBeCloseTo(Number(targetVca), 2);
    await page.click("[data-do=Perform]");
    await page.click('[data-deck="trigger-layer"][data-name="Boost"]');
    expect(await page.locator("[data-perf-active-layers]").textContent()).toBe("None");
    expect(await readRackKnob(page, "vca.Level")).toBeCloseTo(initialVca, 2);

    await page.click("[data-do=Perform]");
    const exported = await exportAgentText(page);
    expect(exported).toContain('Bench patch "Stage Lead"');
    expect(exported).toContain('Transition "Smooth"');
    expect(exported).toContain('State "Opening"');
    expect(exported).toContain('Cue "Drop"');
    expect(exported).toContain('Layer "Boost"');

    await importAgentTextAsNewProject(page, exported);
    await page.click("[data-do=Perform]");
    await expectVisible(page, '[data-bench-card="patch"][data-bench-id="Stage Lead"]');
    await expectVisible(page, '[data-pad-kind="layer"][data-pad-name="Boost"]');
    await page.click('[data-bench="swap"][data-kind="patch"][data-id="Stage Lead"]');
  } finally {
    await page.close();
  }
});

test("Perform tab live playback: quantized swap, knob ramp, and staggered multi-bar step on 1-bar loop", async () => {
  const page = await openEditor();
  try {
    const initialVca = await readRackKnob(page, "vca.Level");
    const targetVca = initialVca > 0.8 ? "0.2" : "0.92";
    await page.locator("#bpm").fill("240");
    await page.locator("#bpm").press("Tab");

    await page.click("[data-do=Perform]");
    await stashSlot(page, "fx:A", "Live Dub");

    await page.click('[data-deck="new-transition"]');
    await page.fill('[data-tr-field="name"]', "Staged1Bar");
    await page.fill('[data-tr-field="fade"]', "0.2");
    await page.selectOption('[data-tr-field="quantize"]', "bar");
    await page.fill('[data-tr-field="step-bar"]', "1");
    await page.selectOption('[data-tr-field="step-target"]', "set");
    await page.click('[data-deck="add-step"]');
    await page.click('[data-deck="save-transition"]');

    await page.click('[data-deck="new-cue"]');
    await page.fill('[data-deck-field="name"]', "LiveRise");
    await page.selectOption('[data-deck-field="transition"]', "Staged1Bar");
    await page.selectOption('[data-deck-field="fxA"]', "Live Dub");
    await page.selectOption('[data-deck-field="knob-addr"]', "vca.Level");
    await page.fill('[data-deck-field="knob-val"]', targetVca);
    await page.click('[data-deck="add-knob"]');
    await page.click('[data-deck="save-cue"]');

    const hasAudioOutput = await startLivePlayback(page);

    await page.click('[data-deck="trigger-cue"][data-name="LiveRise"]');
    if (!hasAudioOutput) {
      await page.evaluate(() => {
        const port = (window as unknown as { __vfVoltafloraPort?: MessagePort }).__vfVoltafloraPort;
        const emit = (phase: number, bar: number) =>
          port?.onmessage?.({
            data: [phase, {}, {}, {}, {}, bar, [], [], {}, {}, null, null, {}, { live: true }],
          } as MessageEvent);
        emit(0.9, 0);
        emit(0.05, 0);
      });
    }
    await page.waitForFunction(() => {
      const log = (window as unknown as { __vfWorkletLog?: WorkletLogEntry[] }).__vfWorkletLog;
      return Boolean(log?.some((e) => e.ramps && e.ramps.length > 0));
    });
    const log = await readWorkletLog(page);
    expect(log.some((e) => e.swap?.scope === "fxA" && e.swap?.quantize === "bar")).toBe(true);
    expect(log.some((e) => e.ramps && e.ramps.length > 0)).toBe(true);
    expect(log.some((e) => e.changes?.some((c) => c[1] === "field" && c[2] === "notes"))).toBe(
      false
    );
    await page.click("[data-do=stop]");
    expect(await readRackKnob(page, "vca.Level")).toBeCloseTo(Number(targetVca), 2);
  } finally {
    await page.close();
  }
});

test("Perform tab: multi-instrument pure patch stash/import, state edit preserves hidden fields, and validation guards", async () => {
  const page = await openEditor();
  try {
    await page.click('[data-do="addInst"]');
    await page.click("[data-do=Perform]");
    await stashSlot(page, "inst1:patch", "Pure Inst1");

    await page.click('[data-bench="toggle-import"]');
    await page.fill('[data-bench="import-text"]', PURE_PATCH_TEXT);
    await page.click('[data-bench="import-submit"]');
    await expectVisible(page, '[data-bench-card="patch"][data-bench-id="Imported Sine"]');
    await page.selectOption(
      '[data-bench="target"][data-kind="patch"][data-id="Imported Sine"]',
      "inst2"
    );
    await page.click('[data-bench="swap"][data-kind="patch"][data-id="Imported Sine"]');

    await page.click('[data-deck="new-transition"]');
    await page.fill('[data-tr-field="name"]', "RefTr");
    await page.click('[data-deck="save-transition"]');

    await page.click('[data-deck="new-state"]');
    await page.fill('[data-deck-field="name"]', "$base");
    await page.click('[data-deck="save-state"]');
    expect(await page.locator("#toast").textContent()).toContain("reserved");
    expect(await page.locator('[data-pad-kind="state"][data-pad-name="$base"]').count()).toBe(1);

    await page.fill('[data-deck-field="name"]', "MultiScene");
    await page.selectOption('[data-deck-field="transition"]', "RefTr");
    await page.click('[data-deck="save-state"]');

    await page.click('[data-deck="edit-state"][data-name="MultiScene"]');
    await page.fill('[data-deck-field="tempo"]', "132");
    await page.click('[data-deck="save-state"]');

    await page.click('[data-bench="delete"][data-kind="patch"][data-id="Imported Sine"]');
    await expectVisible(page, '[data-bench-card="patch"][data-bench-id="Imported Sine"]');
    await page.click('[data-deck="del-transition"][data-name="RefTr"]');
    await expectVisible(page, '[data-tr-name="RefTr"]');

    await page.click('[data-deck="new-cue"]');
    await page.fill('[data-deck-field="name"]', "__proto__");
    await page.click('[data-deck="save-cue"]');
    expect(await page.locator("#toast").textContent()).toContain("Invalid");

    const exported = await exportAgentText(page);
    const pureBlock = exported.split('Bench patch "Pure Inst1"')[1]?.split("\n\n")[0] ?? "";
    const impBlock = exported.split('Bench patch "Imported Sine"')[1]?.split("\n\n")[0] ?? "";
    expect(pureBlock).not.toMatch(/\b(?:strips|summer|master|Inst2|Send A)\b/);
    expect(impBlock).not.toMatch(/\b(?:strips|summer|master|Send A)\b/);
    const parsedState = parseRigLine(exported, 'State "MultiScene" ');
    expect(parsedState.tempo).toBe(132);
    expect((parsedState.inst as Record<string, { notes?: string }>)["1"]?.notes).toBe("$base");
    expect((parsedState.inst as Record<string, { patch?: string }>)["2"]?.patch).toBe(
      "Imported Sine"
    );
    expect((parsedState.drums as { kit?: string }).kit).toBe("$base");
    expect("loop" in parsedState).toBe(true);
  } finally {
    await page.close();
  }
});

test("Perform tab key controls: Layer key shift, pad tags, persistence, state capture, and AudioWorklet key sync", async () => {
  const page = await openEditor();
  try {
    await page.click("[data-do=Perform]");
    await expectVisible(page, ".performView");

    await page.click('[data-deck="new-transition"]');
    expect(await page.locator('[data-tr-field="step-target"] option[value="key"]').count()).toBe(1);
    await page.click('[data-deck="close-form"]');

    await page.click('[data-deck="new-cue"]');
    await page.fill('[data-deck-field="name"]', "ResetKey");
    expect(await page.locator('[data-deck-field="keyScale"]').isDisabled()).toBe(true);
    await page.selectOption('[data-deck-field="keyRoot"]', "$reset");
    expect(await page.locator('[data-deck-field="keyScale"]').isDisabled()).toBe(true);
    await page.click('[data-deck="save-cue"]');
    const resetCard = page.locator('[data-pad-kind="cue"][data-pad-name="ResetKey"]');
    expect(await resetCard.textContent()).toContain("Key: reset");

    await page.click('[data-deck="new-layer"]');
    await page.fill('[data-deck-field="name"]', "PhrygianShift");
    await page.selectOption('[data-deck-field="keyRoot"]', "2");
    expect(await page.locator('[data-deck-field="keyScale"]').isDisabled()).toBe(false);
    await page.selectOption('[data-deck-field="keyScale"]', "Phrygian");
    await page.click('[data-deck="save-layer"]');
    const layerCard = page.locator('[data-pad-kind="layer"][data-pad-name="PhrygianShift"]');
    expect(await layerCard.textContent()).toContain("D Phrygian");

    const exported = await exportAgentText(page);
    expect(parseRigLine(exported, 'Layer "PhrygianShift" ')).toMatchObject({
      key: { root: 2, scale: "Phrygian" },
    });
    expect(parseRigLine(exported, 'Cue "ResetKey" ')).toMatchObject({ key: null });

    await startLivePlayback(page);
    await page.click('[data-deck="trigger-layer"][data-name="PhrygianShift"]');
    const onMusical = (await readWorkletLog(page)).flatMap((e) => e.musical ?? []);
    expect(onMusical).toContainEqual(
      expect.objectContaining({ kind: "key", key: { root: 2, scale: "Phrygian" } })
    );

    await page.click('[data-deck="new-state"]');
    await page.fill('[data-deck-field="name"]', "CapturedKey");
    await page.click('[data-deck="save-state"]');
    const capturedCard = page.locator('[data-pad-kind="state"][data-pad-name="CapturedKey"]');
    expect(await capturedCard.textContent()).toContain("D Phrygian");

    await clearWorkletLog(page);
    await page.click('[data-deck="trigger-layer"][data-name="PhrygianShift"]');
    const offMusical = (await readWorkletLog(page)).flatMap((e) => e.musical ?? []);
    expect(offMusical).toContainEqual(expect.objectContaining({ kind: "key", key: null }));
    await page.click("[data-do=stop]");
  } finally {
    await page.close();
  }
});
