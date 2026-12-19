import { emitDelayRead, emitDelayWrite, emitModalBank } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";

const tau = 2 * Math.PI;
const u = (x = 0.5) => [0, 1, x, "%"];
const edge = ["gate", "trigger"];
const cv = ["cv"];
const hit = { Strike: edge, Gate: ["gate"], Velocity: ["velocity", "cv"] };
const control = { Hardness: u(0.6), Pressure: u(0.55) };
const play = {
  Tune: [-24, 24, 0, "st"],
  Tuning: [0, 1, 0, "tuning", 1],
  Drive: [0, 6, 1, "×"],
  Decay: [0.04, 16, 2.8, "s", 0, true],
  Damping: u(0.35),
};
const defs = { Pitch: 48, Velocity: 1 };

export const labels = {
  tuning: ["Musical", "Physical"],
  geometry: ["Closed", "Open", "Bottle", "Box"],
  shape2: ["Round", "Rectangle"],
  excitation: ["Impulse", "Pick", "Hammer", "Noise", "Friction", "Breath", "Bow"],
};

const CIRCLE_RATIOS = [1, 1.593, 2.136, 2.296, 2.653, 2.918, 3.156, 3.5, 3.599, 3.652, 4.06, 4.23];

function readCvParam(ctx: ModuleTraceContext, key: string): Expr {
  const { dsp, p, r } = ctx;
  return r[key] ? dsp`clamp(${p[key]} + ${portScalar(r[key])}, 0, 1)` : p[key];
}

function readPitchHz(ctx: ModuleTraceContext): Expr {
  const { dsp, p, r } = ctx;
  return dsp`440 * exp2((clamp(${portScalar(r.Pitch)} + ${p.Tune}, 0, 127) - 69) / 12)`;
}

function readDecaySec(ctx: ModuleTraceContext): Expr {
  const { dsp, p, r } = ctx;
  return dsp`clamp(${p.Decay} * exp2(3 * ${portScalar(r.Decay)}), 0.025, 20)`;
}

function traceBodyExcite(
  ctx: ModuleTraceContext,
  feedback: Expr
): { signal: Expr; noiseSample: Expr } {
  const { dsp, p, r, sr, connected } = ctx;
  const highSt = ctx.state("exHigh", 0, null);
  const ageSt = ctx.state("exAge", 0, null);
  const velSt = ctx.state("exVel", 1, null);
  const impSt = ctx.state("exImp", 0, null);
  const lpSt = ctx.state("exLp", 0, null);
  const rngSt = ctx.state("exRng", 0, null);

  const strikeIn = portScalar(r.Strike);
  const gateIn = portScalar(r.Gate);
  const high = connected.Strike
    ? dsp`${strikeIn} > 0 ? 1 : 0`
    : dsp`(${strikeIn} > 0 ? 1 : 0) + (${gateIn} > 0 ? 1 : 0) > 0.5 ? 1 : 0`;
  const atk = dsp`${ctx.inputAttack("Strike")} + ${ctx.inputAttack("Gate")}`;
  const fresh = dsp`${high} > 0.5 ? ((${highSt.read()} < 0.5 ? 1 : 0) + (${atk} > 0.5 ? 1 : 0) > 0.5 ? 1 : 0) : 0`;
  highSt.write(high);

  const velCur = dsp`clamp(${portScalar(r.Velocity)}, 0, 1)`;
  const vel = dsp`${fresh} > 0.5 ? ${velCur} : ${velSt.read()}`;
  velSt.write(vel);

  const age = dsp`${fresh} > 0.5 ? 0 : ${ageSt.read()}`;
  const imp0 = dsp`${fresh} > 0.5 ? 1 : ${impSt.read()}`;

  const pressure = readCvParam(ctx, "Pressure");
  const hard = readCvParam(ctx, "Hardness");
  let rough: Expr = ctx.builder.constExpr(0.28);
  if (p.Roughness) rough = readCvParam(ctx, "Roughness");
  else if (r.Roughness) rough = dsp`clamp(0.28 + ${portScalar(r.Roughness)}, 0, 1)`;

  const typeE = p.Type;
  const gateOrHigh = dsp`(${gateIn} > 0 ? 1 : 0) + ${high} > 0.5 ? 1 : 0`;
  const sustain = dsp`${typeE} >= 3.5 ? ${gateOrHigh} : 0`;
  const active = dsp`(${sustain} > 0.5 ? 1 : 0) + (${imp0} > 0.0001 ? 1 : 0) > 0.5 ? 1 : 0`;

  const noise = rngSt.noise();
  const durMs = p.Duration ? p.Duration : dsp`abs(${typeE} - 1) < 0.5 ? 7 : 14`;
  const duration = dsp`${durMs} * 0.001`;
  const t = dsp`${age} / ${sr}`;
  ageSt.write(dsp`${active} > 0.5 ? ${age} + 1 : ${age}`);

  const k = dsp`1 - exp(${-tau / sr} * (240 + ${hard} * ${hard} * 15000))`;
  const nextLp = dsp`${active} > 0.5 ? (${lpSt.read()} + ${k} * (${noise} - ${lpSt.read()})) : ${lpSt.read()}`;
  lpSt.write(nextLp);

  const nextImp = dsp`${sustain} > 0.5 ? 1 : (${active} > 0.5 ? ${imp0} * exp(-6 / max(1e-6, ${duration} * ${sr})) : ${imp0})`;
  impSt.write(nextImp);

  const x1 = dsp`0.6 * ${nextLp} + 0.45 * sin(min(${Math.PI}, ${t} * ${Math.PI} * (450 + ${hard} * 1600)))`;
  const x2 = dsp`sin(min(${Math.PI}, ${t} * ${Math.PI} * (250 + ${hard} * 1500))) + 0.19 * ${nextLp}`;
  const x4 = dsp`0.18 * tanh((${nextLp} + ${rough} * ${noise}) * 3)`;
  const x5 = dsp`0.13 * (${nextLp} + ${rough} * 0.25 * ${noise})`;
  const speed = dsp`${pressure} * 0.24 - ${feedback}`;
  const x6 = dsp`0.15 * (${speed} * exp(-7 * ${speed} * ${speed}) + ${rough} * 0.25 * ${nextLp})`;

  const xLow = dsp`${typeE} < 0.5 ? ${fresh} : (${typeE} < 1.5 ? ${x1} : (${typeE} < 2.5 ? ${x2} : ${nextLp}))`;
  const xHigh = dsp`${typeE} < 4.5 ? ${x4} : (${typeE} < 5.5 ? ${x5} : ${x6})`;
  const x = dsp`${typeE} < 3.5 ? ${xLow} : ${xHigh}`;
  const out = dsp`${active} > 0.5 ? ${x} * (${typeE} < 0.5 ? 1 : ${imp0}) * ${vel} * (0.25 + ${pressure}) : 0`;
  return { signal: out, noiseSample: noise };
}

function finishBodyOutputs(ctx: ModuleTraceContext, wet: Expr, bridge: Expr): void {
  const { dsp, sr } = ctx;
  const dcSt = ctx.state("dc", 0, null);
  const energySt = ctx.state("energy", 0);
  const nextDc = dsp`${dcSt.read()} + ((${wet} - ${dcSt.read()}) * 38) / ${sr}`;
  dcSt.write(nextDc);
  const outVal = dsp`0.92 * tanh(${wet} - ${nextDc})`;
  const bridgeVal = dsp`0.92 * tanh(${bridge})`;
  const nextEnergy = dsp`${energySt.read()} + (${outVal} * ${outVal} - ${energySt.read()}) * ${Math.min(1, 150 / sr)}`;
  energySt.write(nextEnergy);
  ctx.setOutput("Out", outVal);
  ctx.setOutput("Bridge", bridgeVal);
  ctx.setOutput("Energy", dsp`sqrt(max(0, ${nextEnergy}))`);
}

function traceStringBody(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr } = ctx;
  const len = Math.ceil(sr / 12) + 8;
  const lineRing = { buf: ctx.stateBuffer("lineBuf", len + 1), cap: len };
  const pluckRing = { buf: ctx.stateBuffer("pickBuf", len + 1), cap: len };
  ctx.bindState("line", lineRing.buf, { get: (s) => s.subarray(1, 1 + len) });
  ctx.bindState("pos", lineRing.buf, { get: (s) => s[0] ?? 0 });

  const initSt = ctx.state("strInit", 0, null);
  const periodSt = ctx.state("period", 100);
  const lastSt = ctx.state("last", 0, null);
  const memSt = ctx.state("memory", 0, null);

  const tension = dsp`0.06 + ${readCvParam(ctx, "Tension")}`;
  const density = dsp`0.06 + ${readCvParam(ctx, "Density")}`;
  const tuneMult = dsp`${p.Tuning} > 0.5 ? sqrt(${tension} / ${density}) : 1`;
  const f = dsp`clamp(${readPitchHz(ctx)} * ${tuneMult}, 12, ${sr * 0.22})`;
  const stiff = readCvParam(ctx, "Stiffness");
  const bright = readCvParam(ctx, "Brightness");
  const ap = dsp`0.06 + 0.53 * ${stiff} + 0.1 * ${tension}`;
  const loss = dsp`clamp(0.035 + 0.54 * ${readCvParam(ctx, "Damping")} + 0.28 * (1 - ${bright}) + 0.06 * ${density}, 0.02, 0.94)`;
  const d = dsp`max(2.05, ${sr} / ${f} - ${loss} - (1 - ${ap}) / (1 + ${ap}))`;
  const g = dsp`exp(${-Math.log(1000)} / (${f} * ${readDecaySec(ctx)}))`;
  const at = dsp`0.02 + 0.96 * ${readCvParam(ctx, "Pluck")}`;
  const pick = dsp`0.02 + 0.96 * ${readCvParam(ctx, "Pickup")}`;

  const prevPeriod = dsp`${initSt.read()} < 0.5 ? ${d} : ${periodSt.read()}`;
  initSt.write(1);
  const period = dsp`${prevPeriod} + (${d} - ${prevPeriod}) * ${Math.min(1, 2100 / sr)}`;
  periodSt.write(period);

  const back = emitDelayRead(ctx, lineRing, period, 0);
  const tapPick = emitDelayRead(ctx, lineRing, dsp`max(1, ${period} * ${pick})`, 0);
  const tapAt = emitDelayRead(ctx, lineRing, dsp`max(1, ${period} * ${at})`, 0);

  const low = dsp`lerp(${back}, ${lastSt.read()}, ${loss})`;
  lastSt.write(back);
  const dispersed = dsp`${ap} * ${low} + ${memSt.read()}`;
  memSt.write(dsp`${low} - ${ap} * ${dispersed}`);

  const { signal: strike } = traceBodyExcite(ctx, back);
  const pluckLag = dsp`max(1, round(${period} * ${at}))`;
  const pluckDelayed = emitDelayRead(ctx, pluckRing, pluckLag, 2);
  emitDelayWrite(ctx, pluckRing, strike);
  const direct = dsp`${strike} - 0.8 * ${pluckDelayed}`;

  const inV = portScalar(r.In);
  const injection = dsp`${direct} + tanh(${inV}) * ${p.Drive} * 0.12`;
  const x = dsp`${dispersed} * ${g} + ${injection}`;
  const absX = dsp`abs(${x})`;
  const signX = dsp`${x} < 0 ? -1 : 1`;
  const soft = dsp`${absX} < 0.72 ? ${x} : ${signX} * (0.72 + 0.28 * tanh((${absX} - 0.72) / 0.28))`;
  emitDelayWrite(ctx, lineRing, soft);

  const out = dsp`${tapPick} - ${back}`;
  const bridge = dsp`${back} - ${tapAt}`;
  const wet = dsp`(${out} * 0.56 + ${bridge} * 0.2 + ${back} * 0.13) * (1 + ${bright})`;
  finishBodyOutputs(ctx, wet, bridge);
}

function computeDrumModeParams(ctx: ModuleTraceContext, baseF: Expr) {
  const { dsp, p } = ctx;
  const aspect = readCvParam(ctx, "Aspect");
  const rim = readCvParam(ctx, "Rim");
  const spread = readCvParam(ctx, "Spread");
  const mass = readCvParam(ctx, "Mass");
  const tension = readCvParam(ctx, "Tension");

  const ratio = dsp`0.5 + ${aspect} * 1.5`;
  const scatter = dsp`${spread} * 0.04 + ${rim} * 0.008`;
  const filter = dsp`0.025 + (1 - ${rim}) * 0.14 + 0.1 * ${mass}`;
  const loading = dsp`(0.75 + 0.5 * ${tension}) / (1 + 0.42 * ${mass})`;
  const physScale = dsp`sqrt((0.08 + ${tension}) / (0.08 + ${mass})) * (0.86 + 0.28 * ${rim})`;
  const f = dsp`${p.Tuning} > 0.5 ? ${baseF} * ${physScale} : ${baseF}`;
  return {
    guards: [aspect, rim, spread, mass, tension, p.Shape],
    ratio,
    scatter,
    filter,
    aperture: ctx.builder.constExpr(1),
    loading,
    f,
  };
}

function computeCavityModeParams(ctx: ModuleTraceContext, baseF: Expr) {
  const { dsp, p } = ctx;
  const lenRaw = readCvParam(ctx, "Length");
  const diamRaw = readCvParam(ctx, "Diameter");
  const aperRaw = readCvParam(ctx, "Aperture");
  const volRaw = readCvParam(ctx, "Volume");
  const absRaw = readCvParam(ctx, "Absorption");

  const length = dsp`0.08 + 2 * ${lenRaw}`;
  const diam = dsp`0.015 + 0.3 * ${diamRaw}`;
  const aperture = dsp`0.025 + 0.975 * ${aperRaw}`;
  const volume = dsp`0.0003 + 0.08 * ${volRaw}`;
  const ratio = dsp`clamp(${length} / ${diam}, 1, 7)`;
  const filter = dsp`${absRaw} * 0.28 + (${diam} * 0.15) / ${length}`;
  const loadExtra = dsp`${p.Geometry} >= 1.5 ? 0.16 - ${volume} * 2 : 0`;
  const loading = dsp`0.68 + min(0.45, ${diam} / ${length}) + ${loadExtra}`;

  const nat0 = dsp`343 / (4 * (${length} + 0.3 * ${diam}))`;
  const nat1 = dsp`343 / (2 * (${length} + 0.6 * ${diam}))`;
  const neckArea = dsp`${Math.PI * 0.25} * ${diam} * ${aperture} * ${diam} * ${aperture}`;
  const nat2 = dsp`${343 / tau} * sqrt(${neckArea} / (${volume} * (${length} + 0.85 * ${diam})))`;
  const nat3 = dsp`171.5 / pow(${volume}, ${1 / 3})`;
  const natural = dsp`${p.Geometry} < 0.5 ? ${nat0} : (${p.Geometry} < 1.5 ? ${nat1} : (${p.Geometry} < 2.5 ? ${nat2} : ${nat3}))`;
  const f = dsp`${p.Tuning} > 0.5 ? (${baseF} * ${natural}) / 130.81278265 : ${baseF}`;

  return {
    guards: [lenRaw, diamRaw, aperRaw, volRaw, absRaw, p.Geometry],
    ratio,
    scatter: ctx.builder.constExpr(0),
    filter,
    aperture,
    loading,
    f,
  };
}

function traceModalBody(ctx: ModuleTraceContext, drum: boolean): void {
  const { dsp, p, r, sr } = ctx;
  const N = 12;
  const modalSt = ctx.stateBuffer("modes", N * 6);
  ctx.bindState("mX", modalSt, { get: (s) => s.subarray(0, N) });
  ctx.bindState("mY", modalSt, { get: (s) => s.subarray(N, N * 2) });

  const fundSt = ctx.state("fund", 110, null);
  const bridgeSt = ctx.state("bridgePrev", 0, null);

  const depth = readCvParam(ctx, "Damping");
  const time = readDecaySec(ctx);
  const at = dsp`0.025 + 0.95 * ${readCvParam(ctx, "Position")}`;
  const baseF = readPitchHz(ctx);
  const geom = drum ? computeDrumModeParams(ctx, baseF) : computeCavityModeParams(ctx, baseF);

  ctx.tick16([depth, time, at, baseF, p.Tuning, ...geom.guards], () => {
    const f = dsp`clamp(${geom.f}, 14, ${sr * 0.43})`;
    fundSt.write(f);
    const r2 = dsp`${geom.ratio} * ${geom.ratio}`;

    for (let i = 0; i < N; i++) {
      const m = (i % 4) + 1;
      const l = 1 + (i >> 2);
      const box = dsp`sqrt((${m * m} + ${r2} * ${l * l}) / (1 + ${r2}))`;
      let mult: Expr;
      if (drum) {
        const base = dsp`${p.Shape} > 0.5 ? ${box} : ${CIRCLE_RATIOS[i]}`;
        mult = i === 0 ? base : dsp`${base} * (1 + ${geom.scatter} * ${i})`;
      } else {
        const m2 = i === 0 ? ctx.builder.constExpr(1) : dsp`2 + ${i} * ${geom.ratio}`;
        mult = dsp`${p.Geometry} < 0.5 ? ${2 * i + 1} : (${p.Geometry} < 1.5 ? ${i + 1} : (${p.Geometry} < 2.5 ? ${m2} : ${box}))`;
      }
      const freq = dsp`${f} * ${mult}`;
      const cut = dsp`clamp((0.475 - ${freq} / ${sr}) * 20, 0, 1)`;
      const turns = dsp`min(0.475, ${freq} / ${sr})`;
      const radius = dsp`exp((-6.908 * (1 + ${depth} * ${i * 0.75} + ${geom.filter} * ${i * i})) / (${sr} * ${time}))`;
      modalSt.writeScalar(N * 2 + i, dsp`${radius} * cosTurns(${turns})`);
      modalSt.writeScalar(N * 3 + i, dsp`${radius} * sinTurns(${turns})`);
      modalSt.writeScalar(
        N * 4 + i,
        dsp`${geom.loading} * sin(${Math.PI * (i + 1)} * ${at}) * ${cut}`
      );

      const baseOut = dsp`${cut} / ${1 + 0.49 * i}`;
      if (drum || i === 0) {
        modalSt.writeScalar(N * 5 + i, baseOut);
      } else {
        const bottleScale = dsp`abs(${p.Geometry} - 2) < 0.5 ? 0.24 : 1`;
        modalSt.writeScalar(N * 5 + i, dsp`${baseOut} * ${geom.aperture} * ${bottleScale}`);
      }
    }
  });

  const { signal: exSig, noiseSample } = traceBodyExcite(ctx, bridgeSt.read());
  const turb = drum
    ? ctx.builder.constExpr(0)
    : dsp`${noiseSample} * ${readCvParam(ctx, "Turbulence")} * 0.012 * (${portScalar(r.Gate)} > 0 ? 1 : 0)`;
  const inDrive = dsp`tanh(${portScalar(r.In)})`;
  const imp = dsp`(${exSig} * (0.025 + 0.025 * clamp(${fundSt.read()} / 950, 0, 1)) + ${inDrive} * ${p.Drive} * 0.003) * ${48000 / sr}`;
  const drive = dsp`${imp} + ${turb}`;

  const { sumIm: wet, sumRe: bridge } = emitModalBank(ctx, modalSt, N, drive, 0.36);
  bridgeSt.write(bridge);
  finishBodyOutputs(ctx, wet, bridge);
}

function makeBodyDef(
  name: string,
  description: string,
  physical: Record<string, unknown>,
  trace: (ctx: ModuleTraceContext) => void,
  type: number
) {
  const inputs: Record<string, string[]> = { In: ["audio"], Pitch: ["pitch"], ...hit };
  for (const k of [...Object.keys(physical), "Damping", "Hardness", "Pressure", "Decay"]) {
    if (!["Geometry", "Shape"].includes(k)) inputs[k] = cv;
  }
  return {
    name,
    description,
    color: "#edbb86",
    pitched: true,
    defaults: defs,
    inputs,
    outputs: { Out: "audio", Bridge: "audio", Energy: "cv" },
    params: { ...play, ...physical, ...control, Type: [0, 6, type, "excitation", 1] },
    prepare: () => () => {},
    trace,
    render: picture,
  };
}

function picture({ w, h, p, c, col, live, line, dot }: Record<string, any>) {
  const energy = live?.energy || 0;
  if (p.Pluck != null) {
    line(
      (t: number) =>
        0.5 -
        0.38 * Math.sin(Math.PI * t) * (live?.strand?.[Math.min(63, Math.floor(t * 64))] || 0),
      col
    );
    for (const [v, k] of [
      [p.Pluck, "#ffe193"],
      [p.Pickup, "#81dfff"],
    ] as const) {
      c.fillStyle = k;
      c.fillRect(v * (w - 3), h * 0.19, 3, h * 0.62);
    }
  } else {
    for (let i = 0; i < 12; i++) {
      const v = live?.partials?.[i] || 0;
      c.fillStyle = col;
      c.globalAlpha = 0.45 + 0.55 * clamp(energy * 3);
      c.fillRect(
        (i * w) / 12 + 2,
        h * 0.84,
        Math.max(1, w / 12 - 4),
        -h * (0.025 + Math.min(0.73, v * 1.3))
      );
    }
    c.globalAlpha = 1;
    dot(w * p.Position, h * 0.14, 3, col);
  }
}

export const bodies = {
  string: makeBodyDef(
    "String",
    "Fractional-delay string with a dispersive bridge. Gold marks the pluck, blue the pickup. Physical tuning follows tension and density.",
    {
      Tension: u(),
      Density: u(),
      Stiffness: u(0.24),
      Brightness: u(0.7),
      Pluck: u(0.22),
      Pickup: u(0.76),
    },
    traceStringBody,
    1
  ),
  cavity: makeBodyDef(
    "Cavity",
    "Closed or open air column, Helmholtz bottle or box. Switch to Physical for dimensions to set the fundamental. Feed In or strike the body.",
    {
      Geometry: [0, 3, 0, "geometry", 1],
      Length: u(0.3),
      Diameter: u(0.24),
      Volume: u(0.27),
      Aperture: u(0.55),
      Absorption: u(0.32),
      Position: u(0.29),
      Turbulence: u(0.08),
    },
    (ctx) => traceModalBody(ctx, false),
    2
  ),
  membrane: makeBodyDef(
    "Membrane",
    "Twelve modes of a circular or rectangular skin. Strike near the center or edge. Physical tuning follows mass, rim and tension.",
    {
      Shape: [0, 1, 0, "shape2", 1],
      Aspect: u(0.38),
      Tension: u(),
      Mass: u(),
      Rim: u(0.6),
      Spread: u(0.18),
      Position: u(0.31),
    },
    (ctx) => traceModalBody(ctx, true),
    2
  ),
  exciter: {
    name: "Exciter",
    color: "#edbb86",
    description:
      "Strike a body or sustain friction, breath or bow with Gate. Patch Out into one or more audio inputs.",
    inputs: { ...hit, Hardness: cv, Pressure: cv, Roughness: cv, Feedback: ["audio"] },
    outputs: { Out: "audio" },
    params: {
      Type: [0, 6, 1, "excitation", 1],
      ...control,
      Duration: [1, 700, 20, "ms", 0, true],
      Roughness: u(0.3),
    },
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      const { signal } = traceBodyExcite(ctx, portScalar(ctx.r.Feedback));
      ctx.setOutput("Out", signal);
    },
  },
};
