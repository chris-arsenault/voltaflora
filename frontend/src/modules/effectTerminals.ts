import type { KernelContext } from "../engine/model";
import { register } from "../engine/bindings";

export const effectTerminals = register({
  fxin: {
    name: "Effect input",
    color: "#86ccff",
    inputs: {},
    outputs: { Stereo: "stereo", Mono: "audio" },
    params: {},
    description: "Stereo and mono inputs of a standalone effect rack.",
    prepare({ o, host }: KernelContext) {
      return () => {
        const l = (host.fxL as number | undefined) ?? 0;
        const r = (host.fxR as number | undefined) ?? 0;
        o.Stereo.l = l;
        o.Stereo.r = r;
        o.Stereo.v = (l + r) * 0.5;
        o.Mono.v = o.Stereo.v;
      };
    },
  },
  fxout: {
    name: "Effect output",
    color: "#acb3ff",
    inputs: { In: ["audio", "stereo"] },
    outputs: {},
    params: {},
    terminal: true,
    description: "Route a standalone effect rack to its return.",
    prepare({ r, sink }: KernelContext) {
      const src = r.In;
      return () => {
        const l = src.l ?? src.v ?? 0;
        const right = src.r ?? src.v ?? 0;
        sink.l = l;
        sink.r = right;
      };
    },
  },
});
