import {
  allocDelayRing,
  emitAllpass1Chain,
  emitDelayRead,
  emitDelayWrite,
  emitFdn8,
} from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { delay } from "./delay";
import { portStereo } from "./dspHelpers";
import { filterParams, filterPlot, traceStereoFilterPair } from "./tone";

const tau = 2 * Math.PI;
const mix = (v: number) => [0, 1, v, "%"];
const rate = (v: number) => [0.03, 8, v, "Hz", 0, "log"];
const feedback = (v: number) => [0, 0.94, v, "%"];

function stereoEffect(
  name: string,
  color: string,
  description: string,
  params: Record<string, unknown>,
  traceWet: (ctx: ModuleTraceContext, inL: Expr, inR: Expr) => { l: Expr; r: Expr },
  render: unknown,
  tailGap: number
) {
  return {
    name,
    color,
    description,
    params,
    render,
    tailGap,
    inputs: { In: ["audio", "stereo"] },
    outputs: { Out: "stereo" },
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r } = ctx;
      const dry = portStereo(ctx, r.In);
      const wet = traceWet(ctx, dry.l, dry.r);
      ctx.setStereoOutput(
        "Out",
        dsp`lerp(${dry.l}, ${wet.l}, ${p.Mix})`,
        dsp`lerp(${dry.r}, ${wet.r}, ${p.Mix})`
      );
    },
  };
}

const cyan = "#78dcf0";
const pink = "#ffaccc";

function decayPlot({ p, c, w, h }: Record<string, any>) {
  for (let i = 0; i < 100; i++) {
    const x = i / 100;
    const level = Math.exp((-6 * x) / p.Decay) * (0.45 + 0.5 * Math.sin(i * 73) ** 2);
    c.fillStyle = i % 2 ? pink : cyan;
    c.fillRect(
      w * (p.Pre / 900 + 0.8 * x),
      h * (0.5 - (i % 2 ? level * 0.42 : 0)),
      1.7,
      h * 0.42 * level
    );
  }
}

function chorusPlot({ p, line, live, dot, w, h }: Record<string, any>) {
  for (let j = 0; j < 2; j++) {
    for (let side = 0; side < 2; side++) {
      const col = side ? pink : cyan;
      const phase = live?.phase ?? 0;
      const offset = side * p.Width * 2.2;
      const y = (u: number) =>
        (j ? 0.72 : 0.28) + 0.16 * p.Depth * Math.sin(j ? 1.5 * (u + offset) + 1.8 : u + offset);
      line((x: number) => y(x * 2 * tau), col, 1.3);
      if (live) dot((w * phase) / (2 * tau), h * y(phase), 2.8, col);
    }
  }
}

function phasePlot({ p, line, live }: Record<string, any>) {
  for (let i = 0; i < 2; i++) {
    const center =
      p.Center * 2 ** (2.8 * p.Depth * Math.sin((live?.phase ?? 0) + i * Math.PI * 0.5));
    line(
      (x: number) => 0.16 + 0.65 * Math.abs(Math.sin(6 * Math.atan((30 * 600 ** x) / center))) ** 4,
      i ? pink : cyan
    );
  }
}

export const stereoFx: Record<string, any> = {
  stereofilter: stereoEffect(
    "Stereo filter",
    "#c3a1ff",
    "Independent filters for left and right. Choose low, band, high, notch, peak or ladder. Drive and Bias shape saturation.",
    { ...filterParams, Mix: mix(1) },
    (ctx, inL, inR) => traceStereoFilterPair(ctx, inL, inR),
    filterPlot,
    0.01
  ),
  reverb: stereoEffect(
    "Reverb",
    "#87dec4",
    "Stereo diffusion and eight feedback lines. Pre sets pre-delay, Decay sets the tail in seconds.",
    {
      Pre: [0, 150, 18, "ms"],
      Decay: [0.25, 16, 2.8, "s", 0, "log"],
      Damp: mix(0.42),
      Width: mix(0.94),
      Mix: mix(0.28),
    },
    (ctx, inL, inR) => {
      const { dsp, p, sr } = ctx;
      const dampAlpha = dsp`1 - exp(${-tau / sr} * 16000 * pow(0.035, ${p.Damp}))`;
      const res = emitFdn8(ctx, "fdn8", {
        inL,
        inR,
        preMs: p.Pre,
        decayS: p.Decay,
        dampAlpha,
        width: p.Width,
      });
      return { l: res.outL, r: res.outR };
    },
    decayPlot,
    0.25
  ),
  chorus: stereoEffect(
    "Chorus",
    cyan,
    "Two fractional delay voices per side. Width offsets the left and right modulation.",
    {
      Rate: rate(0.65),
      Depth: mix(0.46),
      Width: mix(0.78),
      Feedback: feedback(0.1),
      Mix: mix(0.45),
    },
    (ctx, inL, inR) => {
      const { dsp, p, sr } = ctx;
      const ringL = allocDelayRing(ctx, "chL", 0.055);
      const ringR = allocDelayRing(ctx, "chR", 0.055);
      const bSt = ctx.state("b", 0);
      const phL = bSt.read();
      const phR = dsp`${phL} + ${p.Width} * 2.2`;

      const lagL1 = dsp`${sr} * (0.014 + 0.009 * ${p.Depth} * sin(${phL}))`;
      const lagL2 = dsp`${sr} * (0.021 + 0.008 * ${p.Depth} * sin(1.5 * ${phL} + 1.8))`;
      const lagR1 = dsp`${sr} * (0.014 + 0.009 * ${p.Depth} * sin(${phR}))`;
      const lagR2 = dsp`${sr} * (0.021 + 0.008 * ${p.Depth} * sin(1.5 * ${phR} + 1.8))`;

      const outL = dsp`0.5 * (${emitDelayRead(ctx, ringL, lagL1, 0)} + ${emitDelayRead(ctx, ringL, lagL2, 0)})`;
      const outR = dsp`0.5 * (${emitDelayRead(ctx, ringR, lagR1, 0)} + ${emitDelayRead(ctx, ringR, lagR2, 0)})`;

      emitDelayWrite(ctx, ringL, dsp`${inL} + ${outL} * ${p.Feedback}`);
      emitDelayWrite(ctx, ringR, dsp`${inR} + ${outR} * ${p.Feedback}`);
      bSt.write(dsp`(${phL} + ${tau / sr} * ${p.Rate}) % ${2 * tau}`);
      return { l: outL, r: outR };
    },
    chorusPlot,
    0.05
  ),
  phaser: stereoEffect(
    "Phaser",
    pink,
    "Six swept all-pass stages per side. Blend with the dry signal for moving notches.",
    {
      Rate: rate(0.34),
      Center: [100, 3200, 720, "Hz", 0, "log"],
      Depth: mix(0.72),
      Feedback: feedback(0.35),
      Mix: mix(0.5),
    },
    (ctx, inL, inR) => {
      const { dsp, p, sr } = ctx;
      const aSt = ctx.state("a", 0);
      const bSt = ctx.state("b", 0);
      const cSt = ctx.state("c", 0);

      const ph = aSt.read();
      const freqL = dsp`min(${sr * 0.43}, ${p.Center} * exp2(2.8 * ${p.Depth} * sin(${ph})))`;
      const freqR = dsp`min(${sr * 0.43}, ${p.Center} * exp2(2.8 * ${p.Depth} * sin(${ph} + ${Math.PI * 0.5})))`;
      const tL = dsp`tanHalfPi(${freqL} / ${sr * 0.5})`;
      const tR = dsp`tanHalfPi(${freqR} / ${sr * 0.5})`;
      const kL = dsp`(${tL} - 1) / (${tL} + 1)`;
      const kR = dsp`(${tR} - 1) / (${tR} + 1)`;

      const outL = emitAllpass1Chain(
        ctx,
        "apL",
        6,
        dsp`${inL} + ${p.Feedback} * tanh(${bSt.read()})`,
        kL
      );
      const outR = emitAllpass1Chain(
        ctx,
        "apR",
        6,
        dsp`${inR} + ${p.Feedback} * tanh(${cSt.read()})`,
        kR
      );
      bSt.write(outL);
      cSt.write(outR);
      aSt.write(dsp`(${ph} + ${tau / sr} * ${p.Rate}) % ${tau}`);
      return { l: outL, r: outR };
    },
    phasePlot,
    0.04
  ),
  delay,
};
