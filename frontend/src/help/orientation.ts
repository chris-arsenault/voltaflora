import { driver, type DriveStep, type Driver, type PopoverDOM } from "driver.js";
import "driver.js/dist/driver.css";
import type { Focus } from "../audio/protocol";
import { $, dlg, main } from "../editor/dom";
import { draw } from "../editor/draw";
import { foot } from "../editor/scratchpad";
import { folded } from "../editor/selection";
import { studioState } from "../editor/state";
import { renderControls } from "../editor/transport";
import { hasLocalMix } from "../library/sketch";
import { currentDeskPage, setDeskPage } from "../views/desk";
import { markOrientationSeen, openHelp, registerTourRunner } from "./helpStore";
import { TOUR_STOPS, type TourStop } from "./stops";
import { DEFAULT_TOPIC } from "./topics";

export const ALLOWED_POPOVERS = ["#controlHint", "#cableMenu", ".swingPop", ".cableHit", ".wire"];

let activeTour: Driver | null = null;

interface SavedViewState {
  tab: string;
  activeInstrument: number;
  focusPad: Focus;
  lastPad: number;
  laneSource: string;
  localMix: boolean;
  detailed: boolean;
  foldedZones: Set<string>;
  variationsOpen: boolean;
  deskPage: string;
  scratchOpen: boolean;
  transportMore: boolean;
  scrollTop: number;
  scrollLeft: number;
  priorFocus: HTMLElement | null;
}

function captureViewState(): SavedViewState {
  return {
    tab: studioState.tab,
    activeInstrument: studioState.activeInstrument,
    focusPad: studioState.focusPad,
    lastPad: studioState.lastPad,
    laneSource: studioState.laneSource,
    localMix: studioState.localMix,
    detailed: studioState.detailed,
    foldedZones: new Set(folded as Set<string>),
    variationsOpen: Boolean(document.querySelector("#tracks.revealed")),
    deskPage: currentDeskPage(),
    scratchOpen: studioState.scratch,
    transportMore: studioState.transportMore,
    scrollTop: main.scrollTop,
    scrollLeft: main.scrollLeft,
    priorFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
  };
}

export function replaceFolded(source: Iterable<string>): boolean {
  const next = new Set(source);
  const cur = folded as Set<string>;
  if (cur.size === next.size && [...cur].every((z) => next.has(z))) return false;
  cur.clear();
  for (const zone of next) cur.add(zone);
  return true;
}

function applyRackFocus(padFocus: Focus): boolean {
  if (studioState.tab === "Rack" && studioState.focusPad === padFocus) return false;
  studioState.tab = "Rack";
  studioState.focusPad = padFocus;
  studioState.localMix = padFocus !== null && hasLocalMix(studioState.g);
  return true;
}

function applySequencePage(pageName: string): boolean {
  const changed = studioState.tab !== "Composer" || currentDeskPage() !== pageName;
  studioState.tab = "Composer";
  setDeskPage(pageName);
  return changed;
}

export function applyStopView(stop: Pick<TourStop, "view">): boolean {
  switch (stop.view) {
    case "rack-main":
      return applyRackFocus(null);
    case "rack-drums":
      return applyRackFocus(Math.min(studioState.lastPad, studioState.g.drums.length - 1));
    case "seq-roll":
      return applySequencePage("Roll");
    case "seq-drums":
      return applySequencePage("Drums");
    case "seq-auto":
      return applySequencePage("Automation");
    default:
      return false;
  }
}

function syncAuxiliaryBars(stop: TourStop, initial: SavedViewState): void {
  const wantVariations = Boolean(stop.variations);
  document.querySelector("#tracks")?.classList.toggle("revealed", wantVariations);

  const narrow = window.innerWidth <= 900;
  const wantTransport = Boolean(stop.expandTransport && narrow) || initial.transportMore;
  if (studioState.transportMore !== wantTransport) {
    studioState.transportMore = wantTransport;
    renderControls();
  }

  const wantScratch = Boolean(stop.scratchpad) || initial.scratchOpen;
  if (studioState.scratch !== wantScratch) {
    studioState.scratch = wantScratch;
    foot();
  }
}

export function scrollIntoMain(target: HTMLElement): void {
  if (!main.contains(target)) return;
  const mainRect = main.getBoundingClientRect();
  const box = target.getBoundingClientRect();
  const tall = box.height > mainRect.height * 0.82;
  if (tall || box.top < mainRect.top) main.scrollTop += box.top - mainRect.top;
  else if (box.bottom > mainRect.bottom) main.scrollTop += box.bottom - mainRect.bottom;
  if (box.left < mainRect.left) main.scrollLeft += box.left - mainRect.left;
  else if (box.right > mainRect.right) main.scrollLeft += box.right - mainRect.right;
}

export function resolveVisibleTarget(selector: string): HTMLElement {
  let cursor: HTMLElement | null = document.querySelector<HTMLElement>(selector);
  while (cursor) {
    const box = cursor.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) return cursor;
    cursor = cursor.parentElement;
  }
  return main;
}

function prepareAndResolve(stop: TourStop, initial: SavedViewState): HTMLElement {
  const nextFolded = new Set(initial.foldedZones);
  if (stop.unfold) nextFolded.delete(stop.unfold);
  if (stop.view === "rack-drums") nextFolded.delete("main");
  const foldChanged = replaceFolded(nextFolded);
  const viewChanged = applyStopView(stop);
  if (foldChanged || viewChanged) draw();
  syncAuxiliaryBars(stop, initial);
  const target = resolveVisibleTarget(stop.selector);
  scrollIntoMain(target);
  return target;
}

function restoreViewState(initial: SavedViewState): void {
  studioState.tab = initial.tab;
  studioState.activeInstrument = initial.activeInstrument;
  studioState.focusPad = initial.focusPad;
  studioState.lastPad = initial.lastPad;
  studioState.laneSource = initial.laneSource;
  studioState.localMix = initial.localMix;
  studioState.detailed = initial.detailed;
  studioState.scratch = initial.scratchOpen;
  studioState.transportMore = initial.transportMore;
  replaceFolded(initial.foldedZones);
  setDeskPage(initial.deskPage);
  document.querySelector("#tracks")?.classList.toggle("revealed", initial.variationsOpen);
  draw();
  main.scrollTop = initial.scrollTop;
  main.scrollLeft = initial.scrollLeft;
  if (initial.priorFocus?.isConnected) {
    initial.priorFocus.focus({ preventScroll: true });
  } else {
    $('[data-help-id="help"]')?.focus({ preventScroll: true });
  }
}

function decoratePopover(popover: PopoverDOM): void {
  popover.wrapper.setAttribute("role", "dialog");
  popover.wrapper.setAttribute("aria-modal", "false");
  popover.title.id = "voltaflora-tour-title";
  popover.description.id = "voltaflora-tour-text";
  popover.wrapper.setAttribute("aria-labelledby", "voltaflora-tour-title");
  popover.wrapper.setAttribute("aria-describedby", "voltaflora-tour-text");
  popover.nextButton.setAttribute("data-hint", "Next step (→)");
  popover.previousButton.setAttribute("data-hint", "Previous step (←)");
  popover.closeButton.setAttribute("data-hint", "End tour (Esc)");
}

/** Starts the guided workspace tour and restores view state when it closes. */
export function startOrientation(onEnd?: () => void): Driver {
  activeTour?.destroy();
  if (dlg.open) dlg.close();
  markOrientationSeen();
  const initial = captureViewState();

  const steps: DriveStep[] = TOUR_STOPS.map((stop) => ({
    element: stop.selector ? () => prepareAndResolve(stop, initial) : undefined,
    onHighlightStarted: () => {
      if (!stop.selector) syncAuxiliaryBars(stop, initial);
    },
    popover: {
      title: stop.title,
      description: stop.text,
      side: stop.side,
      align: "start",
    },
    disableActiveInteraction: !stop.tryIt,
    allowedElements: stop.tryIt ? ALLOWED_POPOVERS : undefined,
  }));

  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const tour = driver({
    steps,
    animate: !reducedMotion && !navigator.webdriver,
    duration: 220,
    showProgress: true,
    progressText: "{{current}} of {{total}}",
    nextBtnText: "Next",
    prevBtnText: "Back",
    doneBtnText: "Done",
    closeBtnLabel: "Close tour",
    popoverClass: "voltaflora-tour",
    stagePadding: 4,
    stageRadius: 8,
    allowKeyboardControl: false,
    overlayClickBehavior: "none",
    disableActiveInteraction: true,
    onPopoverRender: decoratePopover,
    onHighlighted: (_element, _step, { state }) => {
      state.popover?.nextButton.focus({ preventScroll: true });
    },
    onDestroyed: () => {
      if (activeTour === tour) activeTour = null;
      restoreViewState(initial);
      onEnd?.();
    },
  });

  activeTour = tour;
  tour.drive();
  return tour;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function advanceTourByArrow(key: string): void {
  if (key === "ArrowRight") {
    activeTour?.moveNext();
  } else if (activeTour?.hasPreviousStep()) {
    activeTour.movePrevious();
  }
}

function handleTourEscape(e: KeyboardEvent): boolean {
  if (e.defaultPrevented) return true;
  const cableMenu = document.querySelector<HTMLElement>("#cableMenu:popover-open");
  if (cableMenu) {
    e.preventDefault();
    cableMenu.hidePopover();
    return true;
  }
  e.preventDefault();
  activeTour?.destroy();
  return true;
}

function handleActiveTourKey(e: KeyboardEvent): boolean {
  if (e.key === "Escape") return handleTourEscape(e);
  const target = e.target instanceof Element ? e.target : null;
  const inPopover = Boolean(target?.closest(".driver-popover"));
  if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    const knobOrArc = Boolean(target?.matches("[data-knob], .depthArc, [data-move-module]"));
    if (inPopover || (!isEditableTarget(e.target) && !knobOrArc)) {
      e.preventDefault();
      advanceTourByArrow(e.key);
      return true;
    }
    return false;
  }
  return inPopover;
}

function handleHelpShortcut(e: KeyboardEvent): boolean {
  if (activeTour?.isActive()) return handleActiveTourKey(e);
  if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey) return false;
  if (isEditableTarget(e.target) || document.querySelector("dialog[open]")) return false;
  e.preventDefault();
  openHelp(DEFAULT_TOPIC);
  return true;
}

export function installOrientation(): void {
  registerTourRunner((onEnd) => {
    startOrientation(onEnd);
  });
  const prior = document.onkeydown;
  document.onkeydown = function (this: GlobalEventHandlers, e: KeyboardEvent) {
    if (handleHelpShortcut(e)) return;
    prior?.call(this, e);
  };
}
