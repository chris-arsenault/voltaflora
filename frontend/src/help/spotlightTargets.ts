import { TOUR_STOPS, type TourView } from "./stops";

export interface SpotlightSpec {
  selector: string;
  title: string;
  text: string;
  side: "top" | "right" | "bottom" | "left";
  view: TourView;
  unfold?: string;
  variations?: boolean;
  scratchpad?: boolean;
  /** Optional trigger button selector to click if `selector` is inside a closed popover menu. */
  openBeforeSelector?: string;
  /** Optional fallback selector & guidance when a learner-added module isn't in the rack yet. */
  fallbackSelector?: string;
  fallbackText?: string;
}

const CUSTOM_SPECS: Record<string, SpotlightSpec> = {
  play: {
    selector: '[data-do="play"]',
    title: "Play / Pause",
    text: "Start or pause playback here (or press Space).",
    side: "bottom",
    view: "keep",
  },
  stop: {
    selector: '[data-do="stop"]',
    title: "Stop and rewind",
    text: "Stop playback and return to the start of the loop.",
    side: "bottom",
    view: "keep",
  },
  bpm: {
    selector: "#bpm",
    title: "Tempo (BPM)",
    text: "Adjust the project tempo in beats per minute.",
    side: "bottom",
    view: "keep",
  },
  rack: {
    selector: '[data-do="Rack"]',
    title: "Rack view",
    text: "Switch to the modular synth rack, sends, and mixer.",
    side: "bottom",
    view: "keep",
  },
  sequence: {
    selector: '[data-do="Composer"]',
    title: "Sequence view",
    text: "Switch to the piano roll, drum steps, and automation.",
    side: "bottom",
    view: "keep",
  },
  "save-menu": {
    selector: ".projMenuBtn",
    title: "Saved menu",
    text: "Open this menu to start a project, pin a version, share, or export.",
    side: "bottom",
    view: "keep",
  },
  "pin-version": {
    selector: '[data-help-id="pin-version"]',
    openBeforeSelector: ".projMenuBtn",
    title: "Pin Version",
    text: "Save a named checkpoint you can return to anytime (or press Ctrl/⌘ S).",
    side: "right",
    view: "keep",
  },
  "my-studio": {
    selector: '[data-do="files"]',
    title: "My Studio",
    text: "Open, share and export your auto-saved projects, and find their pinned versions.",
    side: "bottom",
    view: "keep",
  },
  "project-name": {
    selector: "#projectName",
    title: "Project name",
    text: "Click here to rename your project.",
    side: "bottom",
    view: "keep",
  },
  share: {
    selector: '[data-help-id="share-export"]',
    openBeforeSelector: ".projMenuBtn",
    title: "Share or export",
    text: "Share your project to Seedbank with a link, or export audio and agent text.",
    side: "right",
    view: "keep",
  },
  "load-patch": {
    selector: '[data-do="loadMain"]',
    title: "Load patch",
    text: "Browse factory or Seedbank patches to load into this instrument.",
    side: "bottom",
    view: "rack-main",
    unfold: "main",
  },
  "add-module": {
    selector: '[data-do="add:main"]',
    title: "+ Module",
    text: "Add an oscillator, filter, envelope, effect, or utility module to the rack.",
    side: "bottom",
    view: "rack-main",
    unfold: "main",
  },
  "add-instrument": {
    selector: '[data-do="addInst"]',
    title: "+ Instrument",
    text: "Add another independent instrument layer (up to four).",
    side: "bottom",
    view: "rack-main",
    unfold: "main",
  },
  "pad-load-patch": {
    selector: ".padLine.current .padLoad, .padLoad",
    title: "Load pad patch",
    text: "Load a different synthesis or sample sound into this drum pad.",
    side: "right",
    view: "rack-drums",
    unfold: "main",
  },
  "ab-copy": {
    selector: '[data-do="cloneBank"]',
    title: "Copy A/B variation",
    text: "Copy your current sound to the other bank so you can experiment safely.",
    side: "bottom",
    view: "rack-main",
    variations: true,
  },
  "mixer-sends": {
    selector: '[data-zone="mix"] .sendBank',
    title: "Mixer send knobs",
    text: "Turn up post-fader sends A, B, or C to route this channel into shared effects.",
    side: "top",
    view: "rack-main",
    unfold: "mix",
  },
  voices: {
    selector: '[data-zone="main"] [data-do="voice"]',
    title: "Voices & polyphony",
    text: "Set how many simultaneous notes this instrument can play, plus unison and glide.",
    side: "bottom",
    view: "rack-main",
    unfold: "main",
  },
};

const ALIAS_MAP: Record<string, string> = {
  tempo: "bpm",
  composer: "sequence",
  "piano-roll": "roll",
  "seq-roll": "roll",
  "pattern-strip": "patterns",
  "seq-drums": "drum-steps",
  "seq-auto": "automation",
  saved: "save-menu",
  title: "project-name",
  "copy-variation": "ab-copy",
  "copy-ab": "ab-copy",
  polyphony: "voices",
  "add-inst": "add-instrument",
  "mixer-send": "mixer-sends",
};

const SAFE_MODULE_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_KNOB_KEY = /^[a-zA-Z0-9_.-]{1,96}$/;
const SAFE_PARAM_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_PAD_NUM = /^([1-9]|1[0-6])$/;

function resolveTypeDynamicSpec(key: string): SpotlightSpec | null {
  if (key.startsWith("module-type:")) {
    const modType = key.slice("module-type:".length);
    if (!SAFE_MODULE_ID.test(modType)) return null;
    return {
      selector: `[data-zone="main"] article[data-type="${modType}"]`,
      title: `Module (${modType})`,
      text: `Inspect or tweak your ${modType} module in the rack.`,
      side: "top",
      view: "rack-main",
      unfold: "main",
      fallbackSelector: '[data-do="add:main"]',
      fallbackText: `No ${modType} module in this instrument yet — add one with + Module first.`,
    };
  }
  if (key.startsWith("knob-type:")) {
    const rest = key.slice("knob-type:".length);
    const dot = rest.indexOf(".");
    if (dot <= 0) return null;
    const modType = rest.slice(0, dot);
    const param = rest.slice(dot + 1);
    if (!SAFE_MODULE_ID.test(modType) || !SAFE_PARAM_NAME.test(param)) return null;
    return {
      selector: `[data-zone="main"] article[data-type="${modType}"] [data-knob$=".${param}"]`,
      title: `${modType} · ${param}`,
      text: `Drag ${param} up or right to raise it, down or left to lower it.`,
      side: "top",
      view: "rack-main",
      unfold: "main",
      fallbackSelector: '[data-do="add:main"]',
      fallbackText: `No ${modType} module in this instrument yet — add one with + Module first.`,
    };
  }
  return null;
}

function resolveDynamicSpec(key: string): SpotlightSpec | null {
  const typed = resolveTypeDynamicSpec(key);
  if (typed) return typed;
  if (key.startsWith("module:")) {
    const id = key.slice("module:".length);
    if (!SAFE_MODULE_ID.test(id)) return null;
    return {
      selector: `article[data-id="${id}"]`,
      title: `Module: ${id}`,
      text: "Inspect or tweak this module in the rack.",
      side: "top",
      view: "rack-main",
      unfold: "main",
    };
  }
  if (key.startsWith("knob:")) {
    const knob = key.slice("knob:".length);
    if (!SAFE_KNOB_KEY.test(knob)) return null;
    const isMixerKnob = knob.startsWith("strips.");
    return {
      selector: `[data-knob="${knob}"]`,
      title: knob,
      text: "Drag this knob up or right to raise it, down or left to lower it.",
      side: "top",
      view: "rack-main",
      unfold: isMixerKnob ? "mix" : "main",
    };
  }
  if (key.startsWith("pad-load-patch:")) {
    const padNum = key.slice("pad-load-patch:".length);
    if (!SAFE_PAD_NUM.test(padNum)) return null;
    const idx = Number(padNum) - 1;
    return {
      selector: `[data-do="loadPad:${idx}"]`,
      title: `Load patch into Pad ${padNum}`,
      text: "Load a different synthesis or sample sound into this drum pad.",
      side: "right",
      view: "rack-drums",
      unfold: "main",
    };
  }
  return null;
}

/** Maps a semantic `vf:<target>` cue from Pathiel to a Voltaflora spotlight target. */
export function resolveStudioTarget(rawTarget: string): SpotlightSpec | null {
  const trimmed = rawTarget.trim();
  if (!trimmed) return null;
  const dynamic = resolveDynamicSpec(trimmed);
  if (dynamic) return dynamic;

  const lower = trimmed.toLowerCase();
  const canonical = ALIAS_MAP[lower] ?? lower;
  const custom = CUSTOM_SPECS[canonical];
  if (custom) return custom;

  const stop = TOUR_STOPS.find((s) => s.id === canonical && s.selector);
  if (!stop) return null;
  return {
    selector: stop.selector,
    title: stop.title,
    text: stop.text,
    side: stop.side,
    view: stop.view,
    unfold: stop.unfold,
    variations: stop.variations,
    scratchpad: stop.scratchpad,
  };
}
