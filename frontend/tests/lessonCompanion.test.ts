import { describe, expect, it } from "vitest";
import {
  buildPathielEmbedUrl,
  buildPathielFullUrl,
  resolvePathielOrigin,
} from "../src/components/lessonCompanionState";
import { resolveStudioTarget } from "../src/help/spotlightTargets";

const TARGET_CASES: [string, Record<string, unknown>][] = [
  ["roll", { selector: ".piano", view: "seq-roll" }],
  ["piano-roll", { selector: ".piano", view: "seq-roll" }],
  ["save-menu", { selector: ".projMenuBtn", view: "keep" }],
  [
    "pin-version",
    { selector: '[data-help-id="pin-version"]', openBeforeSelector: ".projMenuBtn", view: "keep" },
  ],
  [
    "share",
    { selector: '[data-help-id="share-export"]', openBeforeSelector: ".projMenuBtn", view: "keep" },
  ],
  ["load-patch", { selector: '[data-do="loadMain"]', view: "rack-main", unfold: "main" }],
  ["add-module", { selector: '[data-do="add:main"]', view: "rack-main", unfold: "main" }],
  ["add-instrument", { selector: '[data-do="addInst"]', view: "rack-main", unfold: "main" }],
  [
    "pad-load-patch",
    { selector: ".padLine.current .padLoad, .padLoad", view: "rack-drums", unfold: "main" },
  ],
  ["pad-load-patch:2", { selector: '[data-do="loadPad:1"]', view: "rack-drums", unfold: "main" }],
  ["ab-copy", { selector: '[data-do="cloneBank"]', view: "rack-main", variations: true }],
  ["mixer-sends", { selector: '[data-zone="mix"] .sendBank', view: "rack-main", unfold: "mix" }],
  [
    "voices",
    { selector: '[data-zone="main"] [data-do="voice"]', view: "rack-main", unfold: "main" },
  ],
  ["module:env", { selector: 'article[data-id="env"]', view: "rack-main", unfold: "main" }],
  [
    "knob:filter.Cutoff",
    { selector: '[data-knob="filter.Cutoff"]', view: "rack-main", unfold: "main" },
  ],
  [
    "knob:strips.MainSendA",
    { selector: '[data-knob="strips.MainSendA"]', view: "rack-main", unfold: "mix" },
  ],
  [
    "module-type:filter",
    {
      selector: '[data-zone="main"] article[data-type="filter"]',
      fallbackSelector: '[data-do="add:main"]',
      view: "rack-main",
      unfold: "main",
    },
  ],
  [
    "knob-type:filter.Cutoff",
    {
      selector: '[data-zone="main"] article[data-type="filter"] [data-knob$=".Cutoff"]',
      fallbackSelector: '[data-do="add:main"]',
      view: "rack-main",
      unfold: "main",
    },
  ],
];

describe("lessonSpotlight target resolution", () => {
  it("resolves named studio controls, pads, modules, and knobs", () => {
    for (const [target, expected] of TARGET_CASES) {
      expect(resolveStudioTarget(target), target).toMatchObject(expected);
    }
  });

  it("rejects empty, unknown, or unsafe dynamic target strings", () => {
    expect(resolveStudioTarget("")).toBeNull();
    expect(resolveStudioTarget("nonexistent-target")).toBeNull();
    expect(resolveStudioTarget('module:foo"]')).toBeNull();
    expect(resolveStudioTarget("knob:bad selector!")).toBeNull();
    expect(resolveStudioTarget("pad-load-patch:0")).toBeNull();
    expect(resolveStudioTarget("pad-load-patch:17")).toBeNull();
    expect(resolveStudioTarget("module-type:bad selector")).toBeNull();
    expect(resolveStudioTarget("knob-type:filter")).toBeNull();
  });
});

describe("LessonCompanionDrawer URL and origin helpers", () => {
  it("accepts only ahara.io HTTPS or loopback origins", () => {
    expect(resolvePathielOrigin()).toBe("https://pathiel.ahara.io");
    expect(resolvePathielOrigin("https://pathiel.ahara.io/extra")).toBe("https://pathiel.ahara.io");
    expect(resolvePathielOrigin("http://127.0.0.1:4173")).toBe("http://127.0.0.1:4173");
    expect(resolvePathielOrigin("http://localhost:5173")).toBe("http://localhost:5173");
    expect(resolvePathielOrigin("https://evil.example.com")).toBe("https://pathiel.ahara.io");
    expect(resolvePathielOrigin("javascript:alert(1)")).toBe("https://pathiel.ahara.io");
  });

  it("builds dark embed and full Pathiel URLs preserving lesson coordinates", () => {
    const state = {
      id: "synth:mlu-start-your-song",
      topic: "synth:intro-first-sound",
      section: "route",
      path: "synth:intro-path",
      origin: "https://pathiel.ahara.io",
    };
    expect(buildPathielEmbedUrl(state)).toBe(
      "https://pathiel.ahara.io/embed/lesson/synth%3Amlu-start-your-song?theme=dark&topic=synth%3Aintro-first-sound&section=route&path=synth%3Aintro-path"
    );
    expect(buildPathielFullUrl(state)).toBe(
      "https://pathiel.ahara.io/knowledge/synth%3Amlu-start-your-song?topic=synth%3Aintro-first-sound&section=route&path=synth%3Aintro-path"
    );
  });
});
