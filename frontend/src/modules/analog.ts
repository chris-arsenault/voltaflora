import { clamp } from "../engine/values";

export type AnalogFilterCircuit = "OTA" | "Ladder" | "MS20" | "SEM";

export interface AnalogConfig {
  on?: boolean;
  tol?: number;
  drift?: number;
  warmth?: number;
  circuit?: AnalogFilterCircuit;
  track?: number;
}

export interface ResolvedAnalog {
  on: boolean;
  tol: number;
  drift: number;
  warmth: number;
  circuit: AnalogFilterCircuit;
  track: number;
}

export const ANALOG_CIRCUITS: readonly AnalogFilterCircuit[] = ["OTA", "Ladder", "MS20", "SEM"];

const OSC_ANALOG_SET = new Set(["osc", "complex", "vector", "distortion", "terrain"]);
const FILTER_ANALOG_SET = new Set(["filter", "stereofilter"]);

export function isAnalogOsc(type: string): boolean {
  return OSC_ANALOG_SET.has(type);
}

export function isAnalogFilter(type: string): boolean {
  return FILTER_ANALOG_SET.has(type);
}

export function supportsAnalog(type: string): boolean {
  return OSC_ANALOG_SET.has(type) || FILTER_ANALOG_SET.has(type);
}

function unitOr(val: unknown, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) ? clamp(val, 0, 1) : fallback;
}

function pickCircuit(raw: unknown, filter: boolean): AnalogFilterCircuit {
  if (typeof raw === "string" && ANALOG_CIRCUITS.includes(raw as AnalogFilterCircuit)) {
    return raw as AnalogFilterCircuit;
  }
  return filter ? "OTA" : "Ladder";
}

export function resolveAnalog(raw: unknown, filter: boolean): ResolvedAnalog {
  const obj = raw && typeof raw === "object" ? (raw as AnalogConfig) : undefined;
  return {
    on: Boolean(obj?.on),
    tol: unitOr(obj?.tol, 0.35),
    drift: unitOr(obj?.drift, 0.35),
    warmth: unitOr(obj?.warmth, 0.42),
    circuit: pickCircuit(obj?.circuit, filter),
    track: unitOr(obj?.track, 1),
  };
}

function isOptionalUnit(val: unknown): boolean {
  return (
    val === undefined || (typeof val === "number" && Number.isFinite(val) && val >= 0 && val <= 1)
  );
}

const ANALOG_KEYS = new Set(["on", "tol", "drift", "warmth", "circuit", "track"]);

function validAnalogFields(obj: Record<string, unknown>): boolean {
  if (Object.keys(obj).some((k) => !ANALOG_KEYS.has(k))) return false;
  if (obj.on !== undefined && typeof obj.on !== "boolean") return false;
  if (obj.circuit !== undefined && !ANALOG_CIRCUITS.includes(obj.circuit as AnalogFilterCircuit)) {
    return false;
  }
  return (
    isOptionalUnit(obj.tol) &&
    isOptionalUnit(obj.drift) &&
    isOptionalUnit(obj.warmth) &&
    isOptionalUnit(obj.track)
  );
}

export function validAnalogConfig(raw: unknown, type: string): boolean {
  if (raw === undefined) return true;
  if (!supportsAnalog(type) || !raw || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  return validAnalogFields(raw as Record<string, unknown>);
}

export function polyBlep(t: number, dt: number): number {
  if (dt <= 0) return 0;
  if (t < dt) {
    const u = t / dt;
    return u + u - u * u - 1;
  }
  if (t > 1 - dt) {
    const u = (t - 1) / dt;
    return u * u + u + u + 1;
  }
  return 0;
}

export function bandlimitedOscWave(waveIdx: number, phase: number, dt: number): number {
  if (waveIdx === 0) return Math.sin(phase * Math.PI * 2);
  if (waveIdx === 1) return 2 * phase - 1 - polyBlep(phase, dt);
  if (waveIdx === 2) {
    const shifted = phase + 0.5 >= 1 ? phase - 0.5 : phase + 0.5;
    return (phase < 0.5 ? 1 : -1) + polyBlep(phase, dt) - polyBlep(shifted, dt);
  }
  return 1 - 4 * Math.abs(phase - 0.5);
}

export function bandlimitedNamedWave(
  mode: string | undefined,
  rawPhase: number,
  dt: number
): number {
  const t = rawPhase - Math.floor(rawPhase);
  const step = clamp(Math.abs(dt), 0, 0.48);
  if (mode === "Saw") return 2 * t - 1 - polyBlep(t, step);
  if (mode === "Square") {
    const shifted = t + 0.5 >= 1 ? t - 0.5 : t + 0.5;
    return (t < 0.5 ? 1 : -1) + polyBlep(t, step) - polyBlep(shifted, step);
  }
  if (mode === "Triangle") return 1 - 4 * Math.abs(t - 0.5);
  return Math.sin(Math.PI * 2 * t);
}

function hashSeed(id: string, slot: number, copy: number, salt: number): number {
  let h =
    (2166136261 ^ Math.imul(slot + 1, 374761393) ^ Math.imul(copy + 1, 668265263) ^ salt) >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x6d2b79f5;
}

function signedHash(seed: number): number {
  let x = seed >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x / 2147483648 - 1;
}

export interface AnalogTracker {
  readonly freePhase: number;
  step(rawConfig: unknown): ResolvedAnalog;
  pitchSemitones(): number;
  cutoffFactor(): number;
  resOffset(): number;
}

export function createAnalogTracker(
  nodeId: string,
  host: { slot?: number; copy?: number } | undefined,
  sr: number,
  filter: boolean
): AnalogTracker {
  const slot = host?.slot ?? 0;
  const copy = host?.copy ?? 0;
  const baseSeed = hashSeed(nodeId, slot, copy, 0x9e3779b9);
  const trimPitch = signedHash(baseSeed ^ 0x13579bdf);
  const trimCut = signedHash(baseSeed ^ 0x2468ace0);
  const trimRes = signedHash(baseSeed ^ 0x55aa55aa);
  const freePhase = ((baseSeed >>> 8) & 0xffff) / 65536;
  let prng = baseSeed || 1;
  let slow = 0;
  let medium = 0;
  let wander = 0;
  let tickCount = 0;
  let cachedRaw: unknown = null;
  let cfg = resolveAnalog(undefined, filter);
  const blockRate = Math.max(100, sr / 32);
  const slowAlpha = 1 - Math.exp((-2 * Math.PI * 0.16) / blockRate);
  const medAlpha = 1 - Math.exp((-2 * Math.PI * 0.95) / blockRate);

  return {
    freePhase,
    step(rawConfig: unknown): ResolvedAnalog {
      if (rawConfig !== cachedRaw) {
        cachedRaw = rawConfig;
        cfg = resolveAnalog(rawConfig, filter);
      }
      if (!cfg.on) return cfg;
      if ((tickCount++ & 31) === 0 && cfg.drift > 0) {
        prng ^= prng << 13;
        prng ^= prng >>> 17;
        prng ^= prng << 5;
        const white = (prng >>> 0) / 2147483648 - 1;
        slow += slowAlpha * (white - slow);
        medium += medAlpha * (white - medium);
        wander = clamp(slow * 2.6 + medium * 0.85, -1, 1);
      }
      return cfg;
    },
    pitchSemitones(): number {
      if (!cfg.on) return 0;
      return trimPitch * 0.15 * cfg.tol + wander * 0.11 * cfg.drift;
    },
    cutoffFactor(): number {
      if (!cfg.on) return 1;
      return 2 ** (trimCut * 0.16 * cfg.tol + wander * 0.09 * cfg.drift);
    },
    resOffset(): number {
      if (!cfg.on) return 0;
      return trimRes * 0.05 * cfg.tol;
    },
  };
}

export function shapeAnalogOsc(sample: number, warmth: number): number {
  if (warmth <= 0) return sample;
  const bowed = sample + 0.22 * warmth * (sample * sample - 0.34);
  const drive = 1 + 1.15 * warmth;
  const asym = 0.09 * warmth;
  return (Math.tanh(bowed * drive + asym) - asym) / Math.tanh(drive);
}
