import { clamp } from "../engine/values";
import type { RollShape } from "../sequencing/music";

export interface DrumLaneCopy {
  hits: number[];
  steps?: Record<number, Record<string, unknown>>;
}

export function ensureDrumHit(d: DrumLaneCopy, tick: number): Record<string, unknown> {
  if (!d.hits.includes(tick)) d.hits.push(tick);
  d.steps ??= {};
  if (!d.steps[tick]) d.steps[tick] = {};
  return d.steps[tick];
}

export const ROLL_ORDER: readonly RollShape[] = ["even", "build", "fade", "rush", "bounce", "rise"];

export const EVERY_CYCLE: readonly string[] = [
  "",
  "1:2",
  "2:2",
  "1:4",
  "2:4",
  "3:4",
  "4:4",
  "1:3",
  "2:3",
  "3:3",
];

export function sculptStepRatchet(
  hit: Record<string, unknown>,
  initRep: number,
  initRoll: string,
  dy: number,
  dx: number
): { repeat: number; roll: RollShape } {
  const baseRep = clamp(Math.round(initRep || 1), 1, 8);
  const nextRep = clamp(Math.round(baseRep - dy / 16), 1, 8);
  const baseIdx = Math.max(0, ROLL_ORDER.indexOf(initRoll as RollShape));
  const rollIdx = clamp(Math.round(baseIdx + dx / 24), 0, ROLL_ORDER.length - 1);
  const nextRoll = ROLL_ORDER[rollIdx];
  if (nextRep <= 1) {
    delete hit.repeat;
    delete hit.roll;
    return { repeat: 1, roll: "even" };
  }
  hit.repeat = nextRep;
  if (nextRoll === "even") delete hit.roll;
  else hit.roll = nextRoll;
  return { repeat: nextRep, roll: nextRoll };
}

export function sculptStepFlam(hit: Record<string, unknown>, initFlam: number, dx: number): number {
  const delta = Math.round(-dx / 16);
  const lvl = clamp(Math.round(initFlam + delta), 0, 3);
  if (lvl === 0) delete hit.flam;
  else hit.flam = lvl;
  return lvl;
}

export function sculptStepNudge(
  hit: Record<string, unknown>,
  initShift: number,
  dx: number
): number {
  const raw = clamp(Math.round((initShift || 0) + dx * 3.5), -240, 240);
  const snapped = Math.abs(raw) <= 8 ? 0 : raw;
  if (snapped === 0) delete hit.shift;
  else hit.shift = snapped;
  return snapped;
}

export function toggleStepAccent(hit: Record<string, unknown>): boolean {
  const cur = Math.round(clamp(Number(hit.vel ?? 1), 1 / 127, 1) * 127);
  if (cur >= 122) {
    hit.vel = 96 / 127;
    return false;
  }
  hit.vel = 1;
  return true;
}

export function toggleStepRatchet(hit: Record<string, unknown>): void {
  if (Number(hit.repeat ?? 1) > 1) {
    delete hit.repeat;
    delete hit.roll;
  } else {
    hit.repeat = 4;
    hit.roll = "build";
  }
}

export function cycleStepRoll(hit: Record<string, unknown>): RollShape {
  const cur = String(hit.roll ?? "even") as RollShape;
  const idx = ROLL_ORDER.indexOf(cur);
  const next = ROLL_ORDER[(Math.max(0, idx) + 1) % ROLL_ORDER.length];
  if (Number(hit.repeat ?? 1) <= 1) hit.repeat = 4;
  if (next === "even") delete hit.roll;
  else hit.roll = next;
  return next;
}

export function cycleStepFlam(hit: Record<string, unknown>): number {
  const next = (clamp(Math.round(Number(hit.flam ?? 0)), 0, 3) + 1) % 4;
  if (next === 0) delete hit.flam;
  else hit.flam = next;
  return next;
}

export function cycleStepEvery(hit: Record<string, unknown>, reverse = false): string {
  const cur = String(hit.every ?? "");
  const idx = EVERY_CYCLE.indexOf(cur);
  const base = idx < 0 ? 0 : idx;
  const step = reverse ? -1 : 1;
  const next = EVERY_CYCLE[(base + step + EVERY_CYCLE.length) % EVERY_CYCLE.length];
  if (!next) delete hit.every;
  else hit.every = next;
  return next;
}

const CLEAR_MAP: Record<string, readonly string[]> = {
  ratchet: ["repeat", "roll"],
  roll: ["roll"],
  flam: ["flam"],
  nudge: ["shift"],
  every: ["every"],
  accent: ["vel"],
};

export function clearDrumField(hit: Record<string, unknown>, kind: string): void {
  const keys = CLEAR_MAP[kind];
  if (!keys) return;
  for (const k of keys) delete hit[k];
}

export function sculptPadHumanize(initHuman: number, dy: number, dx: number): number {
  const delta = Math.round((-dy + dx * 0.7) / 1.4);
  return clamp(Math.round((initHuman || 0) + delta), 0, 100);
}

export function rampVelocityAt(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  cx: number,
  height: number
): number | null {
  const loX = Math.min(x0, x1);
  const hiX = Math.max(x0, x1);
  if (cx < loX || cx > hiX) return null;
  const v0 = clamp(1 - y0 / Math.max(1, height), 0.05, 1);
  const v1 = clamp(1 - y1 / Math.max(1, height), 0.05, 1);
  const leftVal = x0 <= x1 ? v0 : v1;
  const rightVal = x0 <= x1 ? v1 : v0;
  const u = (cx - loX) / Math.max(1, hiX - loX);
  return Math.max(1, Math.round((leftVal + (rightVal - leftVal) * u) * 127)) / 127;
}
