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

export function rimRatchetHelp(rep: number, roll: RollShape): string {
  const tag = rep > 1 ? `×${rep} ${ROLL_LABELS[roll]}` : "Off";
  return help({
    title: "Ratchet & Roll",
    tag,
    body: rep > 1 ? ROLL_HELP[roll] : "Split this hit into 2–8 rapid strikes with a roll contour.",
    gestures: [
      ["Click", rep > 1 ? "Clear ratchet" : "Toggle ×4 Build"],
      ["Drag ↕", "Strike count (×1–×8)"],
      ["Drag ↔", "Morph roll shape (Even → Rise)"],
      ["Right-click", "Clear ratchet"],
    ],
  });
}

export function rimFlamHelp(flam: number): string {
  return help({
    title: "Flam Grace Note",
    tag: FLAM_NAMES[flam],
    body: FLAM_HELP[flam],
    gestures: [
      ["Click", "Cycle Off → Tight → Med → Loose"],
      ["Drag ← / →", "Pull grace-note spacing"],
      ["Right-click", "Clear flam"],
    ],
  });
}

export function rimNudgeHelp(shift: number): string {
  const tag = shift ? `${signedTicks(shift)} ticks` : "On grid";
  return help({
    title: "Timing Nudge",
    tag,
    body: "Slide this hit early or late off the grid up to ±240 ticks.",
    gestures: [
      ["Drag ← / →", "Slide Early (−) or Late (+)"],
      ["Right-click", "Snap back to 0"],
    ],
  });
}

export function rimEveryHelp(every: string): string {
  return help({
    title: "Every Nth Bar",
    tag: every || "All",
    body: describeEvery(every),
    gestures: [
      ["Click", "Cycle next condition (1:2, 2:2, 1:4, 4:4…)"],
      ["Shift + click", "Previous condition"],
      ["Right-click", "Reset to All"],
    ],
  });
}

export function stemAccentHelp(accented: boolean): string {
  return help({
    title: accented ? "Accent Active" : "Accent",
    tag: accented ? "Vel 127" : "›",
    body: "Punch this hit to full accent velocity (127) or return to normal.",
    gestures: [["Click", accented ? "Return to Vel 96" : "Accent to Vel 127"]],
  });
}

export function markButtonHelp(
  kind: "accent" | "flam" | "ratchet" | "roll" | "every",
  tag: string,
  roll: RollShape,
  flam: number,
  every: string
): string {
  if (kind === "accent") {
    return help({
      title: "Accent",
      tag,
      body: "Toggle full accent velocity (127) on the selected step.",
      gestures: [["Click", "Toggle Accent (Vel 127 / 96)"]],
    });
  }
  if (kind === "flam") {
    return help({
      title: "Flam",
      tag,
      body: FLAM_HELP[flam],
      gestures: [
        ["Click", "Cycle Off → Tight → Med → Loose"],
        ["Right-click", "Clear flam"],
      ],
    });
  }
  if (kind === "ratchet") {
    return help({
      title: "Ratchet",
      tag,
      body: "Split the selected hit into rapid sub-strikes, then drag the pin on the tile to sculpt.",
      gestures: [
        ["Click", "Toggle ×4 ratchet (or clear)"],
        ["Right-click", "Clear ratchet"],
      ],
    });
  }
  if (kind === "roll") {
    return help({
      title: "Roll Shape",
      tag,
      body: ROLL_HELP[roll],
      gestures: [
        ["Click", "Cycle Even → Build → Fade → Rush → Bounce → Rise"],
        ["Right-click", "Reset to Even"],
      ],
    });
  }
  return help({
    title: "Every Nth Bar",
    tag,
    body: describeEvery(every),
    gestures: [
      ["Click", "Cycle condition (1:2, 2:2, 1:4, 4:4…)"],
      ["Shift + click", "Previous condition"],
      ["Right-click", "Reset to All"],
    ],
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
    body: "Drag the Humanize control in the bottom status bar to adjust or reset.",
  });
}
