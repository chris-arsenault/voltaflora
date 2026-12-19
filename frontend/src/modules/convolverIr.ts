import { clamp } from "../engine/values";
import { TAU } from "./fxShared";

const BLOCK = 256;
const FFT_N = 512;
const BINS = FFT_N / 2 + 1;
const MAX_PARTS = 96;

const bitRev = new Uint16Array(FFT_N);
const twCos = new Float32Array(FFT_N / 2);
const twSin = new Float32Array(FFT_N / 2);

for (let i = 0; i < FFT_N; i++) {
  let x = i;
  let r = 0;
  for (let b = 0; b < 9; b++) {
    r = (r << 1) | (x & 1);
    x >>>= 1;
  }
  bitRev[i] = r;
}
for (let i = 0; i < FFT_N / 2; i++) {
  const a = (-TAU * i) / FFT_N;
  twCos[i] = Math.cos(a);
  twSin[i] = Math.sin(a);
}

function fftInPlace(re: Float32Array, im: Float32Array, inverse: boolean): void {
  for (let i = 0; i < FFT_N; i++) {
    const j = bitRev[i];
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  const sign = inverse ? -1 : 1;
  for (let len = 2; len <= FFT_N; len <<= 1) {
    const half = len >> 1;
    const step = FFT_N / len;
    for (let i = 0; i < FFT_N; i += len) {
      for (let k = 0; k < half; k++) {
        const idx = k * step;
        const wr = twCos[idx];
        const wi = sign * twSin[idx];
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + half] * wr - im[i + k + half] * wi;
        const vIm = re[i + k + half] * wi + im[i + k + half] * wr;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
      }
    }
  }
  if (inverse) {
    const invN = 1 / FFT_N;
    for (let i = 0; i < FFT_N; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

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
  buf: Float32Array,
  len: number,
  space: number,
  damp: number,
  sr: number,
  seed: number
): void {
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
}

interface ConvolverChannel {
  inBuf: Float32Array;
  outBuf: Float32Array;
  overlap: Float32Array;
  fdlRe: Float32Array[];
  fdlIm: Float32Array[];
  irRe: Float32Array[];
  irIm: Float32Array[];
}

interface ScratchBuffers {
  fftRe: Float32Array;
  fftIm: Float32Array;
  accRe: Float32Array;
  accIm: Float32Array;
  irScratch: Float32Array;
}

function createChannel(): ConvolverChannel {
  return {
    inBuf: new Float32Array(BLOCK),
    outBuf: new Float32Array(BLOCK),
    overlap: new Float32Array(BLOCK),
    fdlRe: Array.from({ length: MAX_PARTS }, () => new Float32Array(BINS)),
    fdlIm: Array.from({ length: MAX_PARTS }, () => new Float32Array(BINS)),
    irRe: Array.from({ length: MAX_PARTS }, () => new Float32Array(BINS)),
    irIm: Array.from({ length: MAX_PARTS }, () => new Float32Array(BINS)),
  };
}

function loadIrChannel(
  ch: ConvolverChannel,
  sc: ScratchBuffers,
  parts: number,
  space: number,
  damp: number,
  sr: number,
  seed: number
): void {
  const len = parts * BLOCK;
  synthIrChannel(sc.irScratch, len, space, damp, sr, seed);
  for (let p = 0; p < parts; p++) {
    sc.fftRe.fill(0);
    sc.fftIm.fill(0);
    const start = p * BLOCK;
    for (let i = 0; i < BLOCK; i++) sc.fftRe[i] = sc.irScratch[start + i];
    fftInPlace(sc.fftRe, sc.fftIm, false);
    ch.irRe[p].set(sc.fftRe.subarray(0, BINS));
    ch.irIm[p].set(sc.fftIm.subarray(0, BINS));
  }
}

function convolveChannelBlock(
  ch: ConvolverChannel,
  sc: ScratchBuffers,
  fdlHead: number,
  activeParts: number
): void {
  sc.fftRe.fill(0);
  sc.fftIm.fill(0);
  sc.fftRe.set(ch.inBuf, 0);
  fftInPlace(sc.fftRe, sc.fftIm, false);
  ch.fdlRe[fdlHead].set(sc.fftRe.subarray(0, BINS));
  ch.fdlIm[fdlHead].set(sc.fftIm.subarray(0, BINS));

  sc.accRe.fill(0);
  sc.accIm.fill(0);
  for (let p = 0; p < activeParts; p++) {
    const slot = (fdlHead - p + MAX_PARTS) % MAX_PARTS;
    const xRe = ch.fdlRe[slot];
    const xIm = ch.fdlIm[slot];
    const hRe = ch.irRe[p];
    const hIm = ch.irIm[p];
    for (let k = 0; k < BINS; k++) {
      sc.accRe[k] += xRe[k] * hRe[k] - xIm[k] * hIm[k];
      sc.accIm[k] += xRe[k] * hIm[k] + xIm[k] * hRe[k];
    }
  }
  sc.fftRe[0] = sc.accRe[0];
  sc.fftIm[0] = 0;
  sc.fftRe[FFT_N / 2] = sc.accRe[BINS - 1];
  sc.fftIm[FFT_N / 2] = 0;
  for (let k = 1; k < FFT_N / 2; k++) {
    sc.fftRe[k] = sc.accRe[k];
    sc.fftIm[k] = sc.accIm[k];
    sc.fftRe[FFT_N - k] = sc.accRe[k];
    sc.fftIm[FFT_N - k] = -sc.accIm[k];
  }
  fftInPlace(sc.fftRe, sc.fftIm, true);
  for (let i = 0; i < BLOCK; i++) {
    ch.outBuf[i] = sc.fftRe[i] + ch.overlap[i];
    ch.overlap[i] = sc.fftRe[i + BLOCK];
  }
}

const BASE_PARTS = [28, 44, 20, 44, 72, 32];

export interface StereoConvolverEngine {
  configure(space: number, size: number, damp: number): void;
  process(l: number, r: number, out: { l: number; r: number }): void;
}

export function createStereoConvolver(sr: number): StereoConvolverEngine {
  const chL = createChannel();
  const chR = createChannel();
  const sc: ScratchBuffers = {
    fftRe: new Float32Array(FFT_N),
    fftIm: new Float32Array(FFT_N),
    accRe: new Float32Array(BINS),
    accIm: new Float32Array(BINS),
    irScratch: new Float32Array(MAX_PARTS * BLOCK),
  };
  let activeParts = 24;
  let fdlHead = 0;
  let blockPos = 0;

  return {
    configure(space: number, size: number, damp: number) {
      const base = BASE_PARTS[space] ?? 44;
      activeParts = clamp(Math.round(base * (0.45 + 0.9 * size)), 8, MAX_PARTS);
      loadIrChannel(chL, sc, activeParts, space, damp, sr, 0x13579bdf ^ (space * 997));
      loadIrChannel(chR, sc, activeParts, space, damp, sr, 0x2468ace1 ^ (space * 1337));
    },
    process(l: number, r: number, out: { l: number; r: number }) {
      chL.inBuf[blockPos] = l;
      chR.inBuf[blockPos] = r;
      out.l = chL.outBuf[blockPos];
      out.r = chR.outBuf[blockPos];
      if (++blockPos === BLOCK) {
        blockPos = 0;
        convolveChannelBlock(chL, sc, fdlHead, activeParts);
        convolveChannelBlock(chR, sc, fdlHead, activeParts);
        fdlHead = (fdlHead + 1) % MAX_PARTS;
      }
    },
  };
}
