import type { KernelContext, ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import {
  type FxPlotContext,
  TAU,
  createBiquad,
  makeStereoFx,
  runBiquad,
  setBiquadBandpass,
  setBiquadHighpass,
  setBiquadLowpass,
  setBiquadPeak,
  setBiquadShelf,
} from "./fxShared";

function driveCurve(x: number, type: number, gain: number, bias: number): number {
  const u = x * gain + bias;
  if (type === 0) {
    const shaped = u >= 0 ? Math.tanh(u * 1.15) : Math.tanh(u * 0.85);
    return shaped - Math.tanh(bias);
  }
  if (type === 1) {
    return (2 / Math.PI) * Math.atan(u * 1.45) - (2 / Math.PI) * Math.atan(bias * 1.45);
  }
  if (type === 2) {
    const clipped = clamp(u, -0.85, 0.85);
    return clipped + 0.15 * Math.tanh((u - clipped) * 2.5);
  }
  const sq = Math.tanh(u * 3.4);
  return 0.72 * sq + 0.28 * Math.tanh(Math.abs(u) * 2.2 - 0.5);
}

const DRIVE_MID_HUMP = [0, 4.5, 0, -3.0];

function buildDrive(ctx: KernelContext, wet: { l: number; r: number }) {
  const { p, sr } = ctx;
  const toneL = createBiquad();
  const toneR = createBiquad();
  const midL = createBiquad();
  const midR = createBiquad();
  let lastTone = -1;
  let lastType = -1;
  let prevL = 0;
  let prevR = 0;
  let dcL = 0;
  let dcR = 0;
  const dcAlpha = 1 - Math.exp((-TAU * 18) / sr);

  return (l: number, r: number) => {
    if (p.Tone !== lastTone || p.Type !== lastType) {
      lastTone = p.Tone;
      lastType = p.Type;
      setBiquadLowpass(toneL, 900 * 17 ** p.Tone, 0.72, sr);
      setBiquadLowpass(toneR, 900 * 17 ** p.Tone, 0.72, sr);
      const hump = DRIVE_MID_HUMP[p.Type] ?? 0;
      setBiquadPeak(midL, 820, 1.0, hump, sr);
      setBiquadPeak(midR, 820, 1.0, hump, sr);
    }
    const gain = 1 + 24 * p.Drive * p.Drive;
    const bias = p.Bias * 0.45;
    const ml = runBiquad(midL, l);
    const mr = runBiquad(midR, r);
    const halfL = (prevL + ml) * 0.5;
    const halfR = (prevR + mr) * 0.5;
    prevL = ml;
    prevR = mr;
    const sL = (driveCurve(halfL, p.Type, gain, bias) + driveCurve(ml, p.Type, gain, bias)) * 0.5;
    const sR = (driveCurve(halfR, p.Type, gain, bias) + driveCurve(mr, p.Type, gain, bias)) * 0.5;
    dcL += dcAlpha * (sL - dcL);
    dcR += dcAlpha * (sR - dcR);
    wet.l = runBiquad(toneL, sL - dcL) * p.Level;
    wet.r = runBiquad(toneR, sR - dcR) * p.Level;
  };
}

function drivePlot({ p, c, h, line }: FxPlotContext): void {
  const gain = 1 + 24 * p.Drive * p.Drive;
  const bias = p.Bias * 0.45;
  line(
    (x: number) => 0.5 - 0.37 * clamp(driveCurve(x * 2 - 1, p.Type, gain, bias), -1, 1),
    "#ff9e78",
    1.8
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffd6c2";
  const label = ["Tube", "Overdrive", "Distortion", "Fuzz"][p.Type] ?? "Tube";
  c.fillText(`${label}  ${Math.round(p.Drive * 100)}%`, 9, h - 7);
}

interface CabSpec {
  hpf: number;
  lpf: number;
  resHz: number;
  resDb: number;
  scoopHz: number;
  scoopDb: number;
}

const CAB_SPECS: readonly CabSpec[] = [
  { hpf: 85, lpf: 4800, resHz: 115, resDb: 4.0, scoopHz: 920, scoopDb: -2.2 },
  { hpf: 75, lpf: 5400, resHz: 105, resDb: 3.5, scoopHz: 1100, scoopDb: -1.8 },
  { hpf: 68, lpf: 4300, resHz: 95, resDb: 5.0, scoopHz: 780, scoopDb: -3.2 },
  { hpf: 38, lpf: 3100, resHz: 62, resDb: 4.5, scoopHz: 480, scoopDb: -2.0 },
  { hpf: 25, lpf: 17500, resHz: 100, resDb: 0, scoopHz: 1000, scoopDb: 0 },
];

function buildAmp(ctx: KernelContext, wet: { l: number; r: number }) {
  const { p, sr } = ctx;
  const stages = Array.from({ length: 2 }, () => ({
    hpf: createBiquad(),
    bass: createBiquad(),
    mid: createBiquad(),
    treble: createBiquad(),
    res: createBiquad(),
    scoop: createBiquad(),
    lpf: createBiquad(),
    env: 0,
  }));
  let key = "";

  return (l: number, r: number) => {
    const nextKey = `${p.Cab}|${p.Bass.toFixed(3)}|${p.Mid.toFixed(3)}|${p.Treble.toFixed(3)}`;
    if (nextKey !== key) {
      key = nextKey;
      const cab = CAB_SPECS[p.Cab] ?? CAB_SPECS[2];
      for (const st of stages) {
        setBiquadHighpass(st.hpf, cab.hpf, 0.72, sr);
        setBiquadShelf(st.bass, 140, (p.Bass - 0.5) * 18, false, sr);
        setBiquadPeak(st.mid, 720, 0.9, (p.Mid - 0.5) * 16, sr);
        setBiquadShelf(st.treble, 2600, (p.Treble - 0.5) * 18, true, sr);
        setBiquadPeak(st.res, cab.resHz, 2.2, cab.resDb, sr);
        setBiquadPeak(st.scoop, cab.scoopHz, 1.3, cab.scoopDb, sr);
        setBiquadLowpass(st.lpf, cab.lpf, 0.85, sr);
      }
    }
    const drive = 1 + 18 * p.Gain * p.Gain;
    const inputs = [l, r];
    const outs = [0, 0];
    for (let ch = 0; ch < 2; ch++) {
      const st = stages[ch];
      const pre = Math.tanh(inputs[ch] * drive + 0.08 * p.Gain) - Math.tanh(0.08 * p.Gain);
      st.env += 0.002 * (Math.abs(pre) - st.env);
      const sag = 1 / (1 + 0.45 * p.Gain * st.env);
      let y = pre * sag;
      y = runBiquad(st.bass, y);
      y = runBiquad(st.mid, y);
      y = runBiquad(st.treble, y);
      y = Math.tanh(y * (1 + 1.4 * p.Gain));
      y = runBiquad(st.hpf, y);
      y = runBiquad(st.res, y);
      y = runBiquad(st.scoop, y);
      outs[ch] = runBiquad(st.lpf, y) * p.Level;
    }
    wet.l = outs[0];
    wet.r = outs[1];
  };
}

function ampPlot({ p, c, h, line }: FxPlotContext): void {
  const cab = CAB_SPECS[p.Cab] ?? CAB_SPECS[2];
  line(
    (x: number) => {
      const hz = 30 * 600 ** x;
      const hiRoll = 1 / (1 + (hz / cab.lpf) ** 3);
      const loRoll = 1 / (1 + (cab.hpf / hz) ** 2);
      const tone =
        (p.Bass - 0.5) * (1 - x) * 0.25 +
        (p.Treble - 0.5) * x * 0.25 +
        (p.Mid - 0.5) * Math.sin(Math.PI * x) * 0.2;
      return clamp(0.68 - 0.45 * hiRoll * loRoll - tone, 0.12, 0.92);
    },
    "#f6b272",
    1.8,
    true
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffe2c0";
  const label = ["1x12", "2x12", "4x12", "Bass", "DI"][p.Cab] ?? "4x12";
  c.fillText(`${label}  Gain ${Math.round(p.Gain * 100)}%`, 9, h - 7);
}

function buildWah(ctx: KernelContext, wet: { l: number; r: number }) {
  const { r: inputs, p, s, sr } = ctx;
  const bpL = createBiquad();
  const bpR = createBiquad();
  const atk = 1 - Math.exp(-1 / (sr * 0.008));
  const rel = 1 - Math.exp(-1 / (sr * 0.14));
  let env = 0;
  let smoothHz = 800;

  return (l: number, r: number) => {
    const level = Math.max(Math.abs(l), Math.abs(r));
    env += (level - env) * (level > env ? atk : rel);
    const cvOffset = inputs.CV ? inputs.CV.v * 0.5 : 0;
    const envDrive = clamp(env * 4.5 * p.Sens, 0, 1);
    let pos = p.Pedal + cvOffset;
    if (p.Mode === 0) pos += envDrive;
    else if (p.Mode === 1) pos -= envDrive;
    const targetHz = 260 * 11.5 ** clamp(pos, 0, 1);
    smoothHz += 0.015 * (targetHz - smoothHz);
    s.wahHz = smoothHz;
    const q = 1.4 + 7.5 * p.Q;
    setBiquadBandpass(bpL, smoothHz, q, sr);
    setBiquadBandpass(bpR, smoothHz, q, sr);
    const boost = 1.6 + 1.4 * p.Q;
    wet.l = Math.tanh(runBiquad(bpL, l) * boost);
    wet.r = Math.tanh(runBiquad(bpR, r) * boost);
  };
}

function wahPlot({ p, c, h, line, live }: FxPlotContext): void {
  const hz = typeof live?.wahHz === "number" ? live.wahHz : 260 * 11.5 ** p.Pedal;
  const center = Math.log(hz / 80) / Math.log(12000 / 80);
  const spread = 0.05 + (1 - p.Q) * 0.16;
  line(
    (x: number) => 0.82 - 0.66 * Math.exp(-(((x - center) / spread) ** 2)),
    "#ffd578",
    1.8,
    true
  );
  c.font = "11px monospace";
  c.fillStyle = "#fff0bf";
  c.fillText(`${Math.round(hz)} Hz  Q ${Math.round(p.Q * 100)}%`, 9, h - 7);
}

export const guitarFxModules: Record<string, ModuleDefinition> = {
  drive: makeStereoFx({
    name: "Drive",
    color: "#ff9e78",
    description:
      "2x-oversampled analog saturation and distortion: Tube triode, Overdrive mid-hump, Hard Distortion, and Octave Fuzz.",
    params: {
      Type: [0, 3, 0, "driveType", 1],
      Drive: [0, 1, 0.42, "%"],
      Tone: [0, 1, 0.65, "%"],
      Bias: [-1, 1, 0, ""],
      Level: [0, 1.5, 0.85, "×"],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: drivePlot,
    build: buildDrive,
  }),
  amp: makeStereoFx({
    name: "Amp & Cab",
    color: "#f6b272",
    description:
      "Guitar preamp sag, 3-band tone stack, and resonant speaker cabinet voicing (1x12, 2x12, 4x12, Bass, DI).",
    params: {
      Cab: [0, 4, 2, "ampCab", 1],
      Gain: [0, 1, 0.4, "%"],
      Bass: [0, 1, 0.55, "%"],
      Mid: [0, 1, 0.5, "%"],
      Treble: [0, 1, 0.58, "%"],
      Level: [0, 1.5, 0.85, "×"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: ampPlot,
    build: buildAmp,
  }),
  wah: makeStereoFx({
    name: "Auto-Wah",
    color: "#ffd578",
    description:
      "Envelope-following and pedal-swept resonant wah filter. Patch CV to sweep manually or raise Sens for dynamic funk quack.",
    extraInputs: { CV: ["cv", "audio", "velocity"] },
    params: {
      Mode: [0, 2, 0, "wahDir", 1],
      Pedal: [0, 1, 0.35, "%"],
      Sens: [0, 1, 0.62, "%"],
      Q: [0, 1, 0.58, "%"],
      Mix: [0, 1, 0.85, "%"],
    },
    withMonoOut: true,
    tailGap: 0.02,
    render: wahPlot,
    build: buildWah,
  }),
};
