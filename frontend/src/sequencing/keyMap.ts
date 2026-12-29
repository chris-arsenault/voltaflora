import type { Note } from "../engine/model";
import { mod12, qp, scales } from "./scales";

export const SCALE_NAMES: readonly string[] = Object.keys(scales);
export type ScaleName = (typeof SCALE_NAMES)[number];

export interface KeySpec {
  root: number | string;
  scale: ScaleName;
}

export interface ResolvedKey {
  root: number;
  scale: ScaleName;
}

export type RemapMode = "degree" | "nearest";

const CANONICAL_ROOTS = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;

const ROOT_ALIASES: Record<string, number> = {
  c: 0,
  "b#": 0,
  "c#": 1,
  db: 1,
  d: 2,
  "d#": 3,
  eb: 3,
  e: 4,
  fb: 4,
  f: 5,
  "e#": 5,
  "f#": 6,
  gb: 6,
  g: 7,
  "g#": 8,
  ab: 8,
  a: 9,
  "a#": 10,
  bb: 10,
  b: 11,
  cb: 11,
};

const LETTER_SEMITONES: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

// Krumhansl-Schmuckler tonal key profiles (major and minor).
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function clampPitch(p: number): number {
  return qp(Math.max(0, Math.min(127, p)));
}

function isValidRootInt(root: unknown): root is number {
  return typeof root === "number" && Number.isInteger(root) && root >= 0 && root <= 11;
}

function isValidScaleName(scale: unknown): scale is ScaleName {
  return typeof scale === "string" && Object.hasOwn(scales, scale);
}

export function parseRoot(root: number | string): number {
  if (typeof root === "number") {
    if (isValidRootInt(root)) return root;
    throw new Error(`Invalid root ${String(root)}: expected an integer 0–11 or a note name.`);
  }
  if (typeof root === "string") {
    const normalized = root.trim().replaceAll("♯", "#").replaceAll("♭", "b").toLowerCase();
    if (Object.hasOwn(ROOT_ALIASES, normalized)) return ROOT_ALIASES[normalized];
  }
  throw new Error(`Invalid root "${String(root)}": expected 0–11 or a note name (C..B).`);
}

export function formatRoot(root: number): string {
  if (!isValidRootInt(root)) {
    throw new Error(`Invalid root ${String(root)}: expected an integer 0–11.`);
  }
  return CANONICAL_ROOTS[root];
}

export function normalizeKeySpec(spec: KeySpec): ResolvedKey {
  if (!spec || typeof spec !== "object") {
    throw new Error("Invalid key specification: expected { root, scale }.");
  }
  const root = parseRoot(spec.root);
  if (!isValidScaleName(spec.scale)) {
    throw new Error(
      `Unknown scale "${String(spec.scale)}". Valid scales: ${SCALE_NAMES.join(", ")}`
    );
  }
  return { root, scale: spec.scale };
}

export function parseKeyText(raw: string): ResolvedKey {
  const trimmed = raw.trim();
  const splitIdx = trimmed.search(/\s/);
  if (splitIdx < 0) {
    throw new Error('Expected "Key <Root> <Scale>" (e.g. Key D Minor).');
  }
  const rootToken = trimmed.slice(0, splitIdx);
  const scale = trimmed.slice(splitIdx).trim();
  const root: number | string = /^-?\d+$/.test(rootToken) ? Number(rootToken) : rootToken;
  return normalizeKeySpec({ root, scale });
}

export function formatKeyText(key: ResolvedKey): string {
  const resolved = normalizeKeySpec(key);
  return `${formatRoot(resolved.root)} ${resolved.scale}`;
}

export function keysEqual(
  a: ResolvedKey | null | undefined,
  b: ResolvedKey | null | undefined
): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  return a.root === b.root && a.scale === b.scale;
}

function accidentalSemitones(acc: string): number {
  if (!acc) return 0;
  return acc === "#" || acc === "♯" ? 1 : -1;
}

function validateMidiRange(value: number, raw: number | string): number {
  if (!Number.isFinite(value) || value < 0 || value > 127) {
    throw new Error(`Pitch "${String(raw)}" is outside MIDI range 0–127.`);
  }
  return qp(value);
}

export function parseNotePitch(input: number | string): number {
  if (typeof input === "number") return validateMidiRange(input, input);
  if (typeof input !== "string") {
    throw new Error(`Invalid pitch "${String(input)}": expected MIDI number or note name.`);
  }
  const trimmed = input.trim();
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    return validateMidiRange(Number(trimmed), input);
  }
  const match = /^([A-G])([#b♯♭]?)(-?\d+)(?:([+-]\d+(?:\.\d+)?)c)?$/i.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid pitch "${input}": use C4, F#3, Bb5, E4-50c, or MIDI 0–127.`);
  }
  const base =
    (Number(match[3]) + 1) * 12 +
    LETTER_SEMITONES[match[1].toUpperCase()] +
    accidentalSemitones(match[2]);
  const cents = match[4] ? Number(match[4]) / 100 : 0;
  return validateMidiRange(base + cents, input);
}

export function degreeToPitch(degree: number, key: ResolvedKey, octave = 4): number {
  if (!Number.isInteger(degree)) {
    throw new Error(`Invalid scale degree ${String(degree)}: expected a finite integer.`);
  }
  if (!Number.isInteger(octave) || octave < -1 || octave > 9) {
    throw new Error(`Invalid octave ${String(octave)}: expected an integer from -1 to 9.`);
  }
  const resolved = normalizeKeySpec(key);
  const steps = scales[resolved.scale];
  const len = steps.length;
  const octOffset = Math.floor(degree / len);
  const idx = ((degree % len) + len) % len;
  return clampPitch((octave + 1 + octOffset) * 12 + resolved.root + steps[idx]);
}

function pickCloserCandidate(
  cand: number,
  target: number,
  best: { pitch: number; dist: number }
): void {
  if (cand < 0 || cand > 127) return;
  const dist = Math.abs(cand - target);
  if (dist < best.dist - 1e-6 || (Math.abs(dist - best.dist) <= 1e-6 && cand < best.pitch)) {
    best.dist = dist;
    best.pitch = cand;
  }
}

export function snapPitchToScale(pitch: number, key: ResolvedKey): number {
  if (!Number.isFinite(pitch)) {
    throw new Error(`Invalid pitch ${String(pitch)}: expected a finite number.`);
  }
  const resolved = normalizeKeySpec(key);
  const target = Math.max(0, Math.min(127, pitch));
  const steps = scales[resolved.scale];
  const baseOct = Math.floor((target - resolved.root) / 12);
  const best = { pitch: clampPitch(target), dist: Infinity };
  for (let oct = baseOct - 1; oct <= baseOct + 1; oct++) {
    for (const step of steps) {
      pickCloserCandidate(qp(oct * 12 + resolved.root + step), target, best);
    }
  }
  return best.pitch;
}

function shortestRootDelta(fromRoot: number, toRoot: number): number {
  return ((toRoot - fromRoot + 18) % 12) - 6;
}

function locateScaleStep(steps: ReadonlyArray<number>, pc: number): { idx: number; acc: number } {
  const exactIdx = steps.findIndex((step) => Math.abs(step - pc) < 1e-4);
  if (exactIdx >= 0) return { idx: exactIdx, acc: 0 };
  let lo = 0;
  for (let i = 1; i < steps.length; i++) {
    if (steps[i] <= pc) lo = i;
  }
  return { idx: lo, acc: pc - steps[lo] };
}

function decomposeRelativePitch(pitch: number, root: number): { oct: number; pc: number } {
  const rel = pitch - root;
  let oct = Math.floor(rel / 12);
  let pc = qp(rel - oct * 12);
  if (pc >= 12) {
    oct += 1;
    pc = 0;
  }
  return { oct, pc };
}

function isUniversalGrid(scale: ScaleName): boolean {
  return scale === "Chromatic" || scale === "Quarter-tone";
}

export function remapPitch(
  pitch: number,
  from: ResolvedKey,
  to: ResolvedKey,
  mode: RemapMode = "degree"
): number {
  if (!Number.isFinite(pitch)) {
    throw new Error(`Invalid pitch ${String(pitch)}: expected a finite number.`);
  }
  const src = normalizeKeySpec(from);
  const dst = normalizeKeySpec(to);
  if (keysEqual(src, dst)) return clampPitch(pitch);
  const rootDelta = shortestRootDelta(src.root, dst.root);
  if (mode === "nearest") return snapPitchToScale(pitch + rootDelta, dst);
  if (mode !== "degree") {
    throw new Error(`Unknown remap mode "${String(mode)}": expected "degree" or "nearest".`);
  }
  const { oct, pc } = decomposeRelativePitch(pitch, src.root);
  const targetBase = src.root + oct * 12 + rootDelta;
  if (isUniversalGrid(src.scale) || isUniversalGrid(dst.scale)) {
    return snapPitchToScale(targetBase + pc, dst);
  }
  const srcSteps = scales[src.scale];
  const dstSteps = scales[dst.scale];
  const { idx, acc } = locateScaleStep(srcSteps, pc);
  const dstIdx =
    srcSteps.length === dstSteps.length
      ? idx
      : Math.min(dstSteps.length - 1, Math.floor((idx * dstSteps.length) / srcSteps.length));
  return clampPitch(targetBase + dstSteps[dstIdx] + acc);
}

interface TonicCues {
  firstPc: number;
  bassPc: number;
  lastPc: number;
}

function buildPitchHistogram(notes: ReadonlyArray<Note>): { hist: number[]; cues: TonicCues } {
  const hist = new Array<number>(12).fill(0);
  let firstStart = Infinity;
  let firstPitch = Infinity;
  let bassPitch = Infinity;
  let lastEnd = -Infinity;
  let lastPitch = Infinity;
  for (const [start, pitch, dur, vel] of notes) {
    const pc = Math.round(mod12(pitch)) % 12;
    hist[pc] += Math.max(0.05, dur) * Math.max(0.05, vel);
    if (start < firstStart || (start === firstStart && pitch < firstPitch)) {
      firstStart = start;
      firstPitch = pitch;
    }
    if (pitch < bassPitch) bassPitch = pitch;
    const end = start + dur;
    if (end > lastEnd || (end === lastEnd && pitch < lastPitch)) {
      lastEnd = end;
      lastPitch = pitch;
    }
  }
  return {
    hist,
    cues: {
      firstPc: Math.round(mod12(firstPitch)) % 12,
      bassPc: Math.round(mod12(bassPitch)) % 12,
      lastPc: Math.round(mod12(lastPitch)) % 12,
    },
  };
}

function profileCorrelation(
  hist: ReadonlyArray<number>,
  profile: ReadonlyArray<number>,
  root: number
): number {
  let meanH = 0;
  let meanP = 0;
  for (let i = 0; i < 12; i++) {
    meanH += hist[(root + i) % 12];
    meanP += profile[i];
  }
  meanH /= 12;
  meanP /= 12;
  let num = 0;
  let denH = 0;
  let denP = 0;
  for (let i = 0; i < 12; i++) {
    const dh = hist[(root + i) % 12] - meanH;
    const dp = profile[i] - meanP;
    num += dh * dp;
    denH += dh * dh;
    denP += dp * dp;
  }
  const denom = Math.sqrt(denH * denP);
  return denom > 0 ? num / denom : 0;
}

function tonicBonus(root: number, cues: TonicCues): number {
  let bonus = 0;
  if (root === cues.bassPc) bonus += 0.08;
  if (root === cues.firstPc) bonus += 0.06;
  if (root === cues.lastPc) bonus += 0.04;
  return bonus;
}

export function inferKeyFromNotes(notes: ReadonlyArray<Note>, fallback?: ResolvedKey): ResolvedKey {
  if (!notes.length) {
    return fallback ? normalizeKeySpec(fallback) : { root: 0, scale: "Minor" };
  }
  const { hist, cues } = buildPitchHistogram(notes);
  let bestKey: ResolvedKey = { root: 0, scale: "Minor" };
  let bestScore = -Infinity;
  const candidates: ReadonlyArray<readonly [ScaleName, ReadonlyArray<number>]> = [
    ["Major", MAJOR_PROFILE],
    ["Minor", MINOR_PROFILE],
  ];
  for (let root = 0; root < 12; root++) {
    const bonus = tonicBonus(root, cues);
    for (const [scale, profile] of candidates) {
      const score = profileCorrelation(hist, profile, root) + bonus;
      if (score > bestScore) {
        bestScore = score;
        bestKey = { root, scale };
      }
    }
  }
  return bestKey;
}

export function resolveTrackSourceKey(track: {
  key?: ResolvedKey;
  gen?: { root?: number; scale?: string };
  notes?: Note[][];
}): ResolvedKey {
  if (track.key && isValidRootInt(track.key.root) && isValidScaleName(track.key.scale)) {
    return { root: track.key.root, scale: track.key.scale };
  }
  if (track.gen && isValidRootInt(track.gen.root) && isValidScaleName(track.gen.scale)) {
    return { root: track.gen.root, scale: track.gen.scale };
  }
  return inferKeyFromNotes(track.notes?.[0] ?? []);
}
