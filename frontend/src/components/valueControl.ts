import { clamp } from "../engine/values";

/**
 * The one definition of how knobs and faders respond to pointer and keyboard.
 * Controls own their rendering, history and storage. They get values from here.
 */

/** Pointer travel in pixels that sweeps a knob through its whole range. */
export const KNOB_TRAVEL = 145;
/** Shift slows a drag, and shrinks a key step, by this factor. */
export const FINE = 8;
const FINE_KEY = 0.1;

type DragPoint = Pick<PointerEvent, "clientX" | "clientY" | "shiftKey">;

export interface ValueRange {
  min?: number;
  max?: number;
  /** Amount covered by one full knob turn. Defaults to max - min. */
  span?: number;
  /** Smallest useful change, for stepped values. */
  quantum?: number;
}

export interface ValueDrag {
  move(e: DragPoint): number;
}

/**
 * Up and right raise the value; down and left lower it. Each move applies only
 * the travel since the last one, so toggling Shift never makes the value jump,
 * and reversing at an end stop responds at once.
 */
export function knobDrag(start: DragPoint, value: number, range: ValueRange = {}): ValueDrag {
  const { min = 0, max = 1, span = max - min } = range;
  let { clientX: x, clientY: y } = start;
  return {
    move(e) {
      const travel = e.clientX - x + (y - e.clientY);
      x = e.clientX;
      y = e.clientY;
      value = clamp(value + (travel * span) / (KNOB_TRAVEL * (e.shiftKey ? FINE : 1)), min, max);
      return value;
    },
  };
}

/**
 * A fader cap follows the pointer along its vertical throw, including past the
 * ends, so it is back under the pointer on return. It catches at `snap`.
 */
export function faderDrag(
  start: DragPoint,
  value: number,
  { height, snap }: { height: number; snap: number }
): ValueDrag {
  let y = start.clientY;
  return {
    move(e) {
      value += (y - e.clientY) / (height * (e.shiftKey ? FINE : 1));
      y = e.clientY;
      return clamp(e.shiftKey ? value : snapFader(value, snap));
    },
  };
}

export const snapFader = (value: number, snap: number) =>
  Math.abs(value - snap) < 0.012 ? snap : value;

const KEY_STEPS: Record<string, number> = {
  ArrowUp: 1,
  ArrowRight: 1,
  ArrowDown: -1,
  ArrowLeft: -1,
  PageUp: 10,
  PageDown: -10,
  Home: -Infinity,
  End: Infinity,
};

type KeyPress = Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey">;

/** Signed steps for a key: infinite for Home and End, null when it is not a value key. */
export function keySteps(e: KeyPress): number | null {
  if (e.ctrlKey || e.metaKey || e.altKey || !Object.hasOwn(KEY_STEPS, e.key)) return null;
  return KEY_STEPS[e.key] * (e.shiftKey ? FINE_KEY : 1);
}

/** Arrows move 1% of a turn, Shift 0.1%, Page 10%, and Home and End go to the limits. */
export function knobKey(e: KeyPress, value: number, range: ValueRange = {}): number | null {
  const { min = 0, max = 1, span = max - min, quantum = 0 } = range;
  const steps = keySteps(e);
  if (steps === null) return null;
  const change = Math.sign(steps) * Math.max(Math.abs(steps) * (span / 100), quantum);
  return clamp(value + change, min, max);
}
