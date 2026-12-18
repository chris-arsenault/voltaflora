import type { Mapping, ModuleNode, Patch } from "./model";
import { actual, types } from "../modules/modules";
import { divisions, secondsFor } from "../modules/stereoFx";

function isParamDynamic(track: Patch, dest: string): boolean {
  if (track.mods.some((m: Mapping) => m.dest === dest)) return true;
  return track.lanes.some((group) => group.some((lane) => lane.on && lane.dest === dest));
}

export function nodeTailSeconds(n: ModuleNode, track: Patch, bpm: number): number {
  const safeBpm = Math.max(35, bpm || 120);
  if (n.t === "syncdelay") {
    if (isParamDynamic(track, n.id + ".Left") || isParamDynamic(track, n.id + ".Right")) {
      return secondsFor(divisions.length - 1, safeBpm) + 0.05;
    }
    const params = types.syncdelay.params;
    const leftIdx = actual(params.Left, n.p.Left);
    const rightIdx = actual(params.Right, n.p.Right);
    return Math.max(secondsFor(leftIdx, safeBpm), secondsFor(rightIdx, safeBpm)) + 0.05;
  }
  if (n.t === "delay") {
    if (isParamDynamic(track, n.id + ".Time")) return 0.95;
    return actual(types.delay.params.Time, n.p.Time) * 0.001 + 0.05;
  }
  return types[n.t].tailGap ?? 0;
}

export function computeQuietFrames(
  track: Patch,
  poly: Set<string>,
  bpm: number,
  sr: number,
  sharedSide: boolean
): number {
  let maxSeconds = 0.01;
  for (const n of track.nodes) {
    if (poly.has(n.id) === sharedSide) continue;
    const gap = nodeTailSeconds(n, track, bpm);
    if (gap > maxSeconds) maxSeconds = gap;
  }
  return Math.ceil(sr * maxSeconds);
}

export function hasFreeSequencer(track: Patch): boolean {
  return track.nodes.some((n: ModuleNode) => Boolean(n.seq) && n.t !== "busclock");
}

export function resolveSleepMode(
  track: Patch,
  isPad: boolean
): { sleep: boolean; verifyAtRest: boolean } {
  if (hasFreeSequencer(track)) return { sleep: false, verifyAtRest: false };
  if (track.settings.sleep === true) return { sleep: true, verifyAtRest: false };
  if (track.settings.sleep === false || !isPad) return { sleep: false, verifyAtRest: false };
  return { sleep: true, verifyAtRest: true };
}

interface TailSignal {
  v: number;
  l?: number;
  r?: number;
}

export interface SleepableVoice {
  slot: number;
  l: number;
  r: number;
  idle: boolean;
  idleChecked?: boolean;
  canSleep?: boolean;
  tail: TailSignal[];
}

export interface SleepablePart {
  a: number;
  b: number;
  peak: number;
  isPad?: boolean;
  verifyAtRest?: boolean;
  allVoicesChecked?: boolean;
  sharedQuietFrames: number;
  trackIdleChecked?: boolean;
  canTrackSleep?: boolean;
  everActive?: boolean;
  trackQuiet?: number;
  tap?: unknown;
  visuals?: unknown;
  family: { sleep: boolean; clock: number };
  events: { frame: number; local: number; pool: Array<{ state: string }> };
  stacks: SleepableVoice[];
}

function isVoiceSilent(voice: SleepableVoice): boolean {
  if (Math.abs(voice.l) > 1e-7 || Math.abs(voice.r) > 1e-7) return false;
  for (let i = 0; i < voice.tail.length; i++) {
    const sig = voice.tail[i];
    if (Math.abs(sig.v) > 1e-7 || Math.abs(sig.l || 0) > 1e-7 || Math.abs(sig.r || 0) > 1e-7) {
      return false;
    }
  }
  return true;
}

export function isVoiceIdleNow(
  voice: SleepableVoice,
  slotState: string,
  sleep: boolean,
  edit: boolean,
  verifyAtRest: boolean
): boolean {
  if (!sleep || !edit || slotState !== "idle") return false;
  if (!verifyAtRest) return true;
  if (!voice.idleChecked) return false;
  return Boolean(voice.canSleep);
}

function areAllSlotsIdle(pool: Array<{ state: string }>): boolean {
  for (let i = 0; i < pool.length; i++) {
    if (pool[i].state !== "idle") return false;
  }
  return true;
}

function updateVoiceRestChecks(part: SleepablePart): void {
  if (part.allVoicesChecked) return;
  const pool = part.events.pool;
  let allChecked = true;
  for (let i = 0; i < part.stacks.length; i++) {
    const voice = part.stacks[i];
    if (!voice.idleChecked) {
      if (pool[voice.slot].state === "idle") {
        voice.idleChecked = true;
        voice.canSleep = isVoiceSilent(voice);
      } else {
        allChecked = false;
      }
    }
  }
  part.allVoicesChecked = allChecked;
}

export function recordRestCheck(part: SleepablePart): void {
  const allIdle = areAllSlotsIdle(part.events.pool);
  if (!allIdle) part.everActive = true;
  if (part.verifyAtRest) updateVoiceRestChecks(part);
  if (!part.isPad || !part.family.sleep) return;
  if (!allIdle) {
    part.trackQuiet = 0;
    return;
  }
  const silentOut = Math.abs(part.a) <= 1e-6 && Math.abs(part.b) <= 1e-6;
  if (!part.trackIdleChecked) {
    part.trackIdleChecked = true;
    part.canTrackSleep = silentOut;
  }
  part.trackQuiet = silentOut ? (part.trackQuiet ?? 0) + 1 : 0;
}

export function invalidateRestCheck(part: SleepablePart | undefined): void {
  if (!part) return;
  part.trackIdleChecked = false;
  part.allVoicesChecked = false;
  part.trackQuiet = 0;
  for (const voice of part.stacks) voice.idleChecked = false;
}

export function canSkipPadTrack(part: SleepablePart, fired: boolean): boolean {
  if (!part.isPad || fired || !part.canTrackSleep || part.tap || part.visuals) return false;
  const pool = part.events.pool;
  for (let i = 0; i < pool.length; i++) {
    if (pool[i].state !== "idle") return false;
  }
  if (!part.everActive) return true;
  return (part.trackQuiet ?? 0) >= part.sharedQuietFrames;
}

export function stepSleepingPadTrack(part: SleepablePart, localFrame: number): void {
  part.family.clock++;
  part.events.local = localFrame;
  part.events.frame++;
  part.a = 0;
  part.b = 0;
  part.peak *= 0.9999;
}
