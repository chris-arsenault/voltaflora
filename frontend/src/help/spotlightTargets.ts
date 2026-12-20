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
    title: "Saved & Pin Version",
    text: "Open this menu to pin a version, switch projects, or export.",
    side: "bottom",
    view: "keep",
  },
  "my-studio": {
    selector: '[data-do="files"]',
    title: "My Studio",
    text: "Open your auto-saved projects and pinned version history.",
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
    selector: '[data-do="share"]',
    title: "Share",
    text: "Publish a Seedbank link or export compact agent text.",
    side: "bottom",
    view: "keep",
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
  "pin-version": "save-menu",
  title: "project-name",
};

const SAFE_MODULE_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const SAFE_KNOB_KEY = /^[a-zA-Z0-9_.-]{1,96}$/;

function resolveDynamicSpec(key: string): SpotlightSpec | null {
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
    return {
      selector: `[data-knob="${knob}"]`,
      title: knob,
      text: "Drag vertically on this knob to adjust it.",
      side: "top",
      view: "rack-main",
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
