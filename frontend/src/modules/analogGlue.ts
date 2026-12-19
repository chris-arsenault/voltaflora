import type { KernelContext, ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import {
  CYAN,
  PINK,
  TAU,
  type FxPlotContext,
  createBiquad,
  makeDelayLine,
  makeStereoFx,
  readDelayLinear,
  runBiquad,
  setBiquadPeak,
} from "./fxShared";

const CONTINUOUS = ["audio", "cv", "pitch", "gate", "trigger", "velocity"];
const GATE = ["trigger", "gate"];

function stepVactrol(
  current: number,
  target: number,
  attackAlpha: number,
  decayMs: number,
  color: number,
  sr: number
): number {
  if (target > current) return current + (target - current) * attackAlpha;
  const slowTail = 0.32 + 1.68 * (1 - current) ** (0.55 + color * 0.85);
  const decaySec = Math.max(0.005, decayMs * 0.001 * slowTail);
  return current + (target - current) * (1 - Math.exp(-1 / (sr * decaySec)));
}

function prepareLpg({ r, o, p, s, sr, host }: KernelContext): () => void {
  const inSig = r.In;
  const cvSig = r.CV;
  const strikeSig = r.Strike;
  const outSig = o.Out;
  let vactrol = 0;
  let burst = 0;
  let prevStrike = false;
  let ic1 = 0;
  let ic2 = 0;
  const attackAlpha = 1 - Math.exp(-1 / (sr * 0.0022));
  const burstDecay = Math.exp(-1 / (sr * 0.006));

  return () => {
    const hit = strikeSig.v > 0;
    const noteAttack = Boolean(host?.attack && strikeSig === host.signals?.["note.Trigger"]);
    if (hit && (!prevStrike || noteAttack)) burst = 1;
    prevStrike = hit;
    burst = burst > 1e-4 ? burst * burstDecay : 0;

    const target = clamp(p.Offset + Math.max(0, cvSig.v, burst), 0, 1);
    vactrol = stepVactrol(vactrol, target, attackAlpha, p.Decay, p.Color, sr);
    s.vactrol = vactrol;

    const x = inSig.v;
    if (p.Mode === 0) {
      outSig.v = Math.tanh(x * (1 + 0.35 * p.Color)) * vactrol;
      return;
    }
    const cutHz = clamp(32 * 480 ** (vactrol ** (0.72 + 0.45 * p.Color)), 25, sr * 0.44);
    const g = Math.tan((Math.PI * cutHz) / sr);
    const k = 2 - 1.72 * p.Res * (0.25 + 0.75 * vactrol);
    const driven = Math.tanh(x * (1 + 0.65 * p.Color));
    const a = (ic1 + g * (driven - ic2)) / (1 + g * (g + k));
    const b = ic2 + g * a;
    ic1 = 2 * a - ic1;
    ic2 = 2 * b - ic2;
    const gain = p.Mode === 2 ? vactrol ** 0.78 : 1;
    outSig.v = Math.tanh(b) * gain;
  };
}

function lpgPlot({ p, c, w, h, line, live }: FxPlotContext): void {
  const v = typeof live?.vactrol === "number" ? live.vactrol : clamp(p.Offset + 0.55);
  line(
    (x: number) => 0.86 - 0.72 * Math.exp((-4.5 * x) / (0.35 + p.Decay / 1200)),
    "#ffca85",
    1.7,
    true
  );
  c.fillStyle = "#ffca8566";
  c.fillRect(0, h * (0.86 - 0.72 * v), w, 1.5);
  c.font = "11px monospace";
  c.fillStyle = "#ffe5be";
  const label = ["VCA", "LP", "Both"][p.Mode] ?? "Both";
  c.fillText(`${label}  ${Math.round(p.Decay)} ms`, 9, h - 7);
}

const ENS_SLOW_HZ = [0.48, 0.86, 0.64];
const ENS_PHASES = [0, (TAU * 1) / 3, (TAU * 2) / 3];
const ENS_L_WEIGHTS: ReadonlyArray<[number, number]> = [
  [1, 0],
  [0.72, 0.28],
  [0.38, 0.62],
];
const ENS_R_WEIGHTS: ReadonlyArray<[number, number]> = [
  [0.62, 0.38],
  [0.28, 0.72],
  [0, 1],
];

function buildEnsemble(ctx: KernelContext, wet: { l: number; r: number }) {
  const { s, p, sr } = ctx;
  const lineL = (s.lineL ??= makeDelayLine(sr, 0.04));
  const lineR = (s.lineR ??= makeDelayLine(sr, 0.04));
  let pos = 0;
  let slowPhase = 0;
  let fastPhase = 0;
  let lpL = 0;
  let lpR = 0;
  const baseLag = sr * 0.0085;

  return (l: number, r: number) => {
    const mode = p.Mode;
    const slowHz = ENS_SLOW_HZ[mode] ?? 0.64;
    const fastHz = mode === 2 ? 5.9 : 5.2;
    const depthSec = (mode === 2 ? 0.0052 : 0.0038) * p.Depth;
    const shimSec = 0.0014 * p.Shimmer * (mode === 2 ? 1.25 : 0.85);
    const alpha = 1 - Math.exp((-TAU * (15500 - 11500 * p.Warmth)) / sr);
    const drive = 1 + 1.4 * p.Warmth;

    lineL[pos] = Math.tanh(l * drive) / drive;
    lineR[pos] = Math.tanh(r * drive) / drive;

    let outL = 0;
    let outR = 0;
    for (let i = 0; i < 3; i++) {
      const ph = ENS_PHASES[i];
      const mod = Math.sin(slowPhase + ph) * depthSec + Math.sin(fastPhase + ph * 1.5) * shimSec;
      const lag = Math.max(2, baseLag + sr * mod);
      const tapL = readDelayLinear(lineL, pos, lag);
      const tapR = readDelayLinear(lineR, pos, lag + sr * 0.0007 * (i - 1));
      const [wlL, wlR] = ENS_L_WEIGHTS[i];
      const [wrL, wrR] = ENS_R_WEIGHTS[i];
      outL += tapL * wlL + tapR * wlR;
      outR += tapL * wrL + tapR * wrR;
    }
    lpL += alpha * (outL * 0.42 - lpL);
    lpR += alpha * (outR * 0.42 - lpR);
    wet.l = lpL;
    wet.r = lpR;

    pos = pos + 1 === lineL.length ? 0 : pos + 1;
    slowPhase = (slowPhase + (TAU * slowHz) / sr) % TAU;
    fastPhase = (fastPhase + (TAU * fastHz) / sr) % TAU;
    s.a = slowPhase;
  };
}

function ensemblePlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  const cols = [CYAN, "#a3f2cf", PINK];
  for (let i = 0; i < 3; i++) {
    const off = (TAU * i) / 3;
    const y = (u: number) =>
      0.5 + 0.26 * p.Depth * Math.sin(u + off) + 0.08 * p.Shimmer * Math.sin(5 * u + off);
    line((x: number) => y(x * TAU), cols[i], 1.35);
    if (live) dot((w * phase) / TAU, h * y(phase), 2.8, cols[i]);
  }
}

function saturateTapePair(x: number, drive: number, asym: number): number {
  const g = 1 + 4.2 * drive * drive;
  return (Math.tanh(x * g + asym) - Math.tanh(asym)) / Math.tanh(g);
}

function buildTape(ctx: KernelContext, wet: { l: number; r: number }) {
  const { s, p, sr } = ctx;
  const lineL = (s.lineL ??= makeDelayLine(sr, 0.02));
  const lineR = (s.lineR ??= makeDelayLine(sr, 0.02));
  const bumpL = createBiquad();
  const bumpR = createBiquad();
  let lastSpeed = -1;
  let lastBump = -1;
  let pos = 0;
  let wow = 0;
  let flt = 0.23;
  let prevL = 0;
  let prevR = 0;
  let hfL = 0;
  let hfR = 0;
  const speedBumpHz = [56, 78, 112];
  const speedRollHz = [10500, 15200, 19500];

  return (l: number, r: number) => {
    if (p.Speed !== lastSpeed || p.Bump !== lastBump) {
      lastSpeed = p.Speed;
      lastBump = p.Bump;
      const hz = speedBumpHz[p.Speed] ?? 78;
      setBiquadPeak(bumpL, hz, 1.15, p.Bump * 5.2, sr);
      setBiquadPeak(bumpR, hz, 1.15, p.Bump * 5.2, sr);
    }
    const bl = runBiquad(bumpL, l);
    const br = runBiquad(bumpR, r);
    const asym = 0.08 * p.Drive;
    const midL = (prevL + bl) * 0.5;
    const midR = (prevR + br) * 0.5;
    prevL = bl;
    prevR = br;
    const satL =
      (saturateTapePair(midL, p.Drive, asym) + saturateTapePair(bl, p.Drive, asym)) * 0.5;
    const satR =
      (saturateTapePair(midR, p.Drive, asym) + saturateTapePair(br, p.Drive, asym)) * 0.5;

    const energy = Math.min(1, (Math.abs(satL) + Math.abs(satR)) * 0.5);
    const baseCut = speedRollHz[p.Speed] ?? 15200;
    const cut = Math.max(2200, baseCut * (1 - 0.52 * p.Glue * energy));
    const alpha = 1 - Math.exp((-TAU * cut) / sr);
    hfL += alpha * (satL - hfL);
    hfR += alpha * (satR - hfR);

    const bleed = 0.045 * p.Glue;
    lineL[pos] = hfL + hfR * bleed;
    lineR[pos] = hfR + hfL * bleed;

    const drift = p.Flutter * (0.0022 * Math.sin(TAU * wow) + 0.00038 * Math.sin(TAU * flt));
    const driftR =
      p.Flutter * (0.0022 * Math.sin(TAU * wow + 0.4) + 0.00038 * Math.sin(TAU * flt + 1.1));
    const center = sr * 0.004;
    wet.l = readDelayLinear(lineL, pos, center + sr * drift);
    wet.r = readDelayLinear(lineR, pos, center + sr * driftR);

    pos = pos + 1 === lineL.length ? 0 : pos + 1;
    wow = (wow + 0.58 / sr) % 1;
    flt = (flt + 6.9 / sr) % 1;
  };
}

function tapePlot({ p, c, h, line }: FxPlotContext): void {
  const drive = 1 + 4.2 * p.Drive * p.Drive;
  line(
    (x: number) => 0.5 - 0.36 * (Math.tanh((x * 2 - 1) * drive) / Math.tanh(drive)),
    "#f7be8b",
    1.8
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffe0c2";
  const ips = ["7.5 ips", "15 ips", "30 ips"][p.Speed] ?? "15 ips";
  c.fillText(`${ips}  Bump ${Math.round(p.Bump * 100)}%`, 9, h - 7);
}

export const analogGlueModules: Record<string, ModuleDefinition> = {
  lpg: {
    name: "Low-Pass Gate",
    color: "#ffca85",
    inputs: { In: CONTINUOUS, CV: CONTINUOUS, Strike: GATE },
    outputs: { Out: "audio" },
    params: {
      Offset: [0, 1, 0.06, "%"],
      Decay: [20, 2500, 320, "ms", 0, "log"],
      Res: [0, 1, 0.25, "%"],
      Mode: [0, 2, 2, "lpgMode", 1],
      Color: [0, 1, 0.48, "%"],
    },
    description:
      "Buchla-style vactrol low-pass gate. Strike triggers an optical LED/LDR decay coupling amplitude and low-pass brightness.",
    prepare: prepareLpg,
    render: lpgPlot,
  },
  ensemble: makeStereoFx({
    name: "BBD Ensemble",
    color: "#7ee8dc",
    description:
      "Three-phase bucket-brigade stereo ensemble chorus inspired by classic Juno and Solina strings.",
    params: {
      Mode: [0, 2, 2, "ensMode", 1],
      Depth: [0, 1, 0.58, "%"],
      Shimmer: [0, 1, 0.42, "%"],
      Warmth: [0, 1, 0.45, "%"],
      Mix: [0, 1, 0.55, "%"],
    },
    tailGap: 0.04,
    render: ensemblePlot,
    build: buildEnsemble,
  }),
  tape: makeStereoFx({
    name: "Tape & Console",
    color: "#f7be8b",
    description:
      "Analog tape and console warmer with speed-tuned head bump, 2x-oversampled hysteresis saturation, HF self-erasure, and wow/flutter.",
    params: {
      Drive: [0, 1, 0.34, "%"],
      Bump: [0, 1, 0.3, "%"],
      Speed: [0, 2, 1, "tapeSpeed", 1],
      Flutter: [0, 1, 0.16, "%"],
      Glue: [0, 1, 0.3, "%"],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.02,
    render: tapePlot,
    build: buildTape,
  }),
};
