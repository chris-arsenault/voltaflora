import {
  allocDelayRing,
  emitAllpass1Chain,
  emitDelayRead,
  emitDelayWrite,
  emitFdn8,
} from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { portStereo, traceDelayHeadColor, traceDelayHeadDrift } from "./dspHelpers";
import { delayParams, filterParams, filterPlot, traceStereoFilterPair } from "./tone";

const tau = 2 * Math.PI;
const mix = (v: number) => [0, 1, v, "%"];
const rate = (v: number) => [0.03, 8, v, "Hz", 0, "log"];
const feedback = (v: number) => [0, 0.94, v, "%"];

export const divisions = [32, 16, 8, 4, 2, 1].flatMap((d) => [
  { label: "1/" + d + "T", beats: 8 / (3 * d) },
  { label: "1/" + d, beats: 4 / d },
  { label: "1/" + d + ".", beats: 6 / d },
]);

const DIVISION_BEATS = divisions.map((d) => d.beats);

export const secondsFor = (index: number, bpm: number) => (divisions[index].beats * 60) / bpm;

const division = (label: string) => [
  0,
  divisions.length - 1,
  divisions.findIndex((d) => d.label === label),
  "division",
  1,
];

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
    prepare: () => () => {},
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

function traceSyncDelaySide(
  ctx: ModuleTraceContext,
  side: "Left" | "Right",
  ring: { buf: import("../engine/dsp/types").StateBuffer; cap: number },
  beatsTbl: import("../engine/dsp/types").StateBuffer,
  divParam: Expr
): Expr {
  const { dsp, p, sr } = ctx;
  const fadeStep = 1 / (0.018 * sr);
  const sharedLag = !divParam.poly;
  const mkSt = (tag: string, init: number) =>
    sharedLag ? ctx.sharedState(tag, init, null) : ctx.state(tag, init, null);

  let curLag!: Expr;
  let prevLag!: Expr;
  let fadeCur!: Expr;
  let nextFade!: Expr;
  let oneS1: Expr | null = null;
  const traceLagMachine = () => {
    const initSt = mkSt(`${side}:init`, 0);
    const lagSt = mkSt(`${side}:lag`, 0);
    const prevSt = mkSt(`${side}:prev`, 0);
    const fadeSt = mkSt(`${side}:fade`, 1);

    const beats = beatsTbl.readAt(divParam, 0, DIVISION_BEATS.length);
    const bpm = dsp`max(1, ${ctx.extShared("host.bpm")})`;
    const targetLag = dsp`(${sr} * (${beats} * 60)) / ${bpm}`;

    const first = dsp`${initSt.read()} < 0.5 ? 1 : 0`;
    initSt.write(1);
    const cur0 = dsp`${first} > 0.5 ? ${targetLag} : ${lagSt.read()}`;
    const prev0 = dsp`${first} > 0.5 ? ${targetLag} : ${prevSt.read()}`;
    const fade0 = dsp`${first} > 0.5 ? 1 : ${fadeSt.read()}`;

    const startFade = dsp`abs(${cur0} - ${targetLag}) > 1e-9 ? (${fade0} >= 1 ? 1 : 0) : 0`;
    curLag = dsp`${startFade} > 0.5 ? ${targetLag} : ${cur0}`;
    prevLag = dsp`${startFade} > 0.5 ? ${cur0} : ${prev0}`;
    fadeCur = dsp`${startFade} > 0.5 ? 0 : ${fade0}`;
    nextFade = dsp`${fadeCur} < 1 ? min(1, ${fadeCur} + ${fadeStep}) : 1`;

    lagSt.write(curLag);
    prevSt.write(prevLag);
    fadeSt.write(nextFade);
    if (sharedLag) oneS1 = ctx.builder.constExpr(1, false);
  };
  if (sharedLag) {
    ctx.builder.beginSampleSegment(false, traceLagMachine);
  } else {
    traceLagMachine();
  }

  const offset = side === "Left" ? 0 : 0.17;
  const drift = traceDelayHeadDrift(ctx, `${side}:hd`, curLag, p.Type, p.Age, offset);
  const maxLag = ring.cap - 2;
  const curReadLag = dsp`clamp(${curLag} + ${drift}, 0, ${maxLag})`;
  const oldReadLag = dsp`clamp(${prevLag}, 0, ${maxLag})`;
  const sample = emitDelayRead(ctx, ring, curReadLag, 0);
  const old =
    oneS1 && !fadeCur.poly
      ? ctx.builder.emitLazyGtS1(
          oneS1,
          fadeCur,
          () => emitDelayRead(ctx, ring, oldReadLag, 0),
          () => sample
        )
      : emitDelayRead(ctx, ring, oldReadLag, 0);

  const blended = dsp`${fadeCur} >= 1 ? ${sample} : lerp(${old}, ${sample}, ${nextFade})`;
  return traceDelayHeadColor(ctx, `${side}:hd`, blended, curLag, p.Type, p.Age);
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

function delayPlot({ p, c, w, h, bpm }: Record<string, any>) {
  c.font = "11px monospace";
  for (const [key, y, col] of [
    ["Left", 0.33, cyan],
    ["Right", 0.79, pink],
  ] as const) {
    const d = divisions[p[key]];
    c.fillStyle = col;
    c.fillText(
      (key === "Left" ? "L " : "R ") +
        d.label +
        "  " +
        Math.round(secondsFor(p[key], bpm) * 1000) +
        " ms",
      9,
      h * y - 3
    );
    const span = Math.max(divisions[p.Left].beats, divisions[p.Right].beats) * 3.5;
    for (let i = 1; i * d.beats < span && i <= 32; i++) {
      const height = h * 0.3 * p.Feedback ** (i - 1);
      c.fillRect(115 + ((w - 118) * i * d.beats) / span, h * y - height, 3, height);
    }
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
  syncdelay: stereoEffect(
    "Sync delay",
    "#bea6ff",
    "Independent stereo divisions. Dot = dotted, T = triplet. Cross feeds the opposite side. Select Clean, Tape or BBD. Raise Age for more wobble or darker bucket-brigade repeats.",
    {
      Left: division("1/8."),
      Right: division("1/4"),
      Feedback: feedback(0.4),
      Cross: mix(0.7),
      Mix: mix(0.32),
      ...delayParams,
    },
    (ctx, inL, inR) => {
      const { dsp, p } = ctx;
      const maxSec = secondsFor(divisions.length - 1, 35) + 0.02;
      const ringL = allocDelayRing(ctx, "sdL", maxSec);
      const ringR = allocDelayRing(ctx, "sdR", maxSec);
      const beatsTbl = ctx.stateBuffer("__divBeats", DIVISION_BEATS.length, DIVISION_BEATS, true);

      const a = traceSyncDelaySide(ctx, "Left", ringL, beatsTbl, p.Left);
      const b = traceSyncDelaySide(ctx, "Right", ringR, beatsTbl, p.Right);
      const cross = dsp`(${b} - ${a}) * ${p.Cross}`;
      emitDelayWrite(ctx, ringL, dsp`${inL} + (${a} + ${cross}) * ${p.Feedback}`);
      emitDelayWrite(ctx, ringR, dsp`${inR} + (${b} - ${cross}) * ${p.Feedback}`);
      return { l: a, r: b };
    },
    delayPlot,
    secondsFor(divisions.length - 1, 35) + 0.025
  ),
};
