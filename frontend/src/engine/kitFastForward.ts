import type { ManagedPart } from "./dsp/partStep";
import { num } from "./dsp/standalonePackets";
import type { KitRowSlot } from "./kitSchedule";
import { publishHit } from "./laneSignals";
import type { Signal } from "./model";
import { canSkipPadTrack } from "./padSleep";

function shouldRenderLegacyRow(d: KitRowSlot): boolean {
  if (d.part || d.silent || d.row.target) return false;
  return d.age < 0.75 || Boolean(d.row.insert?.length);
}

function canRowFastForwardHitFree(
  d: KitRowSlot,
  pattern: number,
  absBarStart: number,
  absBarEnd: number
): boolean {
  if (shouldRenderLegacyRow(d) || pattern !== d.number || !d.events) return false;
  const t0 = absBarStart % d.span;
  const t1 = absBarEnd % d.span;
  if (t0 < d.prev || t1 < t0) return false;
  if (Math.floor(absBarStart / d.span) !== Math.floor(absBarEnd / d.span)) return false;
  return d.next >= d.events.length || d.events[d.next].start > t1 + 0.000001;
}

function rowEffectiveAge(kit: readonly KitRowSlot[], idx: number, fallback: number): number {
  if (idx >= kit.length) return fallback;
  return kit[idx].silent ? 9 : kit[idx].age;
}

function rowAgeStep(kit: readonly KitRowSlot[], idx: number, invSr: number): number {
  return idx < kit.length && !kit[idx].silent ? invSr : 0;
}

function fillFastDrBuffer(
  kit: readonly KitRowSlot[],
  frames: number,
  invSr: number,
  dr: number[],
  drBuf: Float64Array
): void {
  const a0 = rowEffectiveAge(kit, 0, dr[0]);
  const a1 = rowEffectiveAge(kit, 1, dr[1]);
  const a2 = rowEffectiveAge(kit, 2, dr[2]);
  const s0 = rowAgeStep(kit, 0, invSr);
  const s1 = rowAgeStep(kit, 1, invSr);
  const s2 = rowAgeStep(kit, 2, invSr);
  for (let f = 0; f < frames; f++) {
    const off = f * 3;
    drBuf[off] = a0 + f * s0;
    drBuf[off + 1] = a1 + f * s1;
    drBuf[off + 2] = a2 + f * s2;
  }
  const lastOff = (frames - 1) * 3;
  if (kit.length > 0) dr[0] = drBuf[lastOff];
  if (kit.length > 1) dr[1] = drBuf[lastOff + 1];
  if (kit.length > 2) dr[2] = drBuf[lastOff + 2];
}

export function tryFastForwardHitFreeKitBlock(
  kit: KitRowSlot[],
  pattern: number,
  sr: number,
  absBarStart: number,
  absBarEnd: number,
  frames: number,
  dr: number[],
  drBuf: Float64Array,
  kitLBuf: Float64Array,
  kitRBuf: Float64Array,
  allFiredBits: Uint32Array
): boolean {
  if (frames < 2) return false;
  for (let j = 0; j < kit.length; j++) {
    if (!canRowFastForwardHitFree(kit[j], pattern, absBarStart, absBarEnd)) return false;
  }
  const invSr = 1 / sr;
  fillFastDrBuffer(kit, frames, invSr, dr, drBuf);
  kitLBuf.fill(0, 0, frames);
  kitRBuf.fill(0, 0, frames);
  allFiredBits.fill(0, 0, frames);
  for (let j = 0; j < kit.length; j++) {
    const d = kit[j];
    const age0 = d.age;
    d.fired = false;
    d.prev = absBarEnd % d.span;
    d.age = age0 + (frames - 2) * invSr;
    publishHit(d, sr);
    d.age = age0 + (frames - 1) * invSr;
    publishHit(d, sr);
    d.age = age0 + frames * invSr;
  }
  return true;
}

export function captureGlobalPadFrame(
  bank: Record<string, Signal>,
  padSnapshotKeys: readonly string[],
  globalSnapshots: Map<string, Float64Array>,
  frame: number
): void {
  for (let i = 0; i < padSnapshotKeys.length; i++) {
    const key = padSnapshotKeys[i];
    if (key.endsWith(":pkt")) {
      const cell = (bank[key.slice(0, -4)] ?? {}) as unknown as Record<string, unknown>;
      const dst = globalSnapshots.get(key)!;
      const off = frame * 7;
      dst[off] = num(cell.v);
      dst[off + 1] = num(cell.id);
      dst[off + 2] = cell.changed ? 1 : 0;
      dst[off + 3] = num(cell.frame ?? cell.time);
      dst[off + 4] = num(cell.count) | 0;
      dst[off + 5] = num(cell.pitch, 60);
      dst[off + 6] = num(cell.vel);
    } else {
      globalSnapshots.get(key)![frame] = num(bank[key]?.v);
    }
  }
}

export function fastForwardSleepingPad(
  part: ManagedPart,
  frames: number,
  endLocalWall: number,
  delta: number
): boolean {
  if (!canSkipPadTrack(part, false)) return false;
  part.family.clock += frames;
  part.events.local = Math.floor(endLocalWall / delta + 1e-5);
  part.events.frame += frames;
  part.a = 0;
  part.b = 0;
  part.peak *= Math.pow(0.9999, frames);
  return true;
}
