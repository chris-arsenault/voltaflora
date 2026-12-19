import { emitHarmonicBank } from "../engine/dsp/solvers";
import type { DspTemplateTag, Expr, ModuleTraceContext, SignalExpr } from "../engine/dsp/types";
import { portScalar, traceAnalogDrift, tracePolyBlep, traceShapeAnalogOsc } from "./dspHelpers";

const u = (v = 0.5) => [0, 1, v, "%"];
const VOWEL_ROWS = [
  [800, 1150, 2900],
  [530, 1840, 2480],
  [270, 2290, 3010],
  [570, 840, 2410],
  [300, 870, 2240],
];
const VOWEL_FLAT = Float64Array.from(VOWEL_ROWS.flat());

const wave = ["Sine", "Triangle", "Saw", "Pulse"];
export const labels = { vwave: wave };

// Harmonics wave order: 0=Sine, 1=Triangle, 2=Saw, 3=Pulse
function traceVectorWave(dsp: DspTemplateTag, x: Expr, k: Expr, d: Expr): SignalExpr {
  const sine = dsp`sinTurns(${x})`;
  const tri = dsp`1 - 4 * abs(${x} - 0.5)`;
  const saw = dsp`2 * ${x} - 1 - ${tracePolyBlep(dsp, x, d)}`;
  const shifted = dsp`(${x} + 0.5) % 1`;
  const pulseBase = dsp`${x} < 0.5 ? 1 : -1`;
  const pulse = dsp`${pulseBase} + ${tracePolyBlep(dsp, x, d)} - ${tracePolyBlep(dsp, shifted, d)}`;
  return dsp`${k} < 0.5 ? ${sine} : (${k} < 1.5 ? ${tri} : (${k} < 2.5 ? ${saw} : ${pulse}))`;
}

function harmonicSource(
  name: string,
  description: string,
  params: Record<string, unknown>,
  jacks: string[],
  useAnalog: boolean,
  traceWave: (ctx: ModuleTraceContext, phase: Expr, step: Expr, hz: Expr, syncEdge: Expr) => Expr
) {
  return {
    name,
    description,
    pitched: true,
    color: "#c2a2fb",
    inputs: {
      Pitch: ["pitch"],
      Sync: ["trigger", "gate"],
      ...Object.fromEntries(jacks.map((k) => [k, ["cv"]])),
    },
    outputs: { Out: "audio" },
    defaults: { Pitch: 60 },
    params: { Tune: [-36, 36, 0, "st"], ...params },
    prepare: () => () => {},
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r, sr } = ctx;
      const drift = useAnalog ? traceAnalogDrift(ctx, "hrmAna", false) : null;
      const aSt = ctx.state("a", 0);
      const highSt = ctx.state("high", 0);
      const anaInitSt = useAnalog ? ctx.state("analogInit", 0, null) : null;

      let aPre: Expr = aSt.read();
      if (drift && anaInitSt) {
        const { analog } = drift;
        const needFree = dsp`${analog.on} > 0.5 ? (${anaInitSt.read()} < 0.5 ? 1 : 0) : 0`;
        anaInitSt.write(dsp`${analog.on} > 0.5 ? 1 : ${anaInitSt.read()}`);
        aPre = dsp`${needFree} > 0.5 ? (${aPre} + ${drift.freePhase}) % 1 : ${aPre}`;
      }

      const syncHigh = dsp`${portScalar(r.Sync)} > 0 ? 1 : 0`;
      const syncEdge = dsp`${syncHigh} > 0.5 ? (${highSt.read()} < 0.5 ? 1 : 0) : 0`;
      highSt.write(syncHigh);
      const phase = dsp`${syncEdge} > 0.5 ? 0 : ${aPre}`;

      const pitchSemi = drift ? drift.pitchSemi : 0;
      const pitch = dsp`${portScalar(r.Pitch)} + ${p.Tune} + ${pitchSemi}`;
      const hz = dsp`clamp(440 * exp2((${pitch} - 69) / 12), 5, ${sr * 0.45})`;
      const step = dsp`${hz} / ${sr}`;

      const raw = traceWave(ctx, phase, step, hz, syncEdge);
      aSt.write(dsp`(${phase} + ${step}) % 1`);

      if (drift) {
        ctx.setOutput("Out", traceShapeAnalogOsc(dsp, raw, drift.analog.warmth, drift.analog.on));
      } else {
        ctx.setOutput("Out", raw);
      }
    },
  };
}

function readUnitMod(ctx: ModuleTraceContext, key: string): Expr {
  const { dsp, p, r } = ctx;
  return dsp`clamp(${p[key]} + ${portScalar(r[key])}, 0, 1)`;
}

export const harmonics = {
  vector: harmonicSource(
    "Vector",
    "Four band-limited waveform choices at each corner. Drag the XY pad or patch both axes.",
    {
      X: u(0.35),
      Y: u(0.28),
      ...Object.fromEntries(["NW", "NE", "SW", "SE"].map((k, i) => [k, [0, 3, i, "vwave", 1]])),
    },
    ["X", "Y"],
    true,
    (ctx, t, d) => {
      const { dsp, p } = ctx;
      const vxSt = ctx.state("vx", 0);
      const vySt = ctx.state("vy", 0);
      const x = readUnitMod(ctx, "X");
      const y = readUnitMod(ctx, "Y");
      vxSt.write(x);
      vySt.write(y);
      const nw = traceVectorWave(dsp, t, p.NW, d);
      const ne = traceVectorWave(dsp, t, p.NE, d);
      const sw = traceVectorWave(dsp, t, p.SW, d);
      const se = traceVectorWave(dsp, t, p.SE, d);
      const top = dsp`lerp(${nw}, ${ne}, ${x})`;
      const bot = dsp`lerp(${sw}, ${se}, ${x})`;
      return dsp`0.84 * lerp(${top}, ${bot}, ${y})`;
    }
  ),
  distortion: harmonicSource(
    "Phase Distortion",
    "Warp the phase of a cosine through a moving breakpoint. Resonance adds a synced sweep.",
    { Bend: u(0.32), Resonance: u(0.2), Sweep: [1, 16, 4, "×"] },
    ["Bend", "Resonance"],
    true,
    (ctx, t, d) => {
      const { dsp, p } = ctx;
      const bend = readUnitMod(ctx, "Bend");
      const m = dsp`0.5 + (${bend} - 0.5) * 0.94 * (1 - 2 * ${d})`;
      const mix = readUnitMod(ctx, "Resonance");
      const dry = dsp`1 - ${mix}`;
      const invM = dsp`0.5 / ${m}`;
      const inv1M = dsp`0.5 / (1 - ${m})`;
      const sweep = dsp`min(${p.Sweep}, 0.44 / max(1e-9, ${d}))`;
      const qStep = dsp`${d} * 0.25`;
      let sum: Expr = ctx.builder.constExpr(0);
      for (let i = 0; i < 4; i++) {
        const raw = i === 0 ? t : dsp`${t} + ${qStep} * ${i}`;
        const x = dsp`${raw} >= 1 ? ${raw} - 1 : ${raw}`;
        const a = dsp`${x} < ${m} ? ${x} * ${invM} : 0.5 + (${x} - ${m}) * ${inv1M}`;
        const sub = dsp`${dry} * cosTurns(${a}) + ${mix} * sinTurns(${x} * ${sweep}) * (1 - ${x})`;
        sum = i === 0 ? sub : dsp`${sum} + ${sub}`;
      }
      return dsp`${sum} * 0.22`;
    }
  ),
  additive: harmonicSource(
    "Additive",
    "Draw up to 64 partials. Scan the spectral envelope, detune upper harmonics or shift the balance of odd and even tones.",
    { Partials: [1, 64, 32, "", 1], Tilt: [-1, 1, 0, ""], Even: u(), Stretch: u(0), Scan: u(0) },
    ["Even", "Stretch", "Scan"],
    false,
    (ctx, _t, d, _hz, syncEdge) => {
      const { dsp, p, n } = ctx;
      const specArr =
        Array.isArray(n.spectrum) && n.spectrum.length === 64
          ? n.spectrum
          : Array.from({ length: 64 }, (_, i) => 1 / (i + 1));
      const specTbl = ctx.stateBuffer("__addSpec", 64, specArr, true);
      const harmSt = ctx.stateBuffer("harm", 64 * 3 + 1);
      const normSt = ctx.state("addNorm", 0.68, null);

      const even = readUnitMod(ctx, "Even");
      const stretch = readUnitMod(ctx, "Stretch");
      const scan = dsp`round(${readUnitMod(ctx, "Scan")} * 63)`;

      ctx.tick16([d, even, stretch, scan, p.Partials, p.Tilt], () => {
        let energy: Expr = ctx.builder.constExpr(0);
        const oddScale = dsp`2 * (1 - ${even})`;
        const evenScale = dsp`2 * ${even}`;
        for (let i = 0; i < 64; i++) {
          const k = i + 1;
          const rate = dsp`${d} * ${k} * sqrt(1 + ${0.001 * i * i} * ${stretch})`;
          const idx = dsp`(${i} + ${scan}) % 64`;
          const amp = specTbl.readAt(idx, 0, 64);
          const parity = i % 2 ? evenScale : oddScale;
          const tiltScale = i === 0 ? 1 : dsp`pow(${k}, ${p.Tilt})`;
          const cut = dsp`clamp((0.47 - ${rate}) * 16, 0, 1)`;
          const gRaw = dsp`${amp} * ${parity} * ${tiltScale} * ${cut}`;
          const g = dsp`${i} < ${p.Partials} ? ${gRaw} : 0`;
          harmSt.writeScalar(64 + i, rate);
          harmSt.writeScalar(128 + i, g);
          energy = dsp`${energy} + ${g} * ${g}`;
        }
        normSt.write(dsp`0.68 / max(1, sqrt(${energy}))`);
      });

      const total = emitHarmonicBank(ctx, harmSt, 64, p.Partials, syncEdge);
      return dsp`tanh(${total} * ${normSt.read()})`;
    }
  ),
  formant: harmonicSource(
    "Formant",
    "Morph A • E • I • O • U. Three independent offsets tune the moving vowel peaks. A phase-synchronous oscillator pair tracks each formant.",
    {
      Vowel: u(0.2),
      Width: u(0.5),
      Brightness: u(0.55),
      F1: [-250, 600, 0, "Hz"],
      F2: [-600, 1000, 0, "Hz"],
      F3: [-1000, 2500, 0, "Hz"],
    },
    ["Vowel", "Width", "Brightness"],
    false,
    (ctx, t, d, f) => {
      const { dsp, p } = ctx;
      const vowelTbl = ctx.stateBuffer("__vowels", 15, VOWEL_FLAT, true);
      const vowelSt = ctx.state("vowel", 0);
      const coefSt = ctx.stateBuffer("fmtCoef", 9);

      const a = dsp`${readUnitMod(ctx, "Vowel")} * 4`;
      const b = readUnitMod(ctx, "Brightness");
      const width = readUnitMod(ctx, "Width");
      vowelSt.write(a);

      ctx.tick16([a, b, f, p.F1, p.F2, p.F3], () => {
        const idx = dsp`min(3, floor(${a}))`;
        const frac = dsp`${a} - ${idx}`;
        const offsets = [p.F1, p.F2, p.F3];
        for (let j = 0; j < 3; j++) {
          const r0 = vowelTbl.readAt(dsp`${idx} * 3 + ${j}`, 0, 15);
          const r1 = vowelTbl.readAt(dsp`(${idx} + 1) * 3 + ${j}`, 0, 15);
          const hz = dsp`max(90, lerp(${r0}, ${r1}, ${frac}) + ${offsets[j]})`;
          const center = dsp`max(1, ${hz} / ${f})`;
          const k = dsp`floor(${center})`;
          const mix = dsp`${center} - ${k}`;
          const gainScale = 0.68 / (1 + j * 0.28);
          const gain = j === 0 ? ctx.builder.constExpr(gainScale) : dsp`${gainScale} * ${b}`;
          const cut = dsp`clamp((0.46 - (${k} + 1) * ${d}) * 20, 0, 1)`;
          coefSt.writeScalar(j * 3, k);
          coefSt.writeScalar(j * 3 + 1, mix);
          coefSt.writeScalar(j * 3 + 2, dsp`${gain} * ${cut}`);
        }
      });

      let out: Expr = dsp`0.2 * sinTurns(${t})`;
      for (let j = 0; j < 3; j++) {
        const k = coefSt.readScalar(j * 3);
        const mix = coefSt.readScalar(j * 3 + 1);
        const effGain = coefSt.readScalar(j * 3 + 2);
        const pair = dsp`lerp(sinTurns(${t} * ${k}), sinTurns(${t} * (${k} + 1)), ${mix})`;
        out = dsp`${out} + ${pair} * ${effGain}`;
      }
      return dsp`tanh(${out} * (1 + ${width} * cosTurns(${t})))`;
    }
  ),
};
