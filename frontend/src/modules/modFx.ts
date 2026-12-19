import type { KernelContext, ModuleDefinition } from "../engine/model";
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
  setBiquadHighpass,
  setBiquadLowpass,
} from "./fxShared";

function buildFlanger(ctx: KernelContext, wet: { l: number; r: number }) {
  const { s, p, sr } = ctx;
  const lineL = (s.lineL ??= makeDelayLine(sr, 0.03));
  const lineR = (s.lineR ??= makeDelayLine(sr, 0.03));
  let pos = 0;
  let phase = 0;

  return (l: number, r: number) => {
    const manualSec = 0.00035 + 0.009 * p.Manual;
    const depthSec = 0.0045 * p.Depth;
    const lagL = Math.max(1.5, sr * (manualSec + depthSec * (0.5 + 0.5 * Math.sin(phase))));
    const lagR = Math.max(
      1.5,
      sr * (manualSec + depthSec * (0.5 + 0.5 * Math.sin(phase + p.Width * Math.PI)))
    );
    const outL = readDelayLinear(lineL, pos, lagL);
    const outR = readDelayLinear(lineR, pos, lagR);
    lineL[pos] = Math.tanh(l + outL * p.Feedback);
    lineR[pos] = Math.tanh(r + outR * p.Feedback);
    wet.l = outL;
    wet.r = outR;
    pos = pos + 1 === lineL.length ? 0 : pos + 1;
    phase = (phase + (TAU * p.Rate) / sr) % TAU;
    s.a = phase;
  };
}

function flangerPlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  for (let side = 0; side < 2; side++) {
    const col = side ? PINK : CYAN;
    const off = side * p.Width * Math.PI;
    const y = (u: number) => 0.5 - 0.28 * p.Depth * Math.sin(u + off);
    line((x: number) => y(x * TAU), col, 1.5);
    if (live) dot((w * phase) / TAU, h * y(phase), 2.8, col);
  }
}

function buildTremolo(ctx: KernelContext, wet: { l: number; r: number }) {
  const { s, p, sr } = ctx;
  const lpL = createBiquad();
  const lpR = createBiquad();
  const hpL = createBiquad();
  const hpR = createBiquad();
  setBiquadLowpass(lpL, 650, 0.707, sr);
  setBiquadLowpass(lpR, 650, 0.707, sr);
  setBiquadHighpass(hpL, 650, 0.707, sr);
  setBiquadHighpass(hpR, 650, 0.707, sr);
  let phase = 0;

  return (l: number, r: number) => {
    const shapeWave = (ph: number) => {
      const sVal = Math.sin(ph);
      const shaped = p.Shape <= 0.5 ? sVal : Math.tanh(sVal * (1 + (p.Shape - 0.5) * 14));
      return 0.5 + 0.5 * shaped;
    };
    const stereoOff = p.Mode === 2 ? Math.PI : p.Spread * Math.PI;
    const mL = 1 - p.Depth * shapeWave(phase);
    const mR = 1 - p.Depth * shapeWave(phase + stereoOff);
    if (p.Mode === 1) {
      const mHiL = 1 - p.Depth * shapeWave(phase + Math.PI);
      const mHiR = 1 - p.Depth * shapeWave(phase + stereoOff + Math.PI);
      wet.l = runBiquad(lpL, l) * mL + runBiquad(hpL, l) * mHiL;
      wet.r = runBiquad(lpR, r) * mR + runBiquad(hpR, r) * mHiR;
    } else {
      wet.l = l * mL;
      wet.r = r * mR;
    }
    phase = (phase + (TAU * p.Rate) / sr) % TAU;
    s.a = phase;
  };
}

function tremoloPlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  const off = p.Mode === 2 ? Math.PI : p.Spread * Math.PI;
  for (let side = 0; side < 2; side++) {
    const col = side ? PINK : CYAN;
    const y = (u: number) => 0.2 + 0.6 * p.Depth * (0.5 + 0.5 * Math.sin(u + side * off));
    line((x: number) => y(x * TAU), col, 1.45);
    if (live) dot((w * phase) / TAU, h * y(phase), 2.8, col);
  }
}

function rotaryHornHz(mode: number, speed: number): number {
  if (mode === 0) return 0.5 + 9 * speed;
  if (mode === 1) return 0.8 + 1.4 * speed;
  return 4.2 + 4.4 * speed;
}

function buildRotary(ctx: KernelContext, wet: { l: number; r: number }) {
  const { s, p, sr } = ctx;
  const lineL = (s.lineL ??= makeDelayLine(sr, 0.03));
  const lineR = (s.lineR ??= makeDelayLine(sr, 0.03));
  const lpL = createBiquad();
  const lpR = createBiquad();
  const hpL = createBiquad();
  const hpR = createBiquad();
  setBiquadLowpass(lpL, 800, 0.707, sr);
  setBiquadLowpass(lpR, 800, 0.707, sr);
  setBiquadHighpass(hpL, 800, 0.707, sr);
  setBiquadHighpass(hpR, 800, 0.707, sr);
  let pos = 0;
  let hornPh = 0;
  let drumPh = 0;

  return (l: number, r: number) => {
    const drive = 1 + 2.8 * p.Drive;
    lineL[pos] = Math.tanh(l * drive) / Math.tanh(drive);
    lineR[pos] = Math.tanh(r * drive) / Math.tanh(drive);

    const hornHz = rotaryHornHz(p.Mode, p.Speed);
    const drumHz = hornHz * 0.78;
    const depth = 0.0028 * p.Depth;
    const base = sr * 0.0045;
    const hLagL = base + sr * depth * Math.sin(hornPh);
    const hLagR = base + sr * depth * Math.cos(hornPh);

    if (p.Mode === 0) {
      wet.l = readDelayLinear(lineL, pos, hLagL);
      wet.r = readDelayLinear(lineR, pos, hLagR);
    } else {
      const dLagL = base + sr * depth * 0.65 * Math.sin(drumPh + 0.5);
      const dLagR = base + sr * depth * 0.65 * Math.cos(drumPh + 0.5);
      const hornL =
        runBiquad(hpL, readDelayLinear(lineL, pos, hLagL)) *
        (0.72 + 0.28 * p.Depth * Math.cos(hornPh));
      const hornR =
        runBiquad(hpR, readDelayLinear(lineR, pos, hLagR)) *
        (0.72 - 0.28 * p.Depth * Math.cos(hornPh));
      const drumL =
        runBiquad(lpL, readDelayLinear(lineL, pos, dLagL)) *
        (0.78 + 0.22 * p.Depth * Math.cos(drumPh));
      const drumR =
        runBiquad(lpR, readDelayLinear(lineR, pos, dLagR)) *
        (0.78 - 0.22 * p.Depth * Math.cos(drumPh));
      wet.l = hornL + drumL;
      wet.r = hornR + drumR;
    }

    pos = pos + 1 === lineL.length ? 0 : pos + 1;
    hornPh = (hornPh + (TAU * hornHz) / sr) % TAU;
    drumPh = (drumPh + (TAU * drumHz) / sr) % TAU;
    s.a = hornPh;
  };
}

function rotaryPlot({ p, line, live, dot, w, h }: FxPlotContext): void {
  const phase = typeof live?.phase === "number" ? live.phase : 0;
  line((x: number) => 0.34 + 0.22 * p.Depth * Math.sin(x * TAU), CYAN, 1.5);
  line((x: number) => 0.66 + 0.22 * p.Depth * Math.cos(x * TAU), PINK, 1.5);
  if (live) {
    dot((w * phase) / TAU, h * (0.34 + 0.22 * p.Depth * Math.sin(phase)), 2.8, CYAN);
    dot((w * phase) / TAU, h * (0.66 + 0.22 * p.Depth * Math.cos(phase)), 2.8, PINK);
  }
}

export const modFxModules: Record<string, ModuleDefinition> = {
  flanger: makeStereoFx({
    name: "Flanger",
    color: "#8ce2ff",
    description: "Short modulated stereo comb filter with bipolar jet or hollow tubular feedback.",
    params: {
      Rate: [0.03, 8, 0.32, "Hz", 0, "log"],
      Depth: [0, 1, 0.65, "%"],
      Manual: [0, 1, 0.22, "%"],
      Feedback: [-0.94, 0.94, 0.58, "%"],
      Width: [0, 1, 0.5, "%"],
      Mix: [0, 1, 0.5, "%"],
    },
    tailGap: 0.04,
    render: flangerPlot,
    build: buildFlanger,
  }),
  tremolo: makeStereoFx({
    name: "Tremolo",
    color: "#a7f0be",
    description:
      "Classic amplitude tremolo, Fender-style harmonic crossover tremolo, and stereo auto-pan.",
    params: {
      Mode: [0, 2, 0, "tremMode", 1],
      Rate: [0.2, 24, 4.5, "Hz", 0, "log"],
      Depth: [0, 1, 0.68, "%"],
      Spread: [0, 1, 0.25, "%"],
      Shape: [0, 1, 0.25, "%"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: tremoloPlot,
    build: buildTremolo,
  }),
  rotary: makeStereoFx({
    name: "Rotary",
    color: "#d4b5ff",
    description:
      "True pitch vibrato and Leslie-style horn/drum rotary speaker with Doppler sweep and cabinet swirl.",
    params: {
      Mode: [0, 3, 2, "rotaryMode", 1],
      Speed: [0, 1, 0.5, "%"],
      Depth: [0, 1, 0.65, "%"],
      Drive: [0, 1, 0.22, "%"],
      Mix: [0, 1, 0.85, "%"],
    },
    tailGap: 0.03,
    render: rotaryPlot,
    build: buildRotary,
  }),
};
