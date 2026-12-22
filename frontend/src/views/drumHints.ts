import { help } from "../components/hints";
import type { RollShape } from "../sequencing/music";

export const ROLL_LABELS: Record<RollShape, string> = {
  even: "Even",
  build: "Build",
  fade: "Fade",
  rush: "Rush",
  bounce: "Bounce",
  rise: "Rise",
};

const ROLL_HELP: Record<RollShape, string> = {
  even: "Equal spacing and steady velocity across every strike.",
  build: "Steady spacing with a rising crescendo into the last strike.",
  fade: "Steady spacing that decays softly like a snare echo tail.",
  rush: "Strikes accelerate closer together while building intensity.",
  bounce: "Fast opening strikes that relax and fade like a bouncing ball.",
  rise: "Building velocity paired with an upward pitch lift on each strike.",
};

export const FLAM_NAMES = ["Off", "Tight", "Med", "Loose"] as const;

const FLAM_HELP: readonly string[] = [
  "Single clean strike with no grace note.",
  "Tight grace note just before the main hit for crisp punch.",
  "Classic snare flam with an audible two-stick double strike.",
  "Wide, loose grace note for laid-back pocket and swagger.",
];

export function signedTicks(shift: number): string {
  if (shift > 0) return `+${shift}`;
  return String(shift);
}

export function describeEvery(every: string): string {
  if (!every) return "Plays on every cycle.";
  const [hitBar, cycleLen] = every.split(":");
  return `Plays on bar ${hitBar} of every ${cycleLen} bars.`;
}

export function axisTabHelp(axis: string): string {
  if (axis === "Ratchets") {
    return help({
      title: "Ratchets & Rolls",
      tag: "Sub-hits",
      body: "Split any hit into 2–8 rapid strikes and shape their timing, dynamics, or pitch rise.",
      gestures: [
        ["Click / drag ↕ lane", "Set strike count (×1–×8)"],
        ["Roll pills on left", "Pick Even, Build, Fade, Rush, Bounce, or Rise"],
      ],
    });
  }
  if (axis === "Nudge") {
    return help({
      title: "Timing & Flam",
      tag: "Groove",
      body: "Push individual hits early or late off the grid, and add grace-note flams.",
      gestures: [
        ["Click / drag ↕ lane", "Nudge Late (+) or Early (−) up to ±240 ticks"],
        ["Flam pills on left", "Choose Off, Tight, Med, or Loose grace note"],
      ],
    });
  }
  if (axis === "Chance") {
    return help({
      title: "Chance & Every Nth Bar",
      tag: "Variation",
      body: "Give hits a firing probability and schedule turnaround fills on specific bars.",
      gestures: [
        ["Click / drag ↕ lane", "Set probability (0–100%)"],
        ["Every chips below", "Click to cycle · right-click to reset to All"],
      ],
    });
  }
  return help({
    title: "Velocity",
    tag: "Dynamics",
    body: "Shape accents, ghost notes, and crescendos across the pattern.",
    gestures: [
      ["Click / drag ↕ lane", "Set hit velocity (1–127)"],
      ["Sweep across steps", "Paint smooth ramps and crescendos"],
      ["Level pills on left", "One-click Ghost, Normal, or Accent"],
    ],
  });
}

export function rollPillHelp(shape: RollShape): string {
  return help({
    title: `${ROLL_LABELS[shape]} Roll`,
    tag: "Roll shape",
    body: ROLL_HELP[shape],
    gestures: [["Click", "Apply to selected step (adds ×4 if single hit)"]],
  });
}

export function flamPillHelp(idx: number): string {
  return help({
    title: idx === 0 ? "Flam Off" : `Flam · ${FLAM_NAMES[idx]}`,
    tag: "Grace note",
    body: FLAM_HELP[idx],
  });
}

export function everyPillHelp(key: string, name: string): string {
  return help({
    title: key ? `Every ${key}` : "Every Cycle (All)",
    tag: name,
    body: describeEvery(key),
  });
}

export function everyChipHelp(stepNum: number, every: string): string {
  return help({
    title: `Step ${String(stepNum).padStart(2, "0")} · Every`,
    tag: every || "All",
    body: describeEvery(every),
    gestures: [
      ["Click", "Cycle next condition"],
      ["Shift + click", "Previous condition"],
      ["Right-click", "Reset to All"],
    ],
  });
}

export function humanizeControlHelp(pct: number): string {
  return help({
    title: "Pad Humanize",
    tag: `${pct}%`,
    body: "Adds natural micro-timing and velocity drift across cycles without dropping hits.",
    gestures: [
      ["Drag ↕ / ↔", "Adjust feel (0–100%)"],
      ["Double-click / Right-click", "Reset to 0%"],
    ],
  });
}

export function humanizeTagHelp(pct: number): string {
  return help({
    title: "Pad Humanize Active",
    tag: `${pct}%`,
    body: "Use the Humanize control in the expression bar below to adjust or reset.",
  });
}
