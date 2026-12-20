import { describe, expect, it } from "vitest";
import {
  buildPathielEmbedUrl,
  buildPathielFullUrl,
  resolvePathielOrigin,
} from "../src/components/lessonCompanionState";
import { resolveStudioTarget } from "../src/help/spotlightTargets";

describe("lessonSpotlight target resolution", () => {
  it("resolves tour stops, friendly aliases, and dynamic module/knob selectors", () => {
    expect(resolveStudioTarget("roll")).toMatchObject({
      selector: ".piano",
      view: "seq-roll",
    });
    expect(resolveStudioTarget("piano-roll")).toMatchObject({
      selector: ".piano",
      view: "seq-roll",
    });
    expect(resolveStudioTarget("save-menu")).toMatchObject({
      selector: ".projMenuBtn",
      view: "keep",
    });
    expect(resolveStudioTarget("pin-version")).toMatchObject({
      selector: ".projMenuBtn",
      view: "keep",
    });
    expect(resolveStudioTarget("module:env")).toMatchObject({
      selector: 'article[data-id="env"]',
      view: "rack-main",
      unfold: "main",
    });
    expect(resolveStudioTarget("knob:filter.Cutoff")).toMatchObject({
      selector: '[data-knob="filter.Cutoff"]',
      view: "rack-main",
      unfold: "main",
    });
  });

  it("rejects empty, unknown, or unsafe dynamic target strings", () => {
    expect(resolveStudioTarget("")).toBeNull();
    expect(resolveStudioTarget("nonexistent-target")).toBeNull();
    expect(resolveStudioTarget('module:foo"]')).toBeNull();
    expect(resolveStudioTarget("knob:bad selector!")).toBeNull();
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
