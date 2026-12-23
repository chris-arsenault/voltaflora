import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { clamp } from "../engine/values";
import { analogPlotMeta } from "./analog";
import { labels as acoustic } from "./bodies";
import { portScalar, traceFilterCell } from "./dspHelpers";
import { fxLabels } from "./fxShared";
import { labels as waves } from "./harmonics";

export const labels: Record<string, string[]> = {
  ...acoustic,
  ...waves,
  ...fxLabels,
  filterMode: ["LP12", "BP12", "HP12", "Notch", "Peak", "Ladder"],
  echoMode: ["Clean", "Tape", "BBD"],
};

export const filterParams = {
  Cutoff: [35, 16000, 730, "Hz", 0, "log"],
  Res: [0, 1, 0.59, "%"],
  Mode: [0, 5, 0, "filterMode", 1],
  Drive: [0, 1, 0, "%"],
  Bias: [-1, 1, 0, ""],
};

export const delayParams = { Type: [0, 2, 0, "echoMode", 1], Age: [0, 1, 0.42, "%"] };

export const filterDescription =
  "Select low, band, high, notch, peak or four-pole ladder on Out. Drive adds saturation. Bias shifts its symmetry. CV spans five octaves.";

export function traceMonoFilter(ctx: ModuleTraceContext): void {
  const { p, r } = ctx;
  const res = traceFilterCell(ctx, "flt", {
    input: portScalar(r.In),
    cv: portScalar(r.CV),
    pitch: r.Pitch ? portScalar(r.Pitch) : 60,
    cutoff: p.Cutoff,
    res: p.Res,
    mode: p.Mode,
    drive: p.Drive,
    bias: p.Bias,
    amount: p.Amount,
    bindCutProp: "cut",
  });
  ctx.setOutput("Out", res.out);
  ctx.setOutput("High", res.high);
  ctx.setOutput("Band", res.band);
  ctx.setOutput("Notch", res.notch);
}

export function traceStereoFilterPair(
  ctx: ModuleTraceContext,
  inL: Expr,
  inR: Expr
): { l: Expr; r: Expr } {
  const { p } = ctx;
  const analog = ctx.analog(true);
  const left = traceFilterCell(ctx, "fltL", {
    input: inL,
    cv: 0,
    pitch: 60,
    cutoff: p.Cutoff,
    res: p.Res,
    mode: p.Mode,
    drive: p.Drive,
    bias: p.Bias,
    amount: 0,
    analog,
    copySalt: 0,
    bindCutProp: null,
  });
  const right = traceFilterCell(ctx, "fltR", {
    input: inR,
    cv: 0,
    pitch: 60,
    cutoff: p.Cutoff,
    res: p.Res,
    mode: p.Mode,
    drive: p.Drive,
    bias: p.Bias,
    amount: 0,
    analog,
    copySalt: 1,
    bindCutProp: null,
  });
  ctx.bindState("leftFilter", left.cutSt, ["filterCut"]);
  return { l: left.out, r: right.out };
}

function svfNumerator(mode: number, ratio: number, u: number): number {
  if (mode === 1) return ratio;
  if (mode === 2) return u;
  if (mode === 3) return Math.abs(1 - u);
  if (mode === 4) return 1 + u;
  return 1;
}

export function filterPlot({ n, p, c, h, line, live }: Record<string, any>) {
  if (Number.isFinite(live?.cut)) p = { ...p, Cutoff: live.cut };
  const style = analogPlotMeta(n?.analog, p.Mode);
  const q = 2 - 1.94 * p.Res;
  line(
    (x: number) => {
      const ratio = (35 * (16000 / 35) ** x) / p.Cutoff;
      const u = ratio ** 2;
      const level = style.fourPole
        ? (1 + 2.46 * p.Res) / Math.hypot(1 - 6 * u + u * u + 3.98 * p.Res, 4 * ratio * (1 - u))
        : svfNumerator(p.Mode, ratio, u) / Math.hypot(1 - u, q * ratio);
      return clamp(0.36 - 0.36 * Math.log10(level + 1e-6), 0.06, 0.96);
    },
    style.stroke,
    1.7,
    true
  );
  c.font = "11px monospace";
  c.fillStyle = style.text;
  c.fillText(
    style.prefix + labels.filterMode[p.Mode] + "   " + Math.round(p.Cutoff) + " Hz",
    9,
    h - 8
  );
}
