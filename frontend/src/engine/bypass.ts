import type { KernelContext } from "./model";
// A bypass is a parallel dry tap. Keep processing the wet path so tails,
// filters and modulation remain continuous across A/B switches.
const dry: Record<string, string[]> = {
  filter: ["Out", "High", "Band", "Notch"],
  envfilter: ["Out"],
  delay: ["Out", "Pair"],
  fold: ["Out", "Pair"],
  vca: ["Out"],
  resonator: ["Out"],
  tract: ["Out"],
  lpg: ["Out"],
  stereofilter: ["Out"],
  reverb: ["Out"],
  chorus: ["Out"],
  phaser: ["Out"],
  ensemble: ["Out"],
  tape: ["Out", "Mono"],
  drive: ["Out", "Mono"],
  amp: ["Out", "Mono"],
  wah: ["Out", "Mono"],
  flanger: ["Out"],
  tremolo: ["Out", "Mono"],
  rotary: ["Out"],
  convolver: ["Out"],
  compressor: ["Out", "Mono"],
  eq: ["Out", "Mono"],
  pitchshift: ["Out"],
  ringmod: ["Out", "Mono"],
  bitcrush: ["Out", "Mono"],
  corrupt: ["Out", "Mono"],
  resbank: ["Out", "Mono"],
  trancegate: ["Out", "Mono"],
  stutter: ["Out", "Mono"],
  scratch: ["Out", "Mono"],
  clouds: ["Out", "Mono"],
  shimmer: ["Out", "Mono"],
  freqshift: ["Out"],
  vocoder: ["Out", "Mono"],
  map: ["Out"],
  slew: ["Out"],
};
export const canBypass = (t: any) => Object.hasOwn(dry, t);
export function withBypass(tick: () => void, { n, s, r, o, sr }: KernelContext) {
  if (!canBypass(n.t)) return tick;
  const outputs = dry[n.t].map((k) => o[k]).filter(Boolean);
  const input = r.In,
    stereo = input.contract?.domain === "stereo",
    step = 1 / (0.006 * sr);
  let dryLevel = (s.dry ??= +!!n.bypass);
  return () => {
    tick();
    if (!n.bypass && dryLevel === 0) return;
    const mix = n.bypass ? Math.min(1, dryLevel + step) : Math.max(0, dryLevel - step);
    dryLevel = mix;
    s.dry = mix;
    for (let j = 0; j < outputs.length; j++) {
      const output = outputs[j];
      if (output.contract.domain === "stereo") {
        const l = stereo ? input.l || 0 : input.v,
          r = stereo ? input.r || 0 : input.v;
        output.l += (l - output.l) * mix;
        output.r += (r - output.r) * mix;
        output.v = (output.l + output.r) * 0.5;
      } else output.v += (input.v - output.v) * mix;
    }
  };
}
