import { allocDelayRing, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { portScalar } from "./dspHelpers";
import { makeStereoFx, type FxPlotContext } from "./fxShared";

const grainCount = 8;
const captureSeconds = 2;
const flashSeconds = 0.055;
const waveformColumns = 128;

type Ring = ReturnType<typeof allocDelayRing>;

function capture(ctx: ModuleTraceContext, ring: Ring, input: Expr, frozen: Expr): void {
  if (!frozen.poly) {
    ctx.builder.emitLazyGtS1(
      frozen,
      ctx.builder.constExpr(0.5, false),
      () => 0,
      () => {
        emitDelayWrite(ctx, ring, input);
        return 0;
      }
    );
    return;
  }
  // Each voice can freeze independently. Restore the cursor and write back the same sample
  // on frozen lanes, leaving both their buffer content and position intact.
  const { dsp } = ctx;
  const head = ring.buf.readScalar(0);
  const previous = emitDelayRead(ctx, ring, 0, 2);
  emitDelayWrite(ctx, ring, dsp`${frozen} > 0.5 ? ${previous} : ${input}`);
  const next = dsp`${head} + 1`;
  ring.buf.writeScalar(0, dsp`${frozen} > 0.5 ? ${head} : (${next} >= ${ring.cap} ? 0 : ${next})`);
}

function traceCloud(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr, builder } = ctx;
  const left = allocDelayRing(ctx, "clRL", captureSeconds);
  const right = allocDelayRing(ctx, "clRR", captureSeconds);
  const cap = left.cap;
  const freeze = ctx.state("clFrozen", 0, null);
  const frozen = dsp`${p.Freeze} > 0.5 ? 1 : (${portScalar(r.Freeze)} > 0 ? 1 : 0)`;
  freeze.write(frozen);
  capture(ctx, left, inL, frozen);
  capture(ctx, right, inR, frozen);
  const head = left.buf.readScalar(0);
  ctx.bindState("cloudFrozen", freeze, ["flag", 0]);
  ctx.bindState("cloudLeft", left.buf, ["cells", 0, cap + 1]);
  ctx.bindState("cloudRight", right.buf, ["cells", 0, cap + 1]);

  const duration = dsp`max(1, round(${p.Size} * ${sr / 1000}))`;
  const pitch = dsp`exp2(${p.Pitch} / 12)`;
  const speed = dsp`${pitch} - (1 - ${frozen})`;
  const rng = ctx.state("clRng", 0, null);
  const position = dsp`clamp(${p.Position} + 0.25 * ${p.Spread} * ${rng.noise()}, 0, 1)`;
  const pan = dsp`${p.Spread} * ${rng.noise()}`;
  const lag = dsp`clamp(${position} * ${cap}, 4 + max(0, ${speed}) * ${duration}, ${cap - 4} + min(0, ${speed}) * ${duration})`;
  const start = dsp`${head} - ${lag}`;
  const origin = dsp`${start} % ${cap}`;

  const clock = ctx.state("clClock", 1, null);
  const density = p.Density;
  const rate = dsp`${density} > 0 ? 0.8 + ${density} * ${density} * (min(80, ${grainCount * sr} / ${duration}) - 0.8) : 0`;
  const time = dsp`min(1, ${clock.read()} + ${rate} / ${sr})`;
  let pending = dsp`${rate} > 0 ? (${time} >= 1 ? 1 : 0) : 0`;
  const due = pending;
  let sumL = builder.constExpr(0, ctx.poly);
  let sumR = sumL;
  let weight = sumL;
  for (let i = 0; i < grainCount; i++) {
    const grain = ctx.stateBuffer(`clGrain${i}`, 5);
    ctx.bindState(`cloudGrain${i}`, grain, ["cells", 0, 3]);
    const previousAge = grain.readScalar(0);
    const previousDuration = grain.readScalar(1);
    const launch = dsp`${previousAge} + 1 >= ${previousDuration} ? ${pending} : 0`;
    pending = dsp`${pending} - ${launch}`;
    const age = dsp`${launch} > 0 ? 0 : min(${previousAge} + 1, ${sr})`;
    const length = dsp`${launch} > 0 ? ${duration} : ${previousDuration}`;
    const source = dsp`${launch} > 0 ? ${origin} : ${grain.readScalar(2)}`;
    const ratio = dsp`${launch} > 0 ? ${pitch} : ${grain.readScalar(3)}`;
    const balance = dsp`${launch} > 0 ? ${pan} : ${grain.readScalar(4)}`;
    grain.writeScalar(0, age);
    grain.writeScalar(1, length);
    grain.writeScalar(2, source);
    grain.writeScalar(3, ratio);
    grain.writeScalar(4, balance);

    const phase = dsp`min(1, ${age} / max(1, ${length}))`;
    const distance = dsp`${head} - ${source} - ${age} * ${ratio}`;
    const readLag = dsp`${distance} % ${cap}`;
    // A freeze transition can bring an already playing grain across the capture seam.
    const edge = dsp`clamp((min(${readLag}, ${cap} - ${readLag}) - 2) / 16, 0, 1)`;
    const window = dsp`(0.5 - 0.5 * cosTurns(${phase})) * ${edge}`;
    const read = (ring: Ring, level: Expr) => {
      const play = () => {
        const sample = emitDelayRead(ctx, ring, readLag, 1);
        return dsp`${sample} * ${window} * sqrt(${level})`;
      };
      return window.poly
        ? play()
        : builder.emitLazyGtS1(window, builder.constExpr(0, false), play, () => 0);
    };
    const l = read(left, dsp`0.5 * (1 - ${balance})`);
    const r = read(right, dsp`0.5 * (1 + ${balance})`);
    sumL = dsp`${sumL} + ${l}`;
    sumR = dsp`${sumR} + ${r}`;
    weight = dsp`${weight} + ${window}`;
  }
  clock.write(dsp`${due} > ${pending} ? 0 : ${time}`);
  const gain = dsp`1.25 / max(1, ${weight})`;
  return { l: dsp`${sumL} * ${gain}`, r: dsp`${sumR} * ${gain}` };
}

interface CloudDisplay {
  head: number;
  frozen: boolean;
  peaks: Float32Array;
  grains: Array<{ start: number; opacity: number }>;
}

export function cloudDisplay(
  state: Record<string, unknown>,
  sampleRate: number
): CloudDisplay | undefined {
  const left = state.cloudLeft;
  const right = state.cloudRight;
  if (!(left instanceof Float64Array) || !(right instanceof Float64Array)) return;
  const capacity = left.length - 1;
  const peaks = new Float32Array(waveformColumns * 2);
  for (let column = 0; column < waveformColumns; column++) {
    const start = 1 + Math.floor((column * capacity) / waveformColumns);
    const end = 1 + Math.floor(((column + 1) * capacity) / waveformColumns);
    let low = 0;
    let high = 0;
    for (let i = start; i < end; i += 8) {
      low = Math.min(low, left[i], right[i]);
      high = Math.max(high, left[i], right[i]);
    }
    peaks[2 * column] = low;
    peaks[2 * column + 1] = high;
  }
  const grains: CloudDisplay["grains"] = [];
  for (let i = 0; i < grainCount; i++) {
    const grain = state[`cloudGrain${i}`];
    if (!(grain instanceof Float64Array)) continue;
    const [age, length, start] = grain;
    if (!length) continue;
    const life = Math.max(length, flashSeconds * sampleRate);
    if (age < life) grains.push({ start: start / capacity, opacity: 1 - age / life });
  }
  return { head: left[0] / capacity, frozen: Boolean(state.cloudFrozen), peaks, grains };
}

function drawCapture(
  c: CanvasRenderingContext2D,
  w: number,
  h: number,
  mid: number,
  cloud: CloudDisplay
): void {
  const columnWidth = w / waveformColumns;
  c.fillStyle = cloud.frozen ? "#83d5ec90" : "#b89effa0";
  for (let i = 0; i < waveformColumns; i++) {
    const lo = Math.max(-1, cloud.peaks[2 * i]);
    const hi = Math.min(1, cloud.peaks[2 * i + 1]);
    c.fillRect(i * columnWidth, mid - hi * mid, columnWidth, (hi - lo) * mid);
  }
  for (const grain of cloud.grains) {
    c.fillStyle = `rgba(255,215,145,${grain.opacity})`;
    c.fillRect(grain.start * w, mid - 6, 2, 13);
  }
  c.fillStyle = cloud.frozen ? "#83d5ec" : "#eef6ff";
  c.fillRect(Math.min(w - 1, cloud.head * w), 2, 1, h - 18);
}

function drawCloud({ p, c, w, h, live }: FxPlotContext): void {
  const cloud = live?.cloud as CloudDisplay | undefined;
  const frozen = cloud?.frozen ?? p.Freeze > 0.5;
  const mid = (h - 15) / 2;
  const position = cloud ? (cloud.head - p.Position + 1) % 1 : 1 - p.Position;

  c.fillStyle = "#b89eff35";
  c.fillRect(0, mid, w, 1);
  if (cloud) drawCapture(c, w, h, mid, cloud);
  c.fillStyle = "#b89eff";
  c.fillRect(Math.min(w - 2, position * w), 2, 2, h - 18);
  c.font = "10px monospace";
  c.fillStyle = "#e0d4ff";
  const status = cloud ? "Recording" : "2 s buffer";
  c.fillText(frozen ? "Frozen" : status, 7, h - 4);
}

export const granularCloud = makeStereoFx({
  name: "Granular Cloud",
  color: "#b89eff",
  description:
    "Resamples a rolling two-second stereo capture as overlapping grains. Density sets grain rate. Freeze holds the capture, and Position or dragging the waveform scrubs it.",
  extraInputs: { Freeze: ["trigger", "gate"] },
  params: {
    Position: [0, 1, 0.25, "%"],
    Size: [20, 400, 120, "ms", 0, "log"],
    Density: [0, 1, 0.72, "%"],
    Pitch: [-24, 24, 0, "st"],
    Spread: [0, 1, 0.55, "%"],
    Freeze: [0, 1, 0, "switch", 1],
    Mix: [0, 1, 0.65, "%"],
  },
  withMonoOut: true,
  tailGap: 0.1,
  render: drawCloud,
  traceWet: traceCloud,
});
