import { driver, type Driver } from "driver.js";
import "driver.js/dist/driver.css";
import { dlg } from "../editor/dom";
import { draw } from "../editor/draw";
import { foot } from "../editor/scratchpad";
import { folded } from "../editor/selection";
import { studioState } from "../editor/state";
import {
  ALLOWED_POPOVERS,
  applyStopView,
  resolveVisibleTarget,
  scrollIntoMain,
} from "./orientation";
import { resolveStudioTarget, type SpotlightSpec } from "./spotlightTargets";

const PANEL_ZONES = new Set(["notes", "sends", "mix"]);

let activeSpotlight: Driver | null = null;
let detachListeners: (() => void) | null = null;
let pendingFrame = 0;

export function dismissStudioSpotlight(): void {
  if (pendingFrame) {
    cancelAnimationFrame(pendingFrame);
    pendingFrame = 0;
  }
  detachListeners?.();
  detachListeners = null;
  const current = activeSpotlight;
  activeSpotlight = null;
  current?.destroy();
}

function unfoldZone(zone: string | undefined): boolean {
  const curFolded = folded as Set<string>;
  if (!zone) return false;
  let changed = false;
  if (PANEL_ZONES.has(zone) && !studioState.showPanels) {
    studioState.showPanels = true;
    changed = true;
  }
  if (curFolded.has(zone)) {
    curFolded.delete(zone);
    changed = true;
  }
  return changed;
}

function prepareSpotlightView(spec: SpotlightSpec): void {
  const unfoldedMain = unfoldZone(spec.unfold);
  const unfoldedDrums = spec.view === "rack-drums" && unfoldZone("main");
  const viewChanged = applyStopView(spec);
  if (unfoldedMain || unfoldedDrums || viewChanged) draw();

  if (spec.variations) document.querySelector("#tracks")?.classList.add("revealed");
  if (spec.scratchpad && !studioState.scratch) {
    studioState.scratch = true;
    foot();
  }
}

function showSpotlightOn(element: HTMLElement, spec: SpotlightSpec, label?: string): void {
  scrollIntoMain(element);
  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const cleanup = () => {
    detachListeners?.();
    detachListeners = null;
  };

  const spot = driver({
    animate: !reducedMotion && !navigator.webdriver,
    duration: 180,
    overlayOpacity: 0.45,
    overlayClickBehavior: "close",
    allowClose: true,
    stagePadding: 6,
    stageRadius: 8,
    popoverClass: "voltaflora-tour voltaflora-spotlight",
    disableActiveInteraction: false,
    showButtons: ["close"],
    onHighlighted: () => takeFocus(),
    onDestroyed: () => {
      if (activeSpotlight === spot) activeSpotlight = null;
      cleanup();
    },
  });

  const takeFocus = () => {
    window.focus();
    const popover = spot.getState("popover") as { closeButton?: HTMLElement } | undefined;
    popover?.closeButton?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") dismissStudioSpotlight();
  };
  const onElementInteract = () => {
    window.setTimeout(dismissStudioSpotlight, 0);
  };
  window.addEventListener("keydown", onKeyDown, true);
  element.addEventListener("pointerdown", onElementInteract, true);
  detachListeners = () => {
    window.removeEventListener("keydown", onKeyDown, true);
    element.removeEventListener("pointerdown", onElementInteract, true);
  };

  activeSpotlight = spot;
  spot.highlight({
    element,
    disableActiveInteraction: false,
    allowedElements: ALLOWED_POPOVERS,
    popover: {
      title: label?.trim() || spec.title,
      description: spec.text,
      side: spec.side,
      align: "start",
    },
  });
  // The cue was clicked inside the lesson iframe, which still holds the keyboard. onHighlighted
  // runs a frame later, so an Escape pressed before then would go to the iframe.
  takeFocus();
}

/**
 * Switches view if needed and shows a non-blocking Driver.js spotlight on a studio control.
 * Dismisses automatically on click, interaction, or Escape while leaving the new view open.
 */
export function spotlightStudioTarget(rawTarget: string, label?: string): boolean {
  const spec = resolveStudioTarget(rawTarget);
  if (!spec) return false;

  dismissStudioSpotlight();
  if (dlg.open) dlg.close();
  prepareSpotlightView(spec);

  if (spec.openBeforeSelector && !document.querySelector(spec.selector)) {
    const trigger = document.querySelector<HTMLElement>(spec.openBeforeSelector);
    if (trigger) {
      trigger.click();
      pendingFrame = requestAnimationFrame(() => {
        pendingFrame = 0;
        const nextEl = resolveVisibleTarget(spec.selector);
        showSpotlightOn(nextEl, spec, label);
      });
      return true;
    }
  }

  const hasPrimary = Boolean(document.querySelector(spec.selector));
  if (!hasPrimary && spec.fallbackSelector) {
    const fallbackEl = resolveVisibleTarget(spec.fallbackSelector);
    showSpotlightOn(
      fallbackEl,
      { ...spec, text: spec.fallbackText ?? spec.text, side: "bottom" },
      label
    );
    return true;
  }

  const element = resolveVisibleTarget(spec.selector);
  showSpotlightOn(element, spec, label);
  return true;
}
