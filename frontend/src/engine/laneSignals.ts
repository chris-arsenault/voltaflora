import type { Signal } from "./model";

export const laneTypes = {
  Trigger: "trigger",
  Gate: "gate",
  Pitch: "pitch",
  Velocity: "velocity",
  Chance: "cv",
  Ratchets: "integer",
  Index: "integer",
  Nudge: "cv",
  Event: "event",
};
export const leadTypes = { Pitch: "pitch", Velocity: "velocity", Gate: "gate", Trigger: "trigger" };
export const heldPrefixes = ["mainHeld", "inst2Held", "inst3Held", "inst4Held"] as const;

export function heldPrefix(index: number): string {
  return index === 0 ? "mainHeld" : "inst" + (index + 1) + "Held";
}

export function isHeldPrefix(id: string): boolean {
  return /^(mainHeld|inst[2-4]Held)$/.test(id);
}

export function heldInstrumentIndex(id: string): number {
  if (id === "mainHeld") return 0;
  if (/^inst[2-4]Held$/.test(id)) return Number(id.slice(4, 5)) - 1;
  return -1;
}

export function lanePorts(count = 32, instCount = 4): Record<string, string> {
  const ports: Record<string, string> = {};
  const limit = Math.max(1, Math.min(heldPrefixes.length, instCount));
  for (let h = 0; h < limit; h++) {
    const prefix = heldPrefixes[h];
    for (const [key, type] of Object.entries(leadTypes)) ports[prefix + "." + key] = type;
  }
  for (let i = 1; i <= count; i++) {
    const prefix = "pad" + i;
    for (const [key, type] of Object.entries(laneTypes)) ports[prefix + "." + key] = type;
  }
  return ports;
}

export const allLanes = lanePorts();

export function signalBank(): Record<string, Signal> {
  return Object.fromEntries(Object.keys(allLanes).map((k) => [k, { v: 0 }])) as Record<
    string,
    Signal
  >;
}

export function attachLane(bank: Record<string, Signal>, index: number): Record<string, Signal> {
  return Object.fromEntries(
    Object.keys(laneTypes).map((k) => [k, bank["pad" + (index + 1) + "." + k]])
  );
}

interface HitRowLike {
  signals: Record<string, Signal & Record<string, unknown>>;
  fired?: boolean;
  silent: boolean;
  age: number;
  vol: number;
  event: { duration: number; pitch?: number; id: number };
  hit?: { chance: number; repeat?: number; index?: number; shift?: number };
}

function canSkipIdleHitPublish(
  d: HitRowLike,
  sr: number,
  b: Record<string, Signal & Record<string, unknown>>,
  e: Signal & Record<string, unknown>
): boolean {
  if (d.fired) return false;
  const expired = d.silent || (d.age >= 0.002 && d.age * sr >= d.event.duration);
  return expired && e.v === 0 && b.Trigger.v === 0 && !e.changed;
}

function applyFiredHitPayload(
  b: Record<string, Signal & Record<string, unknown>>,
  e: Signal & Record<string, unknown>,
  d: HitRowLike,
  hit: NonNullable<HitRowLike["hit"]>
): void {
  b.Pitch.v = (e.pitch as number) = d.event.pitch ?? 60;
  b.Velocity.v = (e.vel as number) = d.vol;
  e.id = d.event.id;
  b.Chance.v = hit.chance / 100;
  b.Ratchets.v = hit.repeat ?? 1;
  b.Index.v = hit.index ?? 0;
  b.Nudge.v = (hit.shift ?? 0) / 240;
}

export function publishHit(d: HitRowLike, sr: number): void {
  const b = d.signals;
  const e = b.Event;
  if (canSkipIdleHitPublish(d, sr, b, e)) return;
  const high = +(!d.silent && d.age * sr < d.event.duration);
  b.Trigger.v = +(!d.silent && d.age < 0.002);
  e.changed = high !== e.v || Boolean(high && d.fired);
  b.Gate.v = e.v = high;
  if (d.fired && !d.silent && d.hit) applyFiredHitPayload(b, e, d, d.hit);
}

interface HeldVoice {
  started?: number;
  performance: { bus: Record<string, { v: number }> };
}

function newestHeldVoice(part: { stacks: HeldVoice[] }): HeldVoice | undefined {
  let newest: HeldVoice | undefined;
  for (const v of part.stacks) {
    if (v.performance.bus.Gate.v && (!newest || (v.started ?? 0) > (newest.started ?? 0))) {
      newest = v;
    }
  }
  return newest;
}

export function publishLead(
  bank: Record<string, Signal>,
  part: { stacks: HeldVoice[] } | null | undefined,
  prefix = "mainHeld",
  silent = false
): void {
  const newest = !silent && part ? newestHeldVoice(part) : undefined;
  bank[prefix + ".Gate"].v = +Boolean(newest);
  bank[prefix + ".Trigger"].v = newest ? newest.performance.bus.Trigger.v : 0;
  if (newest) {
    bank[prefix + ".Pitch"].v = newest.performance.bus.Pitch.v;
    bank[prefix + ".Velocity"].v = newest.performance.bus.Velocity.v;
  }
}
