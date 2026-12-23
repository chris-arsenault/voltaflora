import type { ModuleDefinition, ModuleNode, Parameter } from "../engine/model";
import { delayLayout } from "./delayLayout";
import { TONE_TOP, traceDelay } from "./delayTrace";
import { divisions } from "./divisions";
import type { FxPlotContext } from "./fxShared";
import { delayParams, labels } from "./tone";

const LEFT_COLOR = "#78dcf0";
const RIGHT_COLOR = "#ffaccc";
const MAX_BARS = 40;

type DelayPlotContext = FxPlotContext & { n: ModuleNode; inputDomain?: string };

function plotTimes({ n, p, live, bpm = 120, inputDomain }: DelayPlotContext) {
  const { sync, split } = delayLayout(n, inputDomain);
  if (sync) {
    const left = divisions[Math.round(p.Division)];
    const right = divisions[Math.round(split ? p.DivisionR : p.Division)];
    const ms = (beats: number) => (beats * 60000) / bpm;
    return {
      left: ms(left.beats),
      right: ms(right.beats),
      leftName: left.label,
      rightName: right.label,
    };
  }
  const left = Number.isFinite(live?.ms) ? (live!.ms as number) : p.Time;
  return { left, right: split ? p.TimeR : left, leftName: "", rightName: "" };
}

/** When each repeat sounds: `row` is 0 for left and 1 for right. */
function repeats(left: number, right: number, sides: boolean, ping: boolean, span: number) {
  const out: { ms: number; row: number; count: number }[] = [];
  if (ping) {
    for (let count = 0, ms = left; ms <= span && count < MAX_BARS; count++) {
      out.push({ ms, row: count % 2, count });
      ms += count % 2 ? left : right;
    }
    return out;
  }
  [left, right].slice(0, sides ? 2 : 1).forEach((step, row) => {
    for (let count = 0; (count + 1) * step <= span && count < MAX_BARS; count++)
      out.push({ ms: (count + 1) * step, row, count });
  });
  return out;
}

function delayPlot(chart: DelayPlotContext): void {
  const { n, p, c, w, h, inputDomain } = chart;
  const { split, sides } = delayLayout(n, inputDomain);
  const { left, right, leftName, rightName } = plotTimes(chart);
  const span = Math.max(left, right) * 3.6;
  const floor = sides ? [0.5, 0.92] : [0.88];
  const tall = h * (sides ? 0.27 : 0.56);
  for (const { ms, row, count } of repeats(left, right, sides, sides && p.PingPong >= 0.5, span)) {
    const height = Math.max(1, tall * p.Feedback ** count);
    c.fillStyle = row ? RIGHT_COLOR : LEFT_COLOR;
    c.fillRect(8 + ((w - 16) * ms) / span, h * floor[row] - height, 2.6, height);
  }
  const caption = (prefix: string, name: string, ms: number) =>
    [prefix, name, Math.round(ms) + " ms"].filter(Boolean).join(" ");
  c.font = "11px monospace";
  c.textAlign = "left";
  c.fillStyle = LEFT_COLOR;
  c.fillText(caption(split ? "L" : "", leftName, left), 9, 13);
  c.textAlign = "right";
  c.fillStyle = split ? RIGHT_COLOR : "#a9bac4";
  c.fillText(
    split ? caption("R", rightName, right) : labels.echoMode[Math.round(p.Type)],
    w - 9,
    13
  );
  c.textAlign = "left";
}

const time = (ms: number): Parameter => [10, 900, ms, "ms"] as unknown as Parameter;
const division = (label: string): Parameter =>
  [
    0,
    divisions.length - 1,
    divisions.findIndex((d) => d.label === label),
    "division",
    1,
  ] as unknown as Parameter;

export const delay = {
  name: "Delay",
  color: "#bea6ff",
  description:
    "Delay for mono, per-voice and stereo cables. A stereo cable gives left and right their own times, with crosstalk and ping pong. Tape and BBD bend the pitch of the repeats when the time moves. Clean never does.",
  inputs: { In: ["audio", "cv", "pitch", "gate", "trigger", "velocity", "stereo"] },
  outputs: { Out: "audio", Pair: "stereo" },
  params: {
    Time: time(345),
    TimeR: time(460),
    Division: division("1/8."),
    DivisionR: division("1/4"),
    Feedback: [0, 1, 0.39, "%"],
    Cross: [0, 1, 0.7, "%"],
    PingPong: [0, 1, 0, "switch", 1],
    Tone: [150, TONE_TOP, TONE_TOP, "Hz", 0, "log"],
    Mix: [0, 1, 0.24, "%"],
    ...delayParams,
  },
  render: delayPlot,
  trace: traceDelay,
} as unknown as ModuleDefinition;
