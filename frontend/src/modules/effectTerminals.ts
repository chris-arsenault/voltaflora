import { register } from "../engine/bindings";
import type { ModuleTraceContext } from "../engine/dsp/types";
import { portStereo } from "./dspHelpers";

export const effectTerminals = register({
  fxin: {
    name: "Effect input",
    color: "#86ccff",
    inputs: {},
    outputs: { Stereo: "stereo", Mono: "audio" },
    params: {},
    description: "Stereo and mono inputs of a standalone effect rack.",
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      const l = ctx.extShared("host.fxL");
      const r = ctx.extShared("host.fxR");
      const mono = ctx.dsp`(${l} + ${r}) * 0.5`;
      ctx.setStereoOutput("Stereo", l, r, mono);
      ctx.setOutput("Mono", mono);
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
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      const src = portStereo(ctx, ctx.r.In);
      ctx.addSink(src.l, src.r);
    },
  },
});
