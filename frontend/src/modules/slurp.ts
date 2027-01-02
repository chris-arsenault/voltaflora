import { allocDelayRing, emitBiquad, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";
import {
  type FxPlotContext,
  TAU,
  traceBiquadBandpassCoeffs,
  traceTickBiquadCoeffs,
} from "./fxShared";
import { traceSeededRng } from "./seededRng";

const BUBBLE_VOICES = 4;
const TRACT_SECTIONS = 6;

function traceBubbleVoice(
  ctx: ModuleTraceContext,
  idx: number,
  spawnFire: Expr,
  uFreq: Expr,
  uAmp: Expr,
  viscosity: Expr,
  bubbleSize: Expr,
  aeration: Expr
): Expr {
  const { dsp, sr } = ctx;
  const ageSt = ctx.state(`flBAge${idx}`, 1, null);
  const durSt = ctx.state(`flBDur${idx}`, 1, null);
  const f0St = ctx.state(`flBF0${idx}`, 400, null);
  const phSt = ctx.state(`flBPh${idx}`, 0, null);
  const ampSt = ctx.state(`flBAmp${idx}`, 0, null);

  const prevAge = ageSt.read();
  const prevDur = durSt.read();
  const idle = dsp`${prevAge} >= ${prevDur} ? 1 : 0`;
  const launch = dsp`${spawnFire} > 0.5 ? ${idle} : 0`;

  const baseHz = dsp`(150 + 1850 * (1 - ${bubbleSize})) * exp2((${uFreq} - 0.5) * 2.1)`;
  const f0 = dsp`${launch} > 0.5 ? clamp(${baseHz}, 75, 4200) : ${f0St.read()}`;
  const newDur = dsp`clamp(round(${sr} * (0.008 + 0.052 * (0.25 + ${viscosity}) * (0.35 + ${bubbleSize}))), 96, ${Math.round(sr * 0.14)})`;
  const dur = dsp`${launch} > 0.5 ? ${newDur} : ${prevDur}`;
  const age = dsp`${launch} > 0.5 ? 0 : min(${dur}, ${prevAge} + 1)`;
  const amp = dsp`${launch} > 0.5 ? (0.35 + 0.65 * ${uAmp}) * (0.22 + 0.78 * ${aeration}) : ${ampSt.read()}`;

  f0St.write(f0);
  durSt.write(dur);
  ageSt.write(age);
  ampSt.write(amp);

  const t = dsp`clamp(${age} / max(1, ${dur}), 0, 1)`;
  // Minnaert bubble rising-chirp acoustic signature
  const chirp = dsp`1 + (0.48 + 0.92 * (1 - ${viscosity})) * ${t}`;
  const nextPh = dsp`${launch} > 0.5 ? 0 : (${phSt.read()} + (${f0} * ${chirp}) / ${sr}) % 1`;
  phSt.write(nextPh);

  const env = dsp`${age} < ${dur} ? sin(min(${Math.PI * 0.5}, ${t} * 14)) * exp(-${t} * (3.2 + 3.2 * ${viscosity})) : 0`;
  return dsp`sinTurns(${nextPh}) * ${env} * ${amp}`;
}

function traceFluid(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, connected } = ctx;
  const gateEnvSt = ctx.state("flGEnv", 0, null);
  const trigZSt = ctx.state("flTrZ", 0, null);
  const clkSt = ctx.state("flClk", 0, null);
  const valveSt = ctx.state("flVlv", 0.5, null);
  const rngNoise = ctx.state("flNs", 0, null);

  const pressCv = connected.Pressure ? portScalar(r.Pressure) : ctx.builder.constExpr(0);
  const flowCv = connected.Flow ? portScalar(r.Flow) : ctx.builder.constExpr(0);
  const press = dsp`clamp(${p.Pressure} + ${pressCv} * 0.6, 0, 1)`;
  const flow = dsp`clamp(${p.Flow} + ${flowCv} * 0.6, 0, 1)`;

  const gTarget = connected.Gate
    ? dsp`${portScalar(r.Gate)} > 0 ? 1 : 0`
    : ctx.builder.constExpr(1);
  const gAlpha = 1 - Math.exp(-1 / (sr * 0.015));
  const gateEnv = dsp`${gateEnvSt.read()} + (${gTarget} - ${gateEnvSt.read()}) * ${gAlpha}`;
  gateEnvSt.write(gateEnv);

  const trigHigh = dsp`${portScalar(r.Trigger)} > 0 ? 1 : 0`;
  const trigEdge = dsp`${trigHigh} > 0.5 ? (${trigZSt.read()} < 0.5 ? 1 : 0) : 0`;
  trigZSt.write(trigHigh);

  const rateHz = dsp`4 + 72 * ${flow} * (0.25 + 0.75 * ${press}) * (1 - 0.55 * ${p.Viscosity})`;
  const clkNext = dsp`${clkSt.read()} + ${rateHz} / ${sr}`;
  const clkTick = dsp`${clkNext} >= 1 ? 1 : 0`;
  clkSt.write(dsp`${clkTick} > 0.5 ? ${clkNext} - floor(${clkNext}) : ${clkNext}`);

  const advance = dsp`(${clkTick} + ${trigEdge}) > 0.5 ? 1 : 0`;
  const rng = traceSeededRng(ctx, "flRng", p.Seed, advance);

  // Intermittent sputtering valve driven by Obstruction & Viscosity
  const sputterTarget = dsp`${rng.u4} > ${p.Obstruct} * 0.82 ? 1 : 0.08`;
  const valveRate = dsp`1 - exp(-1 / max(1, ${sr} * (0.004 + 0.032 * ${p.Viscosity})))`;
  const valve = dsp`${valveSt.read()} + (${sputterTarget} - ${valveSt.read()}) * ${valveRate}`;
  valveSt.write(valve);

  const spawnProb = dsp`${p.Aeration} * ${flow} * (0.35 + 0.65 * ${press}) * ${valve}`;
  const wantSpawn = dsp`${trigEdge} > 0.5 ? 1 : (${clkTick} > 0.5 ? (${rng.u1} < ${spawnProb} ? 1 : 0) : 0)`;
  const pickVoice = dsp`min(${BUBBLE_VOICES - 1}, floor(${rng.u2} * ${BUBBLE_VOICES}))`;

  let bubbles: Expr = ctx.builder.constExpr(0);
  for (let i = 0; i < BUBBLE_VOICES; i++) {
    const fireI = dsp`${wantSpawn} > 0.5 ? (abs(${pickVoice} - ${i}) < 0.5 ? 1 : 0) : 0`;
    const bSig = traceBubbleVoice(ctx, i, fireI, rng.u3, rng.u4, p.Viscosity, p.Bubble, p.Aeration);
    bubbles = i === 0 ? bSig : dsp`${bubbles} + ${bSig}`;
  }

  const rawNoise = rngNoise.noise();
  const hissHz = dsp`clamp(550 + 3600 * ${press} * (0.35 + 0.65 * ${p.Obstruct}), 220, ${sr * 0.4})`;
  const hissCf = traceTickBiquadCoeffs(ctx, "flHiss", [hissHz, p.Obstruct], () =>
    traceBiquadBandpassCoeffs(dsp, sr, hissHz, dsp`1.2 + 4.5 * ${p.Obstruct}`)
  );
  const gurgleHz = dsp`clamp(140 + 480 * (1 - ${p.Bubble}), 90, 1200)`;
  const gurgleCf = traceTickBiquadCoeffs(ctx, "flGurg", [gurgleHz], () =>
    traceBiquadBandpassCoeffs(dsp, sr, gurgleHz, 2.4)
  );

  const turb = emitBiquad(ctx, "flBpH", rawNoise, hissCf);
  const gurgle = emitBiquad(ctx, "flBpG", rawNoise, gurgleCf);
  const airLevel = dsp`${press} * (0.35 + 0.72 * ${p.Obstruct}) * ${valve}`;
  const mix = dsp`(${bubbles} * 0.78 + ${turb} * ${airLevel} * 0.85 + ${gurgle} * ${flow} * ${valve} * 0.72) * ${gateEnv}`;
  ctx.setOutput("Out", dsp`tanh(${mix} * 1.45)`);
}

function fluidPlot({ p, c, w, h }: FxPlotContext): void {
  const count = Math.max(3, Math.round(4 + p.Aeration * 14));
  for (let i = 0; i < count; i++) {
    const u = (((i * 0.37 + p.Seed * 0.013) % 1) + 1) % 1;
    const v = (((i * 0.61 + p.Seed * 0.029) % 1) + 1) % 1;
    const r = 2 + (1.5 + 5.5 * p.Bubble) * (0.4 + 0.6 * v);
    c.strokeStyle = "#76e4ff";
    c.lineWidth = 1.3;
    c.beginPath();
    c.arc(12 + u * (w - 24), 10 + v * (h - 28), r, 0, TAU);
    c.stroke();
  }
  c.font = "11px monospace";
  c.fillStyle = "#c9f4ff";
  c.fillText(`Flow ${Math.round(p.Flow * 100)}%  Aer ${Math.round(p.Aeration * 100)}%`, 9, h - 7);
}

function tractBaseArea(dsp: ModuleTraceContext["dsp"], i: number, throat: Expr, mouth: Expr): Expr {
  if (i === 0) return dsp`0.08 + 0.92 * ${throat}`;
  if (i === TRACT_SECTIONS - 1) return dsp`0.05 + 0.95 * ${mouth}`;
  const frac = i / (TRACT_SECTIONS - 1);
  return dsp`lerp(0.18 + 0.72 * ${throat}, 0.2 + 0.75 * ${mouth}, ${frac})`;
}

function traceTractReflections(
  ctx: ModuleTraceContext,
  throat: Expr,
  tongue: Expr,
  constrict: Expr,
  mouth: Expr
): { rBuf: ReturnType<ModuleTraceContext["stateBuffer"]>; rLip: Expr } {
  const { dsp } = ctx;
  const rBuf = ctx.stateBuffer("trRefl", TRACT_SECTIONS - 1);
  ctx.tick16([throat, tongue, constrict, mouth], () => {
    const areas: Expr[] = [];
    const tongueCenter = dsp`0.65 + 3.7 * ${tongue}`;
    for (let i = 0; i < TRACT_SECTIONS; i++) {
      const base = tractBaseArea(dsp, i, throat, mouth);
      const d = dsp`(${i} - ${tongueCenter}) / 1.15`;
      const notch = dsp`exp(-${d} * ${d})`;
      areas.push(dsp`max(0.018, ${base} * (1 - ${constrict} * 0.92 * ${notch}))`);
    }
    for (let j = 0; j < TRACT_SECTIONS - 1; j++) {
      const refl = dsp`clamp((${areas[j]} - ${areas[j + 1]}) / max(0.02, ${areas[j]} + ${areas[j + 1]}), -0.92, 0.92)`;
      rBuf.writeScalar(j, refl);
    }
  });
  const rLip = dsp`-(0.52 + 0.38 * (1 - ${mouth}))`;
  return { rBuf, rLip };
}

function traceTract(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, connected } = ctx;
  const fRings = Array.from({ length: TRACT_SECTIONS }, (_, i) =>
    allocDelayRing(ctx, `trF${i}`, 0.0005)
  );
  const bRings = Array.from({ length: TRACT_SECTIONS }, (_, i) =>
    allocDelayRing(ctx, `trB${i}`, 0.0005)
  );
  const lipPrevSt = ctx.state("trLipZ", 0, null);
  const dcSt = ctx.state("trDc", 0, null);
  const rngSt = ctx.state("trRng", 0, null);

  const throat = connected.Throat
    ? dsp`clamp(${p.Throat} + ${portScalar(r.Throat)} * 0.5, 0, 1)`
    : p.Throat;
  const tongue = connected.Tongue
    ? dsp`clamp(${p.Tongue} + ${portScalar(r.Tongue)} * 0.5, 0, 1)`
    : p.Tongue;
  const mouth = connected.Mouth
    ? dsp`clamp(${p.Mouth} + ${portScalar(r.Mouth)} * 0.5, 0, 1)`
    : p.Mouth;

  const { rBuf, rLip } = traceTractReflections(ctx, throat, tongue, p.Constrict, mouth);
  const segLag = dsp`clamp((1.4 + 6.2 * ${p.Length}) * (${sr} / 48000), 1.1, ${fRings[0].cap - 3})`;

  const fOut: Expr[] = [];
  const bOut: Expr[] = [];
  for (let i = 0; i < TRACT_SECTIONS; i++) {
    fOut.push(emitDelayRead(ctx, fRings[i], segLag, 0));
    bOut.push(emitDelayRead(ctx, bRings[i], segLag, 0));
  }

  const fricHz = dsp`clamp(1400 + 3400 * ${tongue}, 800, ${sr * 0.4})`;
  const fricCf = traceTickBiquadCoeffs(ctx, "trFric", [fricHz], () =>
    traceBiquadBandpassCoeffs(dsp, sr, fricHz, 2.2)
  );
  const fricAmp = dsp`(${p.Breath} * 0.22 + ${p.Constrict} * ${p.Constrict} * (0.1 + 0.25 * ${p.Breath}))`;
  const fric = dsp`${emitBiquad(ctx, "trBp", rngSt.noise(), fricCf)} * ${fricAmp}`;

  const dry = portScalar(r.In);
  const glotIn = dsp`tanh(${dry} * (0.45 + 0.75 * ${throat}) + ${bOut[0]} * 0.68)`;
  emitDelayWrite(ctx, fRings[0], glotIn);

  for (let j = 0; j < TRACT_SECTIONS - 1; j++) {
    const k = rBuf.readScalar(j);
    const w = dsp`${k} * (${fOut[j]} - ${bOut[j + 1]})`;
    const inject = j === 2 ? fric : ctx.builder.constExpr(0);
    emitDelayWrite(
      ctx,
      fRings[j + 1],
      dsp`clamp(0.986 * (${fOut[j]} + ${w}) + ${inject}, -2.4, 2.4)`
    );
    emitDelayWrite(
      ctx,
      bRings[j],
      dsp`clamp(0.986 * (${bOut[j + 1]} + ${w}) + ${inject}, -2.4, 2.4)`
    );
  }
  emitDelayWrite(
    ctx,
    bRings[TRACT_SECTIONS - 1],
    dsp`clamp(${fOut[TRACT_SECTIONS - 1]} * ${rLip}, -2.4, 2.4)`
  );

  const lipRaw = dsp`${fOut[TRACT_SECTIONS - 1]} * (1 + ${rLip}) * (0.55 + 0.9 * ${mouth})`;
  const radiated = dsp`${lipRaw} - 0.78 * ${lipPrevSt.read()}`;
  lipPrevSt.write(lipRaw);

  const dcAlpha = 1 - Math.exp((-TAU * 22) / sr);
  const dc = dsp`${dcSt.read()} + ${dcAlpha} * (${radiated} - ${dcSt.read()})`;
  dcSt.write(dc);
  const wet = dsp`tanh((${radiated} - ${dc}) * 2.4)`;

  ctx.setOutput("Out", dsp`lerp(${dry}, ${wet}, ${p.Mix})`);
}

function tractPlot({ p, c, w, h }: FxPlotContext): void {
  const mid = h * 0.44;
  const maxHalf = h * 0.3;
  const tonguePos = 0.15 + 0.7 * p.Tongue;
  const radius = (x: number) => {
    const base = p.Throat * (1 - x) + p.Mouth * x;
    const d = (x - tonguePos) / 0.22;
    const notch = Math.exp(-d * d);
    return clamp((0.12 + 0.88 * base) * (1 - p.Constrict * 0.88 * notch), 0.04, 1);
  };
  c.strokeStyle = "#f2b880";
  c.lineWidth = 1.7;
  for (const sign of [-1, 1]) {
    c.beginPath();
    for (let i = 0; i <= 40; i++) {
      const x = i / 40;
      const px = 8 + x * (w - 16);
      const py = mid + sign * maxHalf * radius(x);
      if (i === 0) c.moveTo(px, py);
      else c.lineTo(px, py);
    }
    c.stroke();
  }
  c.font = "11px monospace";
  c.fillStyle = "#ffe0c2";
  c.fillText(`Len ${Math.round(p.Length * 100)}%  Con ${Math.round(p.Constrict * 100)}%`, 9, h - 7);
}

export const slurpModules: Record<string, ModuleDefinition> = {
  fluid: {
    name: "Fluid Exciter",
    color: "#76e4ff",
    description:
      "Procedural liquid, bubble and turbulent airflow exciter. Models Minnaert rising-chirp bubbles, viscous flow and obstructed suction sputtering.",
    inputs: {
      Gate: ["gate", "trigger"],
      Trigger: ["trigger", "gate"],
      Pressure: ["cv", "velocity"],
      Flow: ["cv"],
    },
    outputs: { Out: "audio" },
    params: {
      Pressure: [0, 1, 0.55, "%"],
      Flow: [0, 1, 0.5, "%"],
      Viscosity: [0, 1, 0.4, "%"],
      Aeration: [0, 1, 0.52, "%"],
      Bubble: [0, 1, 0.48, "%"],
      Obstruct: [0, 1, 0.32, "%"],
      Seed: [1, 65535, 137, "", 1],
    },
    render: fluidPlot,
    trace: traceFluid,
  },
  tract: {
    name: "Vocal Tract",
    color: "#f2b880",
    description:
      "Six-section Kelly-Lochbaum acoustic waveguide vocal tract. Processes arbitrary audio for gulping, sucking, chewing, whispering and talking brass articulation.",
    inputs: { In: ["audio"], Throat: ["cv"], Tongue: ["cv"], Mouth: ["cv"] },
    outputs: { Out: "audio" },
    params: {
      Throat: [0, 1, 0.55, "%"],
      Tongue: [0, 1, 0.45, "%"],
      Constrict: [0, 1, 0.25, "%"],
      Mouth: [0, 1, 0.58, "%"],
      Length: [0, 1, 0.45, "%"],
      Breath: [0, 1, 0.18, "%"],
      Mix: [0, 1, 1, "%"],
    },
    tailGap: 0.04,
    render: tractPlot,
    trace: traceTract,
  },
};
