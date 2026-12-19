import { emitBiquad } from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";
import {
  type FxPlotContext,
  TAU,
  makeStereoFx,
  traceBiquadBandpassCoeffs,
  traceBiquadHighpassCoeffs,
  traceBiquadLowpassCoeffs,
  traceBiquadPeakCoeffs,
  traceBiquadShelfCoeffs,
  traceTickBiquadCoeffs,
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

function traceDriveCurve(dsp: DspTemplateTag, x: Expr, type: Expr, gain: Expr, bias: Expr): Expr {
  const u = dsp`${x} * ${gain} + ${bias}`;
  const tube = dsp`(${u} >= 0 ? tanh(${u} * 1.15) : tanh(${u} * 0.85)) - tanh(${bias})`;
  const od = dsp`${2 / Math.PI} * (atan(${u} * 1.45) - atan(${bias} * 1.45))`;
  const clipped = dsp`clamp(${u}, -0.85, 0.85)`;
  const dist = dsp`${clipped} + 0.15 * tanh((${u} - ${clipped}) * 2.5)`;
  const fuzz = dsp`0.72 * tanh(${u} * 3.4) + 0.28 * tanh(abs(${u}) * 2.2 - 0.5)`;
  return dsp`${type} < 0.5 ? ${tube} : (${type} < 1.5 ? ${od} : (${type} < 2.5 ? ${dist} : ${fuzz}))`;
}

function traceDriveWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const prevLSt = ctx.state("drvPrL", 0, null);
  const prevRSt = ctx.state("drvPrR", 0, null);
  const dcLSt = ctx.state("drvDcL", 0, null);
  const dcRSt = ctx.state("drvDcR", 0, null);
  const dcAlpha = 1 - Math.exp((-TAU * 18) / sr);

  const toneCf = traceTickBiquadCoeffs(ctx, "drvTone", [p.Tone], () =>
    traceBiquadLowpassCoeffs(dsp, sr, dsp`900 * pow(17, ${p.Tone})`, 0.72)
  );
  const midCf = traceTickBiquadCoeffs(ctx, "drvMid", [p.Type], () => {
    const hump = dsp`${p.Type} > 0.5 ? (${p.Type} < 1.5 ? 4.5 : (${p.Type} > 2.5 ? -3.0 : 0)) : 0`;
    return traceBiquadPeakCoeffs(dsp, sr, 820, 1.0, hump);
  });

  const gain = dsp`1 + 24 * ${p.Drive} * ${p.Drive}`;
  const bias = dsp`${p.Bias} * 0.45`;
  const ml = emitBiquad(ctx, "drvMidL", inL, midCf);
  const mr = emitBiquad(ctx, "drvMidR", inR, midCf);
  const halfL = dsp`(${prevLSt.read()} + ${ml}) * 0.5`;
  const halfR = dsp`(${prevRSt.read()} + ${mr}) * 0.5`;
  prevLSt.write(ml);
  prevRSt.write(mr);

  const sL = dsp`(${traceDriveCurve(dsp, halfL, p.Type, gain, bias)} + ${traceDriveCurve(dsp, ml, p.Type, gain, bias)}) * 0.5`;
  const sR = dsp`(${traceDriveCurve(dsp, halfR, p.Type, gain, bias)} + ${traceDriveCurve(dsp, mr, p.Type, gain, bias)}) * 0.5`;
  const dcL = dsp`${dcLSt.read()} + ${dcAlpha} * (${sL} - ${dcLSt.read()})`;
  const dcR = dsp`${dcRSt.read()} + ${dcAlpha} * (${sR} - ${dcRSt.read()})`;
  dcLSt.write(dcL);
  dcRSt.write(dcR);

  const hpL = dsp`${sL} - ${dcL}`;
  const hpR = dsp`${sR} - ${dcR}`;
  const postToneL = emitBiquad(ctx, "drvToneL", hpL, toneCf);
  const postToneR = emitBiquad(ctx, "drvToneR", hpR, toneCf);
  return {
    l: dsp`${postToneL} * ${p.Level}`,
    r: dsp`${postToneR} * ${p.Level}`,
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

function selectCabField(dsp: DspTemplateTag, cab: Expr, field: keyof CabSpec): Expr {
  const [c0, c1, c2, c3, c4] = CAB_SPECS.map((s) => s[field]);
  return dsp`${cab} < 0.5 ? ${c0} : (${cab} < 1.5 ? ${c1} : (${cab} < 2.5 ? ${c2} : (${cab} < 3.5 ? ${c3} : ${c4})))`;
}

function traceAmpWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, sr } = ctx;
  const bassCf = traceTickBiquadCoeffs(ctx, "ampBass", [p.Bass], () =>
    traceBiquadShelfCoeffs(dsp, sr, 140, dsp`(${p.Bass} - 0.5) * 18`, false)
  );
  const midCf = traceTickBiquadCoeffs(ctx, "ampMid", [p.Mid], () =>
    traceBiquadPeakCoeffs(dsp, sr, 720, 0.9, dsp`(${p.Mid} - 0.5) * 16`)
  );
  const trebCf = traceTickBiquadCoeffs(ctx, "ampTreb", [p.Treble], () =>
    traceBiquadShelfCoeffs(dsp, sr, 2600, dsp`(${p.Treble} - 0.5) * 18`, true)
  );
  const hpfCf = traceTickBiquadCoeffs(ctx, "ampHpf", [p.Cab], () =>
    traceBiquadHighpassCoeffs(dsp, sr, selectCabField(dsp, p.Cab, "hpf"), 0.72)
  );
  const resCf = traceTickBiquadCoeffs(ctx, "ampRes", [p.Cab], () =>
    traceBiquadPeakCoeffs(
      dsp,
      sr,
      selectCabField(dsp, p.Cab, "resHz"),
      2.2,
      selectCabField(dsp, p.Cab, "resDb")
    )
  );
  const scoopCf = traceTickBiquadCoeffs(ctx, "ampScoop", [p.Cab], () =>
    traceBiquadPeakCoeffs(
      dsp,
      sr,
      selectCabField(dsp, p.Cab, "scoopHz"),
      1.3,
      selectCabField(dsp, p.Cab, "scoopDb")
    )
  );
  const lpfCf = traceTickBiquadCoeffs(ctx, "ampLpf", [p.Cab], () =>
    traceBiquadLowpassCoeffs(dsp, sr, selectCabField(dsp, p.Cab, "lpf"), 0.85)
  );

  const drive = dsp`1 + 18 * ${p.Gain} * ${p.Gain}`;
  const asymOff = dsp`tanh(0.08 * ${p.Gain})`;
  const postDrive = dsp`1 + 1.4 * ${p.Gain}`;

  const runSide = (side: "L" | "R", x: Expr): Expr => {
    const envSt = ctx.state(`ampEnv${side}`, 0, null);
    const pre = dsp`tanh(${x} * ${drive} + 0.08 * ${p.Gain}) - ${asymOff}`;
    const env = dsp`${envSt.read()} + 0.002 * (abs(${pre}) - ${envSt.read()})`;
    envSt.write(env);
    let y: Expr = dsp`${pre} / (1 + 0.45 * ${p.Gain} * ${env})`;
    y = emitBiquad(ctx, `ampBass${side}`, y, bassCf);
    y = emitBiquad(ctx, `ampMid${side}`, y, midCf);
    y = emitBiquad(ctx, `ampTreb${side}`, y, trebCf);
    y = dsp`tanh(${y} * ${postDrive})`;
    y = emitBiquad(ctx, `ampHpf${side}`, y, hpfCf);
    y = emitBiquad(ctx, `ampRes${side}`, y, resCf);
    y = emitBiquad(ctx, `ampScoop${side}`, y, scoopCf);
    const postLpf = emitBiquad(ctx, `ampLpf${side}`, y, lpfCf);
    return dsp`${postLpf} * ${p.Level}`;
  };
  return { l: runSide("L", inL), r: runSide("R", inR) };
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

function traceWahWet(ctx: ModuleTraceContext, inL: Expr, inR: Expr): { l: Expr; r: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const atk = 1 - Math.exp(-1 / (sr * 0.008));
  const rel = 1 - Math.exp(-1 / (sr * 0.14));
  const envSt = ctx.state("wahEnv", 0, null);
  const hzSt = ctx.state("wahHz", 800);

  const level = dsp`max(abs(${inL}), abs(${inR}))`;
  const prevEnv = envSt.read();
  const env = dsp`${prevEnv} + (${level} - ${prevEnv}) * (${level} > ${prevEnv} ? ${atk} : ${rel})`;
  envSt.write(env);

  const cvOffset = connected.CV ? dsp`${portScalar(r.CV)} * 0.5` : ctx.builder.constExpr(0);
  const envDrive = dsp`clamp(${env} * 4.5 * ${p.Sens}, 0, 1)`;
  const dir = dsp`${p.Mode} < 0.5 ? ${envDrive} : (${p.Mode} < 1.5 ? -${envDrive} : 0)`;
  const targetHz = dsp`260 * pow(11.5, clamp(${p.Pedal} + ${cvOffset} + ${dir}, 0, 1))`;
  const smoothHz = dsp`${hzSt.read()} + 0.015 * (${targetHz} - ${hzSt.read()})`;
  hzSt.write(smoothHz);

  const coeffs = traceBiquadBandpassCoeffs(dsp, sr, smoothHz, dsp`1.4 + 7.5 * ${p.Q}`);
  const boost = dsp`1.6 + 1.4 * ${p.Q}`;
  return {
    l: dsp`tanh(${emitBiquad(ctx, "wahBpL", inL, coeffs)} * ${boost})`,
    r: dsp`tanh(${emitBiquad(ctx, "wahBpR", inR, coeffs)} * ${boost})`,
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
    traceWet: traceDriveWet,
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
    traceWet: traceAmpWet,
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
    traceWet: traceWahWet,
  }),
};
