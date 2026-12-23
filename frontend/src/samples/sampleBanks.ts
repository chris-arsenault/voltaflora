import type { Session } from "../engine/model";
import { banks } from "./banks";
export { banks };
import type { Recording, RackConnection } from "../audio/protocol";

const cache = new Map<string, { data: Recording; zones: Recording[] }>();
const pending = new Map<string, Promise<void>>();
let sentByWorklet = new WeakMap<RackConnection, Set<string>>();
let selection = 0;
let activeKeys = new Set<string>();
let configuredBaseUrl: string | null = null;

function normalizeBaseUrl(raw?: string | null): string {
  const base = raw?.trim();
  if (!base) return import.meta.env.BASE_URL || "/";
  return base.endsWith("/") ? base : `${base}/`;
}

export function configureSampleBaseUrl(url: string | null): void {
  configuredBaseUrl = url;
}

function sentSetFor(work: RackConnection): Set<string> {
  let set = sentByWorklet.get(work);
  if (!set) {
    set = new Set<string>();
    sentByWorklet.set(work, set);
  }
  return set;
}

export function releaseUnused(keep: string[]) {
  let evicted = false;
  for (const key of cache.keys())
    if (!keep.includes(key) && !previews.has(key)) {
      cache.delete(key);
      evicted = true;
    }
  if (evicted) {
    sentByWorklet = new WeakMap<RackConnection, Set<string>>();
  }
}

const PERCUSSION_TARGET_RMS = 0.36;
const PERCUSSION_MAX_GAIN = 5.5;
const PERCUSSION_KNEE = 0.7;
const PERCUSSION_CEIL = 0.96;
const PERCUSSION_SPAN = PERCUSSION_CEIL - PERCUSSION_KNEE;

function peakWindowRms(
  left: Float32Array,
  right: Float32Array,
  start: number,
  end: number,
  winSamples: number
): { stereo: number; mono: number } {
  const len = end - start;
  if (len <= 0) return { stereo: 0, mono: 0 };
  const w = Math.min(len, Math.max(1, winSamples));
  let sumSt = 0;
  let sumMo = 0;
  for (let k = start; k < start + w; k++) {
    const l = left[k];
    const r = right[k];
    sumSt += 0.5 * (l * l + r * r);
    const m = 0.5 * (l + r);
    sumMo += m * m;
  }
  let bestSt = sumSt;
  let bestMo = sumMo;
  for (let k = start + w; k < end; k++) {
    const o = k - w;
    const lNew = left[k];
    const rNew = right[k];
    const lOld = left[o];
    const rOld = right[o];
    sumSt += 0.5 * (lNew * lNew + rNew * rNew - lOld * lOld - rOld * rOld);
    const mNew = 0.5 * (lNew + rNew);
    const mOld = 0.5 * (lOld + rOld);
    sumMo += mNew * mNew - mOld * mOld;
    if (sumSt > bestSt) {
      bestSt = sumSt;
      bestMo = sumMo;
    }
  }
  return {
    stereo: Math.sqrt(Math.max(0, bestSt) / w),
    mono: Math.sqrt(Math.max(0, bestMo) / w),
  };
}

function softCeiling(x: number): number {
  const ax = Math.abs(x);
  if (ax <= PERCUSSION_KNEE) return x;
  const y = PERCUSSION_KNEE + PERCUSSION_SPAN * Math.tanh((ax - PERCUSSION_KNEE) / PERCUSSION_SPAN);
  return x < 0 ? -y : y;
}

function conditionChannel(
  src: Float32Array,
  start: number,
  end: number,
  gain: number
): Float32Array {
  const out = new Float32Array(end - start);
  for (let k = 0; k < out.length; k++) {
    out[k] = softCeiling(src[start + k] * gain);
  }
  return out;
}

function conditionPercussionZone(data: Recording, start: number, end: number): Recording {
  const clampedEnd = Math.min(data.left.length, data.right.length, end);
  const clampedStart = Math.min(clampedEnd, Math.max(0, start));
  const win = Math.round(data.rate * 0.03);
  const { stereo, mono } = peakWindowRms(data.left, data.right, clampedStart, clampedEnd, win);
  const effRms = Math.sqrt(0.65 * stereo * stereo + 0.35 * mono * mono);
  if (effRms < 1e-6) {
    return {
      left: data.left.subarray(clampedStart, clampedEnd),
      right: data.right.subarray(clampedStart, clampedEnd),
      rate: data.rate,
    };
  }
  const gain = Math.min(PERCUSSION_MAX_GAIN, Math.max(1, PERCUSSION_TARGET_RMS / effRms));
  const left = conditionChannel(data.left, clampedStart, clampedEnd, gain);
  const right =
    data.right === data.left ? left : conditionChannel(data.right, clampedStart, clampedEnd, gain);
  return { left, right, rate: data.rate };
}

export function installBank(key: string, data: Recording) {
  const bank = banks[key];
  const isPercussion = bank.group !== "Keys" && bank.group !== "Release";
  const zones = bank.zones.map((z) => {
    const i = Math.round(z.start * data.rate),
      j = i + Math.floor(z.duration * data.rate);
    if (isPercussion) return conditionPercussionZone(data, i, j);
    return { left: data.left.subarray(i, j), right: data.right.subarray(i, j), rate: data.rate };
  });
  cache.set(key, { data, zones });
}

export function asset(key: string, i: number) {
  return cache.get(key)?.zones[i];
}

export function ready(key: string) {
  return cache.has(key);
}

async function load(key: string, work?: RackConnection, sampleBaseUrl?: string) {
  if (typeof key !== "string" || !Object.hasOwn(banks, key)) throw Error("Unknown instrument");
  if (!ready(key)) {
    if (!pending.has(key))
      pending.set(
        key,
        (async () => {
          const base = normalizeBaseUrl(sampleBaseUrl ?? configuredBaseUrl);
          const response = await fetch(base + "audio/" + key + "-1.mp3", { cache: "force-cache" });
          if (!response.ok) throw Error("Could not load " + banks[key].name);
          const rate = banks[key].group === "Keys" ? 32000 : 44100;
          const audio = await new OfflineAudioContext(2, 1, rate).decodeAudioData(
            await response.arrayBuffer()
          );
          const left = audio.getChannelData(0),
            right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
          installBank(key, { rate, left, right });
        })().finally(() => pending.delete(key))
      );
    await pending.get(key);
  }
  if (work) {
    const sent = sentSetFor(work);
    if (!sent.has(key)) {
      work.port.postMessage({ bank: key, data: cache.get(key)!.data });
      sent.add(key);
    }
  }
}

/** Every bank a session plays: its own rack, layers, kit pads and kit bus. */
export function neededBanks(g: Session): Set<string> {
  const needed = new Set<string>();
  for (const rack of [
    g,
    ...(g.layers || []),
    ...(g.kit?.pads || []).map((p: any) => p.patch),
    g.kit?.bus,
  ]) {
    for (const n of rack?.nodes || [])
      if (n.sample?.bank) {
        needed.add(n.sample.bank);
        if (n.sample.bank === "grand") needed.add("release");
      }
  }
  return needed;
}

export function loadBanks(g: Session, work?: RackConnection, options?: { sampleBaseUrl?: string }) {
  const needed = neededBanks(g);
  activeKeys = needed;
  const serial = ++selection;
  return Promise.all([...needed].map((k) => load(k, work, options?.sampleBaseUrl))).then(() => {
    if (serial !== selection) return;
    const keep = [...needed];
    releaseUnused(keep);
    work?.port.postMessage({ retainBanks: keep });
  });
}

export function mapping(sample: any) {
  if (sample?.bank) {
    if (
      typeof sample.bank !== "string" ||
      !Object.hasOwn(banks, sample.bank) ||
      sample.version !== 1
    )
      throw Error("Unknown instrument or bank version");
    return banks[sample.bank];
  }
  if (sample?.zones) return sample;
}

// A short preview can share loaded PCM without evicting the active instrument.
const previews = new Map<string, number>();
export async function previewBanks(g: Session, options?: { sampleBaseUrl?: string }) {
  const keys = [...neededBanks(g)];
  for (const k of keys) previews.set(k, (previews.get(k) || 0) + 1);
  const done = () => {
    let evicted = false;
    for (const k of keys) {
      const count = previews.get(k)! - 1;
      if (count) previews.set(k, count);
      else {
        previews.delete(k);
        if (!activeKeys.has(k)) {
          cache.delete(k);
          evicted = true;
        }
      }
    }
    if (evicted) {
      sentByWorklet = new WeakMap<RackConnection, Set<string>>();
    }
  };
  try {
    await Promise.all(keys.map((k) => load(k, undefined, options?.sampleBaseUrl)));
    return done;
  } catch (e: any) {
    done();
    throw e;
  }
}
