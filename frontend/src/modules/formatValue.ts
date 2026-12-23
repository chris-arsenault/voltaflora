import type { Parameter } from "../engine/model";
import { faderLabel } from "../engine/values";
import { actual, roots } from "./modules";
import { CHORD_QUALITIES } from "./creativeGenerators";
import { SCRATCH_PATTERNS } from "./creativeFx";
import { divisions as delayTimes } from "./divisions";
import { labels as toneLabels } from "./tone";

const NAMED_CHOICES: Readonly<Record<string, readonly string[]>> = {
  root: roots,
  scale: ["Major", "Minor", "Pent.", "Chrom."],
  wave: ["Sine", "Saw", "Square", "Tri"],
  playback: ["One shot", "Gated", "Loop"],
  scratchMode: SCRATCH_PATTERNS,
  chordQuality: CHORD_QUALITIES,
};

function formatNumericUnit(a: number, unit: string, integerOnly?: number): string {
  if (unit === "%") {
    return `${Math.round(100 * a)}%`;
  }
  if (unit === "pan") {
    if (Math.abs(a) < 0.01) return "Center";
    const side = a < 0 ? " L" : " R";
    return `${Math.round(Math.abs(a) * 100)}${side}`;
  }
  const rounded = a >= 100 || integerOnly ? Math.round(a) : +a.toFixed(1);
  return `${rounded}${unit}`;
}

export function formatParamValue(d: Parameter, x: number): string {
  const unit = d[3];
  if (unit === "sendGain") {
    return !x ? "−∞ dB" : `${(60 * Math.log10(x)).toFixed(1)} dB`;
  }
  if (unit === "fader") {
    return faderLabel(x);
  }
  const a = actual(d, x);
  if (toneLabels[unit]) {
    return toneLabels[unit][a];
  }
  if (unit === "switch") {
    return a ? "On" : "Off";
  }
  if (unit === "division") {
    return delayTimes[a].label;
  }
  const named = NAMED_CHOICES[unit]?.[a];
  return named ?? formatNumericUnit(a, unit, d[4]);
}
