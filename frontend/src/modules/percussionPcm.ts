import type { Recording } from "../audio/protocol";
import { registerRecordingSlab } from "../audio/slabRegistry";
import { registerSampleLockSlabResolver } from "../engine/dsp/standaloneSync";
import { asset, mapping } from "../samples/sampleBanks";

export const sounds = ["Kick", "Snare", "Closed hat", "Open hat", "Tom", "Clap", "Rim", "Silent"];
const tau = 2 * Math.PI;
const library: Recording[] = [];
const decoded = new WeakMap<object, Recording>();
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function timbreHat(i: number, t: number, phase: number, noise: number): number {
  const metal = Math.sign(Math.sin(tau * 3107 * phase) * Math.sin(tau * 4397 * phase));
  const rate = i === 2 ? 55 : 8;
  return (0.29 * noise + 0.08 * metal) * Math.exp(-rate * t);
}

function timbreClap(t: number, noise: number): number {
  const burst = t < 0.036 ? t % 0.012 : t - 0.036;
  return noise * 0.63 * Math.exp(-31 * burst);
}

export function timbre(i: number, t: number, noise: number, tone = 1): number {
  const phase = t * tone;
  switch (i) {
    case 0:
      return Math.sin(tau * (48 * phase + 2 * (1 - Math.exp(-45 * phase)))) * Math.exp(-10 * t);
    case 1:
      return (0.7 * noise + 0.27 * Math.sin(tau * 185 * phase)) * Math.exp(-17 * t);
    case 2:
    case 3:
      return timbreHat(i, t, phase, noise);
    case 4:
      return (
        0.85 * Math.sin(tau * (91 * phase + 1.05 * (1 - Math.exp(-42 * phase)))) * Math.exp(-8 * t)
      );
    case 5:
      return timbreClap(t, noise);
    case 6:
      return (
        0.46 * (Math.sin(tau * 740 * phase) + Math.sin(tau * 1220 * phase)) * Math.exp(-95 * t)
      );
    default:
      return 0;
  }
}

interface SampleZoneLike {
  root?: unknown;
  lo?: unknown;
  hi?: unknown;
  layer?: unknown;
  cents?: unknown;
  file?: { data?: unknown; zones?: unknown; bank?: unknown };
}

function isMidiByteInt(x: unknown): x is number {
  return typeof x === "number" && Number.isInteger(x) && x >= 0 && x <= 127;
}

function isValidZoneFile(file: SampleZoneLike["file"]): boolean {
  return Boolean(file?.data) && !file?.zones && !file?.bank;
}

function validateSampleZone(z: SampleZoneLike, layers: number): void {
  const validInts = [z.root, z.lo, z.hi, z.layer].every(isMidiByteInt);
  if (!validInts || (z.lo as number) > (z.hi as number) || (z.layer as number) >= layers) {
    throw Error("Invalid sample zone");
  }
  if (z.cents !== 0 || !isValidZoneFile(z.file)) throw Error("Invalid sample zone");
}

interface SampleMapLike {
  zones?: SampleZoneLike[];
  layers?: number;
  name?: unknown;
}

function isValidMapHeader(map: SampleMapLike): map is Required<SampleMapLike> {
  if (!Array.isArray(map.zones) || map.zones.length === 0 || map.zones.length > 128) return false;
  if (typeof map.layers !== "number" || !Number.isInteger(map.layers)) return false;
  if (map.layers < 1 || map.layers > 16) return false;
  return typeof map.name === "string";
}

export function validateSampleMap(map: SampleMapLike): void {
  if (!isValidMapHeader(map)) throw Error("Invalid sample map");
  for (const z of map.zones) {
    validateSampleZone(z, map.layers);
    pcm(z.file);
  }
}

interface EmbeddedSampleLike {
  name: string;
  rate: number;
  channels: number;
  data: string;
}

function isValidSampleRate(rate: unknown): rate is number {
  return typeof rate === "number" && Number.isInteger(rate) && rate >= 8000 && rate <= 192000;
}

function assertEmbeddedSample(sample: unknown): asserts sample is EmbeddedSampleLike {
  if (!sample || typeof sample !== "object") throw Error("Invalid sample");
  const s = sample as Record<string, unknown>;
  const ok =
    typeof s.name === "string" &&
    isValidSampleRate(s.rate) &&
    (s.channels === 1 || s.channels === 2) &&
    typeof s.data === "string";
  if (!ok) throw Error("Invalid sample");
}

function isInvalidBase64String(a: string): boolean {
  if (!a.length || a.length > 8000000 || a.length % 4 !== 0) return true;
  return /[^A-Za-z0-9+/=]/.test(a) || a.slice(0, -2).includes("=");
}

function base64PaddingCount(a: string): number {
  if (a.endsWith("==")) return 2;
  return a.endsWith("=") ? 1 : 0;
}

function decodeBase64Pcm(a: string, channels: number, rate: number): Recording {
  if (isInvalidBase64String(a)) throw Error("Invalid PCM");
  const size = (a.length / 4) * 3 - base64PaddingCount(a);
  if (!size || size % (2 * channels)) throw Error("Incomplete PCM");
  const bytes = new Uint8Array(size);
  for (let j = 0, k = 0; j < a.length; j += 4) {
    let x = 0;
    for (let i = 0; i < 4; i++) x = x * 64 + Math.max(0, alphabet.indexOf(a[j + i]));
    bytes[k++] = x >> 16;
    bytes[k++] = x >> 8;
    bytes[k++] = x;
  }
  const view = new DataView(bytes.buffer);
  const frames = size / (2 * channels);
  const readCh = (c: number) =>
    Float32Array.from(
      { length: frames },
      (_, j) => view.getInt16(2 * (j * channels + c), true) / 32768
    );
  const left = readCh(0);
  return { left, right: channels === 1 ? left : readCh(1), rate };
}

function synthProceduralDrumPcm(idx: number): Recording {
  if (!library[idx]) {
    let seed = 123;
    const data = Float32Array.from({ length: 36000 }, (_, j) => {
      seed = Math.imul(seed, 16807) | 0;
      return timbre(idx, j / 48000, seed / 2147483648);
    });
    library[idx] = { left: data, right: data, rate: 48000 };
  }
  return library[idx];
}

function resolveMappedPcm(sample: unknown, map: unknown, index: number): Recording {
  const bankName = (sample as { bank?: string } | null)?.bank;
  if (bankName) return asset(bankName, index) || pcm(7);
  validateSampleMap(map as SampleMapLike);
  const zones = (map as { zones: Array<{ file: unknown }> }).zones;
  return pcm((zones[index] || zones[0]).file);
}

export function pcm(sample: unknown = 0, index = 0): Recording {
  const map = mapping(sample);
  if (map) return resolveMappedPcm(sample, map, index);
  if (typeof sample === "number" && Number.isInteger(sample) && sounds[sample]) {
    return synthProceduralDrumPcm(sample);
  }
  assertEmbeddedSample(sample);
  const hit = decoded.get(sample);
  if (hit) return hit;
  const buffer = decodeBase64Pcm(sample.data, sample.channels, sample.rate);
  decoded.set(sample, buffer);
  return buffer;
}

registerSampleLockSlabResolver((lock) => registerRecordingSlab(pcm(lock)) + 1);

export interface SampleImportFileLike {
  readonly name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface AudioDecodeCtxLike {
  decodeAudioData(buf: ArrayBuffer): Promise<{
    readonly numberOfChannels: number;
    readonly length: number;
    readonly sampleRate: number;
    getChannelData(channel: number): Float32Array;
  }>;
}

export async function importSample(
  file: SampleImportFileLike,
  ctx: AudioDecodeCtxLike | undefined
) {
  if (!ctx) throw Error("Audio context unavailable");
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const channels = Math.min(2, buf.numberOfChannels);
  const bytes = new Uint8Array(buf.length * channels * 2);
  const view = new DataView(bytes.buffer);
  if (bytes.length > 6000000) throw Error("Trim the sample to 6 MB of PCM or less.");
  for (let c = 0; c < channels; c++) {
    const x = buf.getChannelData(c);
    for (let i = 0; i < x.length; i++) {
      const s16 = Math.max(-32768, Math.min(32767, Math.round(32768 * x[i])));
      view.setInt16((i * channels + c) * 2, s16, true);
    }
  }
  let data = "";
  for (let i = 0; i < bytes.length; i += 24576) {
    data += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
  }
  const id = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
  return { id, name: file.name, channels, rate: buf.sampleRate, data };
}
