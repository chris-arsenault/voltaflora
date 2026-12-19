import type { DspTemplateTag, Expr, ModuleTraceContext, SignalExpr } from "../engine/dsp/types";
import { portScalar, traceAnalogDrift, traceShapeAnalogOsc } from "./dspHelpers";

// Closed elliptical scan on a corrugated surface. The coordinate outputs
// are bipolar control signals, while the height is the audio waveform.
export function height(x: number, y: number, fold: number): number {
  const grain = Math.sin(3 * x + 2 * y) * Math.cos(4 * y - x);
  return Math.sin(2.3 * x - 1.4 * y + fold * grain) * 0.78 + Math.sin(4 * y + 2 * x) * 0.22;
}

function traceHeight(dsp: DspTemplateTag, x: Expr, y: Expr, fold: Expr): SignalExpr {
  const grain = dsp`sin(3 * ${x} + 2 * ${y}) * cos(4 * ${y} - ${x})`;
  return dsp`sin(2.3 * ${x} - 1.4 * ${y} + ${fold} * ${grain}) * 0.78 + sin(4 * ${y} + 2 * ${x}) * 0.22`;
}

export const terrain = {
  name: "Canopy",
  color: "#ffa1cd",
  inputs: { Pitch: ["pitch"], X: ["cv", "audio"], Y: ["cv", "audio"] },
  outputs: { Out: "audio", Xpos: "cv", Ypos: "cv" },
  params: { Radius: [0.02, 0.96, 0.42, ""], Tilt: [0.05, 1, 0.57, ""], Relief: [0, 6, 1.4, ""] },
  pitched: true,
  defaults: { Pitch: 48 },
  description:
    "Wave-terrain oscillator. Scan a contour with a pitched ellipse. X and Y offset its center. Relief warps the surface.",
  prepare: () => () => {},
  trace(ctx: ModuleTraceContext) {
    const { dsp, p, r, sr } = ctx;
    const drift = traceAnalogDrift(ctx, "terAna", false);
    const { analog } = drift;
    const aSt = ctx.state("a", 0);
    const bSt = ctx.state("b", 0);
    const cxSt = ctx.state("cx", 0);
    const cySt = ctx.state("cy", 0);
    const anaInitSt = ctx.state("analogInit", 0, null);

    const needFree = dsp`${analog.on} > 0.5 ? (${anaInitSt.read()} < 0.5 ? 1 : 0) : 0`;
    anaInitSt.write(dsp`${analog.on} > 0.5 ? 1 : ${anaInitSt.read()}`);
    const basePh = dsp`${needFree} > 0.5 ? (${aSt.read()} + ${drift.freePhase}) % 1 : ${aSt.read()}`;

    const hz = dsp`440 * exp2((${portScalar(r.Pitch)} + ${drift.pitchSemi} - 69) / 12)`;
    const nextA = dsp`(${basePh} + min(0.42, ${hz} / ${sr})) % 1`;
    aSt.write(nextA);

    const cx = dsp`0.55 * ${portScalar(r.X)}`;
    const cy = dsp`0.55 * ${portScalar(r.Y)}`;
    cxSt.write(cx);
    cySt.write(cy);

    const x = dsp`cosTurns(${nextA}) * ${p.Radius} + ${cx}`;
    const y = dsp`sinTurns(${nextA}) * ${p.Radius} * ${p.Tilt} + ${cy}`;
    const z = traceHeight(dsp, x, y, p.Relief);
    const nextB = dsp`${bSt.read()} + ((${z} - ${bSt.read()}) * 80) / ${sr}`;
    bSt.write(nextB);

    const raw = dsp`(${z} - ${nextB}) * 0.8`;

    ctx.setOutput("Xpos", dsp`tanh(${x})`);
    ctx.setOutput("Ypos", dsp`tanh(${y})`);
    ctx.setOutput("Out", traceShapeAnalogOsc(dsp, raw, analog.warmth, analog.on));
  },
};
