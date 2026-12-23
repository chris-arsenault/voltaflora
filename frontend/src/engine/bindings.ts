import { SPECTRUM_BINS, SPECTRUM_HOP, SPECTRUM_SIZE } from "../audio/spectrum";
import type { Mapping, Parameter, ModuleDefinition } from "./model";
// A domain defines the encoding. Port instances add graph scope and sample rate.
function scalar(unit: string, lo: any, hi: any, rate = "sample", lifetime = "instant") {
  return Object.freeze({ unit, range: [lo, hi], rate, lifetime, representation: "scalar" });
}
function packet(
  unit: string,
  representation: any,
  rate: string,
  lifetime: any,
  format: Record<string, any> = {}
) {
  return Object.freeze({
    unit,
    representation,
    range: [0, 1],
    structured: true,
    rate,
    lifetime,
    ...format,
  });
}
export const domains: Readonly<Record<string, any>> = Object.freeze({
  audio: scalar("amplitude", -1, 1),
  cv: scalar("normalized", -1, 1),
  pitch: scalar("MIDI note", 0, 127),
  velocity: scalar("intensity", 0, 1, "note", "held"),
  trigger: scalar("pulse", 0, 1, "edge"),
  gate: scalar("state", 0, 1, "gate", "held"),
  hz: scalar("Hz", 0, 20000),
  integer: scalar("count", 0, 32),
  excitation: packet("amplitude", "lane array", "sample", "instant", { capacity: 32 }),
  stereo: packet("amplitude", "stereo pair", "sample", "instant", { channels: 2 }),
  notes: packet("MIDI note", "collection", "event", "held", { capacity: 32 }),
  event: packet("note", "note event", "event", "held"),
  spectrum: packet("magnitude", "bins", "frame", "held", {
    fftSize: SPECTRUM_SIZE,
    hop: SPECTRUM_HOP,
    bins: SPECTRUM_BINS,
    firstBin: 0,
    window: "Blackman–Harris",
  }),
  buffer: packet("amplitude", "sample buffer", "frame", "persistent", {
    size: 256,
    hop: 256,
    channels: 1,
  }),
});
export function contract(
  domain: string,
  cardinality: any,
  sampleRate: number | undefined,
  format?: any
) {
  if (!Object.hasOwn(domains, domain)) throw Error("Unknown socket type " + domain);
  const d = { ...domains[domain], domain, cardinality, sampleRate, ...format };
  if (domain === "spectrum") d.binHz = sampleRate! / d.fftSize;
  return Object.freeze(d);
}
export function compatible(source: any, accepted: any, required: any) {
  return (
    accepted.includes(source.domain) &&
    (!required || Object.entries(required).every(([k, x]) => source[k] === x))
  );
}
export function describe(k: any) {
  const d = domains[k];
  return [
    k,
    d.representation,
    d.rate,
    d.unit,
    d.lifetime,
    d.size ? d.size + " samples" : d.bins ? d.bins + " bins / FFT " + d.fftSize : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function routeRange(m: any, type: string) {
  if (type === "pitch") return [m.center ?? 60, m.span ?? 60];
  if (type === "velocity") return [m.low ?? 0, m.high ?? 1];
  return domains[type].range;
}
export function response(v: number, type: string, m: any) {
  if (type === "pitch") v = Math.max(-1, Math.min(1, (v - (m.center ?? 60)) / (m.span ?? 60)));
  if (type === "velocity")
    v = Math.max(0, Math.min(1, (v - (m.low ?? 0)) / ((m.high ?? 1) - (m.low ?? 0))));
  if (m.polarity === "bipolar" && domains[type].range[0] === 0 && type !== "pitch") v = 2 * v - 1;
  if (m.polarity === "positive" && (domains[type].range[0] < 0 || type === "pitch"))
    v = (v + 1) * 0.5;
  if (type === "integer") v /= 32;
  if (type === "hz") v /= 20000;
  if (m.transfer) {
    const x = Math.min(1, Math.abs(v)) * (m.transfer.length - 1),
      i = Math.min(m.transfer.length - 2, Math.floor(x));
    return (v < 0 ? -1 : 1) * (m.transfer[i] + (m.transfer[i + 1] - m.transfer[i]) * (x - i));
  }
  return m.curve === 1 ? v : Math.sign(v) * Math.abs(v) ** m.curve;
}
export function checkRoute(m: Mapping) {
  if (!Number.isFinite(m.depth) || Math.abs(m.depth) > 1 || ![1, 2, 0.5, 3].includes(m.curve))
    throw Error("Invalid modulation response");
  if (
    m.transfer &&
    (!Array.isArray(m.transfer) ||
      m.transfer.length !== 33 ||
      m.transfer.some((x: number) => !Number.isFinite(x) || x < 0 || x > 1))
  )
    throw Error("Invalid mapping");
  if (m.slew != null && (!Number.isFinite(m.slew) || m.slew < 0 || m.slew > 3000))
    throw Error("Invalid slew");
  const [center, span] = routeRange(m, "pitch"),
    [lo, hi] = routeRange(m, "velocity");
  if (
    ![center, span, lo, hi].every(Number.isFinite) ||
    center < 0 ||
    center > 127 ||
    span < 1 ||
    span > 127 ||
    lo < 0 ||
    hi > 1 ||
    lo >= hi
  )
    throw Error("Invalid expression range");
  if (![undefined, "native", "positive", "bipolar"].includes(m.polarity))
    throw Error("Invalid polarity");
}
export function register<
  T extends Record<
    string,
    Omit<ModuleDefinition, "trace"> & {
      inputs: Record<string, string[]>;
      outputs: Record<string, string>;
      params: Record<string, Parameter>;
      trace?: (context: never) => unknown;
      prepare?: (context: never) => unknown;
    }
  >,
>(registry: T) {
  for (const [id, d] of Object.entries(registry)) {
    if (typeof d.trace !== "function" && typeof d.prepare !== "function")
      throw Error("Missing processor " + id);
    for (const types of Object.values(d.inputs))
      if (!types.length || !types.every((k) => Object.hasOwn(domains, k)))
        throw Error("Invalid input " + id);
    for (const k of Object.values(d.outputs))
      if (!Object.hasOwn(domains, k)) throw Error("Invalid output " + id);
    for (const [name, [min, max, base]] of Object.entries(d.params))
      if (!(min < max && base >= min && base <= max))
        throw Error("Invalid parameter " + id + "." + name);
    if (d.pitched && !d.inputs.Pitch?.includes("pitch")) throw Error("Invalid note binding " + id);
  }
  return Object.freeze(registry);
}
