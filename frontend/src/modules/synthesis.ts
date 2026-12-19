import { emitCoupledNet, emitPiecewiseCurve, emitTableLerp } from "../engine/dsp/solvers";
import type { ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleNode } from "../engine/model";
import { clamp } from "../engine/values";
import { sequenceDefaults } from "../sequencing/sequencing";
import {
  portScalar,
  traceAnalogDrift,
  traceBandlimitedNamedWave,
  traceShapeAnalogOsc,
} from "./dspHelpers";
import { DEFAULT_BUS_LANES, DEFAULT_NOTES_TEXT } from "./patchUtilities";

const tau = Math.PI * 2;
const control = ["audio", "cv", "velocity", "gate", "trigger"];
const pitch = { Pitch: ["pitch"] };
const amount = (v = 0.5) => [0, 1, v, "%"];
const pitched = { pitched: true, defaults: { Pitch: 48 } };

export const cycles = [0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
export const syncNames = [
  "4 bars",
  "2 bars",
  "1 bar",
  "1/2 bar",
  "1/3 bar",
  "1/4 bar",
  "1/6 bar",
  "1/8 bar",
  "1/12 bar",
  "1/16 bar",
  "1/24 bar",
  "1/32 bar",
];

export function shape(points: number[][], x: number): number {
  let i = 1;
  while (i < points.length - 1 && points[i][0] < x) i++;
  const [a, y] = points[i - 1];
  const [b, z, c = 1] = points[i];
  return y + (z - y) * clamp((x - a) / (b - a)) ** c;
}

export function initial(t: string): Record<string, any> {
  if (t === "notes") return { text: DEFAULT_NOTES_TEXT, wide: false };
  if (t === "bus") return { lanes: DEFAULT_BUS_LANES.map((l) => ({ ...l })) };
  if (t === "additive") return { spectrum: Array.from({ length: 64 }, (_, i) => 1 / (i + 1)) };
  const seq = sequenceDefaults(t);
  if (seq) return { seq };
  if (t === "mseg") {
    return {
      points: [
        [0, 0],
        [0.1, 1, 0.5],
        [0.33, 0.4, 2],
        [0.54, 0.84],
        [0.73, 0.53, 2],
        [1, 0],
      ],
      sustain: 4,
      loop: 2,
      behavior: "Sustain",
    };
  }
  if (t === "lfo") return { sync: false, division: 4, phase: 0, mode: "Draw", bend: 0.5 };
  if (t === "macro") return { names: ["Bloom", "Motion", "Color", "Space"] };
  if (t === "mycelium") {
    return {
      edges: Array.from({ length: 32 }, (_, i) => [i, (i + 1) % 32]).concat(
        Array.from({ length: 12 }, (_, i) => [i * 2, (i * 2 + 7) % 32])
      ),
      pickup: 0,
    };
  }
  return {};
}

export function lfoValue(n: ModuleNode, x: number): number {
  if (n.mode === "Sine") return Math.sin(x * tau);
  if (n.mode === "Triangle") return 1 - 4 * Math.abs(x - 0.5);
  if (n.mode === "Pulse") return x < (n.bend ?? 0.5) ? 1 : -1;
  if (n.mode === "Bend") {
    const t = x < 0.5 ? x * 2 : 2 - 2 * x;
    const u = 1 - t;
    const b = n.bend ?? 0.5;
    return 2 * (3 * u * u * t * b + 3 * u * t * t * b + t * t * t) - 1;
  }
  const v = x * (n.curve.length - 1);
  const i = Math.min(n.curve.length - 2, v | 0);
  return n.curve[i] + (n.curve[i + 1] - n.curve[i]) * (v - i);
}

export function traceLfo(ctx: ModuleTraceContext): void {
  const { dsp, p, r, sr, n } = ctx;
  const aSt = ctx.state("a", 0);
  const zSt = ctx.state("z", 0);
  const syncSt = ctx.state("sync", 0);

  const rstHigh = dsp`${portScalar(r.Reset)} > 0 ? 1 : 0`;
  const syncHigh = dsp`${portScalar(r.Sync)} > 0 ? 1 : 0`;
  const rstEdge = dsp`${rstHigh} > 0.5 ? (${zSt.read()} < 0.5 ? 1 : 0) : 0`;
  const syncEdge = dsp`${syncHigh} > 0.5 ? (${syncSt.read()} < 0.5 ? 1 : 0) : 0`;
  zSt.write(rstHigh);
  syncSt.write(syncHigh);

  const baseA = dsp`(${rstEdge} + ${syncEdge}) > 0.5 ? 0 : ${aSt.read()}`;
  const step = n.sync
    ? dsp`${cycles[n.division ?? 4] ?? 4} * ${ctx.extShared("host.delta")}`
    : dsp`${p.Rate} / ${sr}`;
  const nextA = dsp`(${baseA} + ${step}) % 1`;
  aSt.write(nextA);

  const ph = dsp`(${nextA} + ${Number(n.phase ?? 0)}) % 1`;
  let wave;
  if (n.mode === "Sine") {
    wave = dsp`sinTurns(${ph})`;
  } else if (n.mode === "Triangle") {
    wave = dsp`1 - 4 * abs(${ph} - 0.5)`;
  } else if (n.mode === "Pulse") {
    wave = dsp`${ph} < ${Number(n.bend ?? 0.5)} ? 1 : -1`;
  } else if (n.mode === "Bend") {
    const t = dsp`${ph} < 0.5 ? ${ph} * 2 : 2 - 2 * ${ph}`;
    const u = dsp`1 - ${t}`;
    const b = Number(n.bend ?? 0.5);
    wave = dsp`2 * (3 * ${u} * ${u} * ${t} * ${b} + 3 * ${u} * ${t} * ${t} * ${b} + ${t} * ${t} * ${t}) - 1`;
  } else {
    const curveArr = Array.isArray(n.curve) && n.curve.length >= 2 ? n.curve : [0, 0];
    const tbl = ctx.liveTable("curve", curveArr);
    wave = emitTableLerp(ctx, tbl, dsp`${ph} * ${curveArr.length - 1}`);
  }
  ctx.setOutput("Out", dsp`${p.Depth} * ${wave}`);
}

function buildMyceliumConfig(n: ModuleNode): Float64Array {
  const links: number[][] = Array.isArray(n.edges) ? n.edges : [];
  const degree = new Uint8Array(32);
  for (const [a, b] of links) {
    degree[a & 31]++;
    degree[b & 31]++;
  }
  const region = (center: number) => [
    ...new Set([
      center & 31,
      ...links
        .filter(([a, b]) => (a & 31) === (center & 31) || (b & 31) === (center & 31))
        .map(([a, b]) => ((a & 31) === (center & 31) ? b & 31 : a & 31)),
    ]),
  ];
  const pickup = Number(n.pickup ?? 0) & 31;
  const eastCenter = Number(n.east ?? 10) & 31;
  const westCenter = Number(n.west ?? 21) & 31;
  const local = region(pickup);
  const east = region(eastCenter);
  const west = region(westCenter);

  const out: number[] = [Number(n.evolve ?? 0), pickup, eastCenter, n.distribute ? 1 : 0];
  for (let i = 0; i < 32; i++) out.push(Number(n.tuning?.[i] ?? 0));
  for (let i = 0; i < 32; i++) out.push(Math.max(1, degree[i]));
  for (const reg of [local, east, west]) {
    out.push(reg.length, ...reg);
  }
  out.push(links.length);
  for (const edge of links) {
    out.push(Number(edge[0] ?? 0) & 31, Number(edge[1] ?? 0) & 31, Number(edge[2] ?? 1));
  }
  return Float64Array.from(out);
}

function buildMyceliumInitState(
  poly: boolean,
  activeLanes: number,
  unison: number,
  phaseSpread: number
): Float64Array {
  const totalLanes = poly ? Math.ceil(activeLanes / 4) * 4 : 1;
  const u = Math.max(1, unison);
  const init = new Float64Array(totalLanes * 100);
  for (let lane = 0; lane < totalLanes; lane++) {
    const seed = poly && u > 1 ? phaseSpread * ((lane % u) / u) : 0;
    const base = lane * 100;
    for (let i = 0; i < 32; i++) {
      const raw = i * 0.61803399 + seed;
      init[base + i] = raw - Math.floor(raw);
    }
  }
  return init;
}

export const instruments = {
  complex: {
    ...pitched,
    name: "Duplex",
    color: "#ffba80",
    inputs: { ...pitch, FM: control, Sync: ["trigger", "gate"] },
    outputs: { Out: "audio", Mod: "audio", Raw: "audio" },
    params: {
      Ratio: [0.125, 8, 2, "×"],
      Index: [0, 5, 0.68, ""],
      Fold: [1, 8, 1.45, "×"],
      Blend: amount(0.72),
    },
    description:
      "Two oscillators. A bipolar modulator drives the carrier frequency through zero. Blend the folded and clean carrier.",
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r, sr, n } = ctx;
      const drift = traceAnalogDrift(ctx, "cmpAna", false);
      const { analog } = drift;
      const aSt = ctx.state("a", 0);
      const bSt = ctx.state("b", 0);
      const cSt = ctx.state("c", 0);
      const zSt = ctx.state("z", 0);
      const anaInitSt = ctx.state("analogInit", 0, null);

      const needFree = dsp`${analog.on} > 0.5 ? (${anaInitSt.read()} < 0.5 ? 1 : 0) : 0`;
      anaInitSt.write(dsp`${analog.on} > 0.5 ? 1 : ${anaInitSt.read()}`);
      const aPre = dsp`${needFree} > 0.5 ? (${aSt.read()} + ${drift.freePhase}) % 1 : ${aSt.read()}`;

      const syncIn = portScalar(r.Sync);
      const syncEdge = dsp`${syncIn} != 0 ? (${zSt.read()} == 0 ? 1 : 0) : 0`;
      zSt.write(syncIn);
      const a0 = dsp`${syncEdge} > 0.5 ? 0 : ${aPre}`;
      const b0 = dsp`${syncEdge} > 0.5 ? 0 : ${bSt.read()}`;

      const pitchVal = dsp`${portScalar(r.Pitch)} + ${Number(n.tune ?? 0)} + ${drift.pitchSemi}`;
      const f = dsp`(440 * exp2((clamp(${pitchVal}, -48, 150) - 69) / 12)) / ${sr}`;
      const modTuneScale = 2 ** (Number(n.modTune ?? 0) / 12);
      const back = Number(n.back ?? 0);

      const modStep = dsp`clamp(${f} * ${p.Ratio} * ${modTuneScale} * (1 + ${back} * ${cSt.read()}), -0.46, 0.46)`;
      const nextB = dsp`(${b0} + ${modStep}) % 1`;
      bSt.write(nextB);
      const mod = traceBandlimitedNamedWave(dsp, n.modWave as string | undefined, nextB, modStep);

      const pm = n.topology === "Phase";
      const expFm = n.topology === "Exponential";
      const modAmt = dsp`${p.Index} * ${mod} + 4 * ${portScalar(r.FM)}`;
      const freqMult = pm ? 1 : expFm ? dsp`exp2(${modAmt})` : dsp`1 + ${modAmt}`;
      const carStep = dsp`clamp(${f} * ${freqMult}, -0.46, 0.46)`;
      const nextA = dsp`(${a0} + ${carStep}) % 1`;
      aSt.write(nextA);

      const carPh = pm ? dsp`${nextA} + ${modAmt} / ${tau}` : nextA;
      const raw = traceBandlimitedNamedWave(dsp, n.carrier as string | undefined, carPh, carStep);
      cSt.write(raw);

      const foldedWave = dsp`1 - abs(((${raw} * ${p.Fold} + 13) % 4) - 2)`;
      const folded = dsp`lerp(${raw}, ${foldedWave}, ${p.Blend})`;

      ctx.setOutput("Mod", mod);
      ctx.setOutput("Raw", raw);
      ctx.setOutput("Out", traceShapeAnalogOsc(dsp, folded, analog.warmth, analog.on));
    },
  },
  macro: {
    name: "Macros",
    color: "#ffda78",
    inputs: {},
    outputs: { A: "cv", B: "cv", C: "cv", D: "cv" },
    params: { A: amount(0.3), B: amount(0.55), C: amount(0.4), D: amount(0.27) },
    description:
      "Four named controls. Drag each output to any number of parameters or use it to scale a modulation route.",
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      ctx.setOutput("A", ctx.p.A);
      ctx.setOutput("B", ctx.p.B);
      ctx.setOutput("C", ctx.p.C);
      ctx.setOutput("D", ctx.p.D);
    },
  },
  mseg: {
    name: "MSEG",
    color: "#92d6ff",
    inputs: { Gate: ["gate", "trigger"] },
    outputs: { Env: "cv", End: "trigger" },
    params: { Time: [0.04, 8, 1.25, "s", 0, "log"], Depth: amount(1) },
    description:
      "Multistage envelope. Draw breakpoints and curvature, hold or cycle a segment while gated, then play its release.",
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r, sr, n } = ctx;
      const pts: number[][] =
        Array.isArray(n.points) && n.points.length >= 2
          ? n.points
          : [
              [0, 0, 1],
              [1, 0, 1],
            ];
      const flatPts = new Float64Array(pts.length * 3);
      for (let i = 0; i < pts.length; i++) {
        flatPts[i * 3] = pts[i][0] ?? 0;
        flatPts[i * 3 + 1] = pts[i][1] ?? 0;
        flatPts[i * 3 + 2] = pts[i][2] ?? 1;
      }
      const ptsBuf = ctx.stateBuffer("__msegPts", pts.length * 3, flatPts, true);
      const sustainIdx = Math.max(0, Math.min(pts.length - 1, Number(n.sustain ?? 0)));
      const loopIdx = Math.max(0, Math.min(pts.length - 1, Number(n.loop ?? 0)));
      const hold = pts[sustainIdx][0];
      const loopPos = pts[loopIdx][0];
      const holdShapeVal = shape(pts, hold);
      const oneShot = n.behavior === "One shot";
      const isLoop = n.behavior === "Loop";

      const aSt = ctx.state("a", 0);
      const bSt = ctx.state("b", 0);
      const cSt = ctx.state("c", 0);
      const zSt = ctx.state("z", 0);
      const beganSt = ctx.state("began", 0);
      const attacksSt = ctx.state("attacks", 0);

      const gate = dsp`${portScalar(r.Gate)} > 0 ? 1 : 0`;
      const prevZ = zSt.read();
      const atk = ctx.inputAttack("Gate");
      const retrig = dsp`${gate} > 0.5 ? ((${prevZ} < 0.5 ? 1 : 0) + (${atk} > 0.5 ? 1 : 0) > 0.5 ? 1 : 0) : 0`;

      let a = dsp`${retrig} > 0.5 ? 0 : ${aSt.read()}`;
      const b = dsp`${retrig} > 0.5 ? 1 : ${bSt.read()}`;
      let c = dsp`${retrig} > 0.5 ? 0 : ${cSt.read()}`;
      beganSt.write(
        dsp`${retrig} > 0.5 ? ${ctx.extShared("host.familyClock")} : ${beganSt.read()}`
      );
      attacksSt.write(dsp`${retrig} > 0.5 ? ${attacksSt.read()} + 1 : ${attacksSt.read()}`);

      if (!oneShot) {
        const relJump = dsp`${gate} < 0.5 ? (${prevZ} > 0.5 ? (${a} < ${hold} ? 1 : 0) : 0) : 0`;
        const curShape = emitPiecewiseCurve(ctx, ptsBuf, pts.length, a);
        c = dsp`${relJump} > 0.5 ? (${curShape} - ${holdShapeVal}) : ${c}`;
        a = dsp`${relJump} > 0.5 ? ${hold} : ${a}`;
      }
      c = dsp`${gate} > 0.5 ? (${prevZ} < 0.5 ? 0 : ${c}) : ${c}`;
      zSt.write(gate);

      const step = n.sync
        ? dsp`${cycles[n.division ?? 2] ?? 1} * ${ctx.extShared("host.delta")}`
        : dsp`1 / (${sr} * ${p.Time})`;
      let nextA = dsp`${b} > 0.5 ? ${a} + ${step} : ${a}`;
      if (!oneShot) {
        const targetPos = isLoop ? loopPos : hold;
        nextA = dsp`${b} > 0.5 ? (${gate} > 0.5 ? (${nextA} >= ${hold} ? ${targetPos} : ${nextA}) : ${nextA}) : ${nextA}`;
      }
      const hitEnd = dsp`${b} > 0.5 ? (${nextA} >= 1 ? 1 : 0) : 0`;
      const finalA = dsp`${hitEnd} > 0.5 ? 1 : ${nextA}`;
      const finalB = dsp`${hitEnd} > 0.5 ? 0 : ${b}`;

      aSt.write(finalA);
      bSt.write(finalB);
      cSt.write(c);

      const tailDenom = Math.max(1e-9, 1 - hold);
      const val = emitPiecewiseCurve(ctx, ptsBuf, pts.length, finalA);
      const envVal = dsp`clamp(${val} + (${c} * (1 - ${finalA})) / ${tailDenom}, 0, 1) * ${p.Depth}`;
      ctx.setOutput("End", hitEnd);
      ctx.setOutput("Env", dsp`${finalB} > 0.5 ? ${envVal} : 0`);
    },
  },
  mycelium: {
    ...pitched,
    name: "Mycelium",
    color: "#b0f1a1",
    inputs: { ...pitch, Disturb: control, Inject: control, Voices: ["excitation"] },
    outputs: { Out: "audio", Tap: "audio", East: "audio", West: "audio", Order: "cv" },
    params: {
      Scatter: [0, 2, 0.61, "oct"],
      Couple: [0, 140, 23, "Hz"],
      Pull: amount(0.32),
      Focus: amount(0.23),
    },
    description:
      "32 locally coupled oscillators. Voices accepts a Voice Exciter bank starting at East. Draw links, disturb individual phases and listen to a neighborhood. Order measures phase coherence.",
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r, n, poly, activeLanes, unison } = ctx;
      const cfgArr = buildMyceliumConfig(n);
      const cfgBuf = ctx.stateBuffer("__mycCfg", cfgArr.length, cfgArr, true);
      const initSt = buildMyceliumInitState(poly, activeLanes, unison, 0);
      const stBuf = ctx.stateBuffer("mycState", 100, initSt);
      ctx.bindNetwork(stBuf);
      ctx.bindState("phases", stBuf, {
        get: (slice) => slice.subarray(0, 32),
      });

      const exciteSlot = ctx.connected.Voices ? ctx.inputPacketSlot("Voices", 33) : null;
      const baseHz = dsp`440 * exp2((clamp(${portScalar(r.Pitch)}, -48, 150) - 69) / 12)`;
      const res = emitCoupledNet(ctx, {
        stateBuf: stBuf,
        cfgBuf,
        exciteSlot,
        baseHz,
        scatter: p.Scatter,
        pull: p.Pull,
        couple: p.Couple,
        disturb: portScalar(r.Disturb),
        inject: portScalar(r.Inject),
      });
      const out = dsp`lerp(tanh(${res.sum} * 0.094), ${res.tap}, ${p.Focus})`;
      ctx.setOutput("Out", out);
      ctx.setOutput("Tap", res.tap);
      ctx.setOutput("East", res.east);
      ctx.setOutput("West", res.west);
      ctx.setOutput("Order", res.order);
    },
  },
};
