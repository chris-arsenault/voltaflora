import type { Note } from "../engine/model";
import { clamp, roots } from "../engine/values";

export interface ScaleGroup {
  label: string;
  scales: Record<string, number[]>;
}

const quarterTones = Array.from({ length: 24 }, (_, i) => i / 2);

export const scaleGroups: ScaleGroup[] = [
  {
    label: "Modes & Diatonic",
    scales: {
      Major: [0, 2, 4, 5, 7, 9, 11],
      Minor: [0, 2, 3, 5, 7, 8, 10],
      "Harmonic minor": [0, 2, 3, 5, 7, 8, 11],
      "Melodic minor": [0, 2, 3, 5, 7, 9, 11],
      Dorian: [0, 2, 3, 5, 7, 9, 10],
      Phrygian: [0, 1, 3, 5, 7, 8, 10],
      "Phrygian dominant": [0, 1, 4, 5, 7, 8, 10],
      "Double harmonic": [0, 1, 4, 5, 7, 8, 11],
      Lydian: [0, 2, 4, 6, 7, 9, 11],
      Mixolydian: [0, 2, 4, 5, 7, 9, 10],
      Locrian: [0, 1, 3, 5, 6, 8, 10],
    },
  },
  {
    label: "Pentatonic & Symmetric",
    scales: {
      Pentatonic: [0, 3, 5, 7, 10],
      "Major pentatonic": [0, 2, 4, 7, 9],
      Blues: [0, 3, 5, 6, 7, 10],
      Hirajoshi: [0, 2, 3, 7, 8],
      "In Sen": [0, 1, 5, 7, 10],
      "Whole tone": [0, 2, 4, 6, 8, 10],
      Diminished: [0, 2, 3, 5, 6, 8, 9, 11],
      Chromatic: Array.from({ length: 12 }, (_, i) => i),
    },
  },
  {
    label: "Arabic Maqam & Microtonal",
    scales: {
      Hijaz: [0, 1.25, 3.75, 5, 7, 8, 10],
      "Hijaz Kar": [0, 1.25, 3.75, 5, 7, 8.25, 10.75],
      "Hijaz Rast": [0, 1.25, 3.75, 5, 7, 9, 10.5],
      Bayati: [0, 1.5, 3, 5, 7, 8, 10],
      Rast: [0, 2, 3.5, 5, 7, 9, 10.5],
      Saba: [0, 1.5, 3, 4, 7, 8, 10],
      Sikah: [0, 1.5, 3.5, 5.5, 7, 8.5, 10.5],
      "Quarter-tone": quarterTones,
    },
  },
];

export const scales: Record<string, number[]> = Object.assign(
  {},
  ...scaleGroups.map((g) => g.scales)
);

export const qp = (p: number): number => Math.round(p * 100) / 100;

export function mod12(p: number): number {
  const r = qp(((p % 12) + 12) % 12);
  return r >= 12 ? 0 : r;
}

export const isMicrotonal = (p: number): boolean => Math.abs(p - Math.round(p)) > 1e-4;

export const isMicrotonalScale = (scale: string): boolean =>
  (scales[scale] ?? []).some(isMicrotonal);

export const isTonic = (p: number, root: number): boolean => Math.abs(mod12(p - root)) < 1e-4;

export function inScale(p: number, root: number, scale: string): boolean {
  const deg = mod12(p - root);
  const steps = scales[scale] ?? scales.Minor;
  return steps.some((s) => Math.abs(s - deg) < 1e-4);
}

export function formatPitch(p: number): string {
  const near = clamp(Math.round(p), 0, 127);
  const cents = Math.round((p - near) * 100);
  const base = roots[((near % 12) + 12) % 12] + (Math.floor(near / 12) - 1);
  if (!cents) return base;
  return base + (cents > 0 ? "+" : "−") + Math.abs(cents) + "¢";
}

export function scalePitches(root: number, scale: string): number[] {
  const steps = scales[scale] ?? scales.Minor;
  const set = new Set<number>();
  for (let oct = -1; oct <= 10; oct++) {
    for (const step of steps) {
      const p = qp(12 * oct + root + step);
      if (p >= 0 && p <= 127) set.add(p);
    }
  }
  return [...set].sort((a, b) => b - a);
}

export function rollRows(
  root: number,
  scale: string,
  fold: boolean,
  notes: ReadonlyArray<Note>
): number[] {
  const set = new Set<number>(scalePitches(root, scale));
  if (!fold) {
    for (let p = 0; p < 128; p++) set.add(p);
  }
  for (const n of notes) {
    set.add(qp(clamp(n[1], 0, 127)));
    const slides = n[4]?.slides as ReadonlyArray<readonly [number, number]> | undefined;
    for (const [, y] of slides ?? []) {
      set.add(qp(clamp(n[1] + y, 0, 127)));
    }
  }
  return [...set].sort((a, b) => b - a);
}

export function rowIndex(rows: ReadonlyArray<number>, p: number): number {
  let best = 0;
  let dist = Infinity;
  for (let i = 0; i < rows.length; i++) {
    const d = Math.abs(rows[i] - p);
    if (d < dist) {
      dist = d;
      best = i;
      if (d === 0) break;
    }
  }
  return best;
}

export function rowPosition(rows: ReadonlyArray<number>, target: number): number {
  if (rows.length <= 1 || target >= rows[0]) return 0;
  const last = rows.length - 1;
  if (target <= rows[last]) return last;
  for (let i = 0; i < last; i++) {
    const hi = rows[i];
    const lo = rows[i + 1];
    if (hi >= target && target >= lo) {
      return hi === lo ? i : i + (hi - target) / (hi - lo);
    }
  }
  return last;
}
