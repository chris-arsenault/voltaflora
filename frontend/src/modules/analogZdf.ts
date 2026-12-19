import { clamp } from "../engine/values";
import type { AnalogFilterCircuit } from "./analog";

export interface ZdfOutputs {
  out: number;
  high: number;
  band: number;
  notch: number;
}

function fastTanh(x: number): number {
  if (x > 4.5) return 1;
  if (x < -4.5) return -1;
  const x2 = x * x;
  return (
    (x * (135135 + x2 * (17325 + x2 * (378 + x2)))) /
    (135135 + x2 * (62370 + x2 * (3150 + x2 * 28)))
  );
}

function diodeClip(x: number): number {
  if (x >= 0) return fastTanh(x * 1.35) * 0.82;
  return fastTanh(x * 0.95) * 1.08;
}

function selectModeTap(
  mode: number,
  lp: number,
  bp: number,
  hp: number,
  notch: number,
  ladderLp: number
): number {
  if (mode === 1) return bp;
  if (mode === 2) return hp;
  if (mode === 3) return notch;
  if (mode === 4) return lp - hp;
  if (mode === 5) return ladderLp;
  return lp;
}

function stepTransistorLadder(
  s: Float64Array,
  x: number,
  g: number,
  res: number,
  warmth: number,
  out: ZdfOutputs
): void {
  const G = g / (1 + g);
  const G2 = G * G;
  const G3 = G2 * G;
  const G4 = G2 * G2;
  const k = 4.05 * res;
  const tail = (1 - G) * (s[0] * G3 + s[1] * G2 + s[2] * G + s[3]);
  const bassComp = 1 + k * (0.28 + 0.32 * warmth);
  const drive = 1 + 1.45 * warmth;
  const u = fastTanh(((x * bassComp - k * fastTanh(tail)) / (1 + k * G4)) * drive) / drive;
  let v = u;
  const poles = [u, 0, 0, 0, 0];
  for (let i = 0; i < 4; i++) {
    const delta = G * (v - s[i]);
    const y = s[i] + delta;
    s[i] = y + delta;
    v = i < 3 ? fastTanh(y * (1 + 0.55 * warmth)) : y;
    poles[i + 1] = v;
  }
  const lp2 = poles[2];
  const bp2 = 2 * (poles[1] - poles[2]);
  const hp2 = poles[0] - 2 * poles[1] + poles[2];
  out.out = poles[4];
  out.band = bp2;
  out.high = hp2;
  out.notch = hp2 + lp2;
}

function stepOtaCascade(
  s: Float64Array,
  x: number,
  g: number,
  res: number,
  warmth: number,
  out: ZdfOutputs
): void {
  const G = g / (1 + g);
  const G2 = G * G;
  const G4 = G2 * G2;
  const k = 3.92 * res;
  const tail = (1 - G) * (s[0] * G * G2 + s[1] * G2 + s[2] * G + s[3]);
  const fb = fastTanh(tail * (1 + 0.4 * warmth));
  const comp = 1 + k * (0.34 + 0.25 * warmth);
  let v = (x * comp - k * fb) / (1 + k * G4);
  let p1 = 0;
  let p2 = 0;
  const stageDrive = 1 + 0.85 * warmth;
  for (let i = 0; i < 4; i++) {
    const diff = fastTanh((v - s[i]) * stageDrive) / stageDrive;
    const delta = G * diff;
    v = s[i] + delta;
    s[i] = v + delta;
    if (i === 0) p1 = v;
    if (i === 1) p2 = v;
  }
  out.out = v;
  out.band = 2 * (p1 - p2);
  out.high = x - 2 * p1 + p2;
  out.notch = out.high + p2;
}

function stepMs20SallenKey(
  s: Float64Array,
  x: number,
  g: number,
  res: number,
  warmth: number,
  out: ZdfOutputs
): void {
  const G = g / (1 + g);
  const k = 2.04 * res;
  const drive = 1 + 1.8 * warmth;
  const prevBp = s[4];
  const fbClip = diodeClip(k * prevBp * drive) / drive;
  const denom = Math.max(0.18, 1 - k * G * (1 - G) * 0.85);
  const u = (fastTanh(x * (1 + 0.7 * warmth)) + fbClip * (1 - G)) / denom;
  const d1 = G * (u - s[0]);
  const y1 = s[0] + d1;
  s[0] = y1 + d1;
  const y1Sat = fastTanh(y1 * (1 + 0.6 * warmth));
  const d2 = G * (y1Sat + fbClip - s[1]);
  const y2 = s[1] + d2;
  s[1] = y2 + d2;
  const bp = y1Sat - y2;
  s[4] = bp;
  const hp = u - y1Sat - bp;
  out.out = y2;
  out.band = bp;
  out.high = hp;
  out.notch = hp + y2;
}

function stepSemSvf(
  s: Float64Array,
  x: number,
  g: number,
  res: number,
  warmth: number,
  out: ZdfOutputs
): void {
  const damp = 2 - 1.95 * res;
  const drive = 1 + 1.35 * warmth;
  const hp = (fastTanh(x * (1 + 0.45 * warmth)) - (damp + g) * s[2] - s[3]) / (1 + g * (damp + g));
  const v1 = g * hp;
  const bpRaw = v1 + s[2];
  const bp = fastTanh(bpRaw * drive) / drive;
  s[2] = bp + v1;
  const v2 = g * bp;
  const lp = fastTanh((v2 + s[3]) * (1 + 0.35 * warmth));
  s[3] = lp + v2;
  out.out = lp;
  out.band = bp;
  out.high = fastTanh(hp);
  out.notch = out.high + lp;
}

export interface AnalogZdfCell {
  process(
    x: number,
    cutHz: number,
    resNorm: number,
    mode: number,
    warmth: number,
    circuit: AnalogFilterCircuit
  ): ZdfOutputs;
}

export function createAnalogZdfCell(sr: number): AnalogZdfCell {
  const stages = new Float64Array(5);
  const taps: ZdfOutputs = { out: 0, high: 0, band: 0, notch: 0 };
  const oversampledSr = sr * 2;
  let prevIn = 0;
  let cachedCut = NaN;
  let cachedG = 0;

  function runSingleStep(
    sample: number,
    g: number,
    res: number,
    warmth: number,
    circuit: AnalogFilterCircuit
  ): void {
    if (circuit === "Ladder") stepTransistorLadder(stages, sample, g, res, warmth, taps);
    else if (circuit === "MS20") stepMs20SallenKey(stages, sample, g, res, warmth, taps);
    else if (circuit === "SEM") stepSemSvf(stages, sample, g, res, warmth, taps);
    else stepOtaCascade(stages, sample, g, res, warmth, taps);
  }

  return {
    process(x, cutHz, resNorm, mode, warmth, circuit) {
      const safeCut = clamp(cutHz, 20, sr * 0.45);
      if (safeCut !== cachedCut) {
        cachedCut = safeCut;
        cachedG = Math.tan((Math.PI * safeCut) / oversampledSr);
      }
      const res = clamp(resNorm, 0, 1);
      const mid = (prevIn + x) * 0.5;
      prevIn = x;
      runSingleStep(mid, cachedG, res, warmth, circuit);
      const midLp = taps.out;
      const midBp = taps.band;
      const midHp = taps.high;
      const midNotch = taps.notch;
      runSingleStep(x, cachedG, res, warmth, circuit);
      const lp = (midLp + taps.out) * 0.5;
      const bp = (midBp + taps.band) * 0.5;
      const hp = (midHp + taps.high) * 0.5;
      const notch = (midNotch + taps.notch) * 0.5;
      taps.high = hp;
      taps.band = bp;
      taps.notch = notch;
      taps.out = selectModeTap(mode, lp, bp, hp, notch, lp);
      return taps;
    },
  };
}

export function applyAnalogFilterStep(
  state: Record<string, number>,
  zdf: AnalogZdfCell,
  x: number,
  cut: number,
  res: number,
  mode: number,
  warmth: number,
  circuit: AnalogFilterCircuit
): number {
  const taps = zdf.process(x, cut, res, mode, warmth, circuit);
  state.high = taps.high;
  state.band = taps.band;
  state.notch = taps.notch;
  state.prev = x;
  return taps.out;
}

export function computeKeytrackedCv(
  cv: number,
  amount: number,
  pitch: number,
  track: number
): { effCv: number; effAmount: number } {
  const trackOct = pitch !== 60 ? ((pitch - 60) / 12) * track : 0;
  const effAmount = amount || (trackOct ? 0.2 : 0);
  const effCv = effAmount ? cv + trackOct / (effAmount * 5) : 0;
  return { effCv, effAmount };
}

export function analogPlotMeta(rawAnalog: unknown, mode: number) {
  const cfg =
    rawAnalog && typeof rawAnalog === "object"
      ? (rawAnalog as { on?: boolean; circuit?: string })
      : null;
  if (!cfg?.on) {
    return { fourPole: mode === 5, stroke: "#c3a1ff", text: "#ddd2ff", prefix: "" };
  }
  const circuit = cfg.circuit ?? "OTA";
  const fourPoleCircuit = circuit === "OTA" || circuit === "Ladder";
  return {
    fourPole: mode === 5 || (fourPoleCircuit && mode === 0),
    stroke: "#ffbf87",
    text: "#ffe2c4",
    prefix: circuit + " · ",
  };
}
