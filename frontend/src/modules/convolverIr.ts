import type { Recording } from "../audio/protocol";
import { clamp } from "../engine/values";
import { TAU } from "./fxShared";

const BLOCK = 256;
const MAX_PARTS = 96;
const BASE_PARTS = [28, 44, 20, 44, 72, 32];

function nextRand(state: { seed: number }): number {
  let x = state.seed;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.seed = x >>> 0;
  return state.seed / 2147483648 - 1;
}

function irSampleForSpace(space: number, raw: number, i: number, len: number, sr: number): number {
  const t = i / len;
  if (space === 0) {
    const chirp = Math.sin(TAU * (180 + 1600 * (1 - t) ** 2) * (i / sr));
    const env = Math.exp(-5.4 * t) * (1 + 0.35 * Math.sin(t * 48));
    return (raw * 0.65 + chirp * 0.35) * env;
  }
  if (space === 1) return raw * Math.min(1, i / (sr * 0.004)) * Math.exp(-5.2 * t);
  if (space === 2) {
    const tapStep = Math.max(1, Math.round(sr * 0.0041));
    const early = i < sr * 0.035 && i % tapStep < 3 ? 1.8 : 0.7;
    return raw * Math.exp(-6.8 * t) * early;
  }
  if (space === 5) {
    const gateEnd = Math.floor(len * 0.62);
    const env = i < gateEnd ? 1 - 0.18 * t : Math.exp(-42 * (t - 0.62));
    return raw * env;
  }
  const bloomSec = space === 4 ? 0.045 : 0.018;
  const decayRate = space === 4 ? 3.8 : 4.8;
  return raw * Math.min(1, i / (sr * bloomSec)) * Math.exp(-decayRate * t);
}

function synthIrChannel(
  len: number,
  space: number,
  damp: number,
  sr: number,
  seed: number
): Float32Array {
  const buf = new Float32Array(len);
  const rng = { seed };
  const alpha = 1 - Math.exp((-TAU * (15000 * 0.06 ** damp)) / sr);
  let lp = 0;
  let energy = 0;
  for (let i = 0; i < len; i++) {
    const sample = irSampleForSpace(space, nextRand(rng), i, len, sr);
    lp += alpha * (sample - lp);
    const shaped = space === 1 ? sample * 0.35 + lp * 0.65 : lp;
    buf[i] = shaped;
    energy += shaped * shaped;
  }
  const norm = energy > 1e-9 ? 0.62 / Math.sqrt(energy) : 1;
  for (let i = 0; i < len; i++) buf[i] *= norm;
  return buf;
}

export function synthStereoConvolverIr(
  space: number,
  size: number,
  damp: number,
  sr: number
): Recording {
  const sp = Math.round(clamp(space, 0, 5));
  const base = BASE_PARTS[sp] ?? 44;
  const activeParts = clamp(Math.round(base * (0.45 + 0.9 * size)), 8, MAX_PARTS);
  const len = activeParts * BLOCK;
  const left = synthIrChannel(len, sp, damp, sr, 0x13579bdf ^ (sp * 997));
  const right = synthIrChannel(len, sp, damp, sr, 0x2468ace1 ^ (sp * 1337));
  return { left, right, rate: sr };
}
