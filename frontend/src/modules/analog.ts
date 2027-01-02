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

const OSC_ANALOG_SET = new Set([
  "osc",
  "osc3",
  "complex",
  "vector",
  "distortion",
  "terrain",
  "wavetable",
]);
const FILTER_ANALOG_SET = new Set(["filter", "stereofilter", "envfilter"]);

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
