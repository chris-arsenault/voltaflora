import type { KernelContext, ModuleDefinition } from "../engine/model";
import { clamp } from "../engine/values";
import { divisions, secondsFor } from "./stereoFx";
import {
  TAU,
  type FxPlotContext,
  createBiquad,
  makeDelayLine,
  makeStereoFx,
  readDelayLinear,
  runBiquad,
  setBiquadLowpass,
} from "./fxShared";

const GATE = ["trigger", "gate"];

function divisionParam(label: string): [number, number, number, string, number] {
  return [0, divisions.length - 1, divisions.findIndex((d) => d.label === label), "division", 1];
}

function buildBitcrush(ctx: KernelContext, wet: { l: number; r: number }) {
  const { p, sr } = ctx;
  const lpL = createBiquad();
  const lpR = createBiquad();
  let lastTone = -1;
  let accum = 0;
  let heldL = 0;
  let heldR = 0;
  let rng = 0x517cc1b7;

  return (l: number, r: number) => {
    if (p.Tone !== lastTone) {
      lastTone = p.Tone;
      setBiquadLowpass(lpL, 600 * 30 ** p.Tone, 0.72, sr);
      setBiquadLowpass(lpR, 600 * 30 ** p.Tone, 0.72, sr);
    }
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    const jitter = 1 + p.Jitter * 0.45 * ((rng >>> 0) / 2147483648 - 1);
    const step = Math.min(1, Math.max(200, p.Rate * jitter) / sr);
    accum += step;
    if (accum >= 1) {
      accum -= Math.floor(accum);
      const levels = 2 ** Math.max(1, p.Bits - 1);
      heldL = Math.round(clamp(l, -1, 1) * levels) / levels;
      heldR = Math.round(clamp(r, -1, 1) * levels) / levels;
    }
    wet.l = runBiquad(lpL, heldL);
    wet.r = runBiquad(lpR, heldR);
  };
}

function bitcrushPlot({ p, c, h, line }: FxPlotContext): void {
  const steps = Math.max(2, Math.round(2 ** Math.min(6, p.Bits - 1)));
  line(
    (x: number) => {
      const raw = Math.sin(x * TAU * 1.5);
      const q = Math.round(raw * steps) / steps;
      return 0.5 - 0.36 * q;
    },
    "#ff94b8",
    1.7
  );
  c.font = "11px monospace";
  c.fillStyle = "#ffd1e1";
  c.fillText(`${p.Bits.toFixed(1)} bit  ${Math.round(p.Rate)} Hz`, 9, h - 7);
}

function stutterSliceEnv(readOff: number, gateLen: number): number {
  if (readOff >= gateLen) return 0;
  const fade = Math.min(48, gateLen * 0.2);
  if (readOff < fade) return readOff / fade;
  if (readOff > gateLen - fade) return (gateLen - readOff) / fade;
  return 1;
}

function buildStutter(ctx: KernelContext, wet: { l: number; r: number }) {
  const { r: inputs, p, s, sr, host } = ctx;
  const maxSec = secondsFor(divisions.length - 1, 35) + 0.05;
  const bufL = makeDelayLine(sr, maxSec);
  const bufR = makeDelayLine(sr, maxSec);
  const lpL = createBiquad();
  const lpR = createBiquad();
  const st = {
    writePos: 0,
    recorded: 0,
    freezeStart: 0,
    readOff: 0,
    repeats: 0,
    frozen: false,
    lastCut: -1,
  };

  function updateDamp(damp: number): void {
    const cut = clamp(16000 * (1 - 0.72 * damp) ** Math.min(8, st.repeats), 350, sr * 0.44);
    if (Math.abs(cut - st.lastCut) <= 40) return;
    st.lastCut = cut;
    setBiquadLowpass(lpL, cut, 0.72, sr);
    setBiquadLowpass(lpR, cut, 0.72, sr);
  }

  function updateFreezeState(trig: boolean, slice: number): void {
    if (!trig) {
      st.frozen = false;
      return;
    }
    if (!st.frozen && st.recorded >= slice) {
      st.frozen = true;
      st.freezeStart = (st.writePos - slice + bufL.length) % bufL.length;
      st.readOff = 0;
      st.repeats = 0;
    }
  }

  return (l: number, r: number) => {
    const trig = p.Hold > 0.5 || Boolean(inputs.Freeze?.v);
    const slice = clamp(
      Math.round(sr * secondsFor(p.Division, host?.g?.bpm || 120)),
      64,
      bufL.length - 8
    );
    updateFreezeState(trig, slice);
    s.frozen = st.frozen;
    if (!st.frozen) {
      bufL[st.writePos] = l;
      bufR[st.writePos] = r;
      st.writePos = (st.writePos + 1) % bufL.length;
      st.recorded = Math.min(bufL.length, st.recorded + 1);
      wet.l = l;
      wet.r = r;
      return;
    }
    const env = stutterSliceEnv(st.readOff, Math.max(32, slice * p.Gate));
    updateDamp(p.Damp);
    const readPos = (st.freezeStart + (st.readOff % slice)) % bufL.length;
    wet.l = runBiquad(lpL, readDelayLinear(bufL, readPos, 0) * env);
    wet.r = runBiquad(lpR, readDelayLinear(bufR, readPos, 0) * env);
    st.readOff += 2 ** (p.Pitch / 12);
    if (st.readOff >= slice) {
      st.readOff -= slice;
      st.repeats++;
    }
  };
}

function stutterPlot({ p, c, w, h, live, bpm }: FxPlotContext): void {
  const div = divisions[p.Division] ?? divisions[5];
  const ms = Math.round(secondsFor(p.Division, bpm || 120) * 1000);
  const frozen = Boolean(live?.frozen);
  for (let i = 0; i < 8; i++) {
    const amp = (1 - p.Damp * 0.65) ** (i * 0.5);
    c.fillStyle = frozen ? "#ffd478" : "#8ce8ff";
    const x = 10 + (i * (w - 20)) / 8;
    const barW = ((w - 20) / 8) * p.Gate - 2;
    const barH = h * 0.52 * amp;
    c.fillRect(x, h * 0.74 - barH, Math.max(2, barW), barH);
  }
  c.font = "11px monospace";
  c.fillStyle = frozen ? "#fff0c2" : "#d4f6ff";
  c.fillText(`${div.label}  ${ms} ms${frozen ? "  FROZEN" : ""}`, 9, h - 7);
}

export function prepareTranceGate(
  ctx: KernelContext,
  stepClock: (
    ctx: KernelContext
  ) => () => { index: number; phase: number; active: boolean; level: number }
): () => void {
  const { r, o, p, sr } = ctx;
  const stereo = r.In.contract?.domain === "stereo";
  const input = r.In;
  const out = o.Out;
  const monoOut = o.Mono;
  const idxOut = o.Index;
  const tickStep = stepClock(ctx);
  let env = 0;

  return () => {
    const st = tickStep();
    idxOut.v = st.index;
    const open = st.active && st.phase < p.Width;
    const target = open ? st.level : 0;
    const alpha =
      target > env
        ? 1 - Math.exp(-1 / Math.max(1, sr * p.Attack * 0.001))
        : 1 - Math.exp(-1 / Math.max(1, sr * p.Release * 0.001));
    env += (target - env) * alpha;

    const l = stereo ? (input.l ?? 0) : input.v;
    const right = stereo ? (input.r ?? 0) : input.v;
    const panSide = (st.index & 1) === 0 ? 1 : -1;
    const wetL = l * env * (1 + panSide * p.Bounce * 0.45);
    const wetR = right * env * (1 - panSide * p.Bounce * 0.45);
    out.l = l + (wetL - l) * p.Mix;
    out.r = right + (wetR - right) * p.Mix;
    out.v = (out.l + out.r) * 0.5;
    if (monoOut) monoOut.v = out.v;
  };
}

export const digitalFxModules: Record<string, ModuleDefinition> = {
  bitcrush: makeStereoFx({
    name: "Bitcrusher",
    color: "#ff94b8",
    description:
      "Digital bit-depth quantization and sample-rate decimation with clock jitter and post-crush low-pass tone.",
    params: {
      Bits: [1, 16, 6, ""],
      Rate: [200, 44100, 6400, "Hz", 0, "log"],
      Jitter: [0, 1, 0.1, "%"],
      Tone: [0, 1, 0.8, "%"],
      Mix: [0, 1, 0.75, "%"],
    },
    withMonoOut: true,
    tailGap: 0.01,
    render: bitcrushPlot,
    build: buildBitcrush,
  }),
  stutter: makeStereoFx({
    name: "Beat Repeat",
    color: "#8ce8ff",
    description:
      "Tempo-synced buffer stutter and freeze looper. Enable Hold or gate Freeze to loop the latest beat slice with pitch shift and filter decay.",
    extraInputs: { Freeze: GATE },
    params: {
      Division: divisionParam("1/16"),
      Hold: [0, 1, 0, "switch", 1],
      Gate: [0.1, 1, 0.78, "%"],
      Pitch: [-12, 12, 0, "st", 1],
      Damp: [0, 1, 0.2, "%"],
      Mix: [0, 1, 1, "%"],
    },
    withMonoOut: true,
    tailGap: 0.05,
    render: stutterPlot,
    build: buildStutter,
  }),
};
