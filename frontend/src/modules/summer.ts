import { allocDelayRing, emitDelayRead, emitDelayWrite } from "../engine/dsp/solvers";
import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { KernelContext, ModuleNode } from "../engine/model";
import { faderSpec } from "../engine/values";
import { portStereo } from "./dspHelpers";

const pan = [-1, 1, 0, "pan"];
const audio = ["audio", "stereo"];
const sendGain = [0, 1, 0, "sendGain"];

export const sources = ["Main", "Drums"];

export interface StereoPair {
  l: number;
  r: number;
  stereo: boolean;
}

export function isSourceChannel(key: string): boolean {
  return key === "Main" || key === "Drums" || /^Inst[2-4]$/.test(key);
}

export function isExtraChannel(key: string): boolean {
  return /^In[1-9]\d*$/.test(key);
}

export function activeSources(node: { sources?: unknown; [setting: string]: unknown }): string[] {
  return Array.isArray(node.sources) && node.sources.length ? (node.sources as string[]) : sources;
}

export function sourceInstrumentIndex(key: string): number {
  if (key === "Main") return 0;
  if (/^Inst[2-4]$/.test(key)) return Number(key.slice(4)) - 1;
  return -1;
}

function registerStereoMeter(ctx: ModuleTraceContext, key: string, l: Expr, r: Expr): void {
  const { dsp } = ctx;
  ctx.registerMeter(`${key}L`, dsp`abs(${l})`);
  ctx.registerMeter(`${key}R`, dsp`abs(${r})`);
}

function traceSourceRead(
  ctx: ModuleTraceContext,
  key: string
): { l: Expr; r: Expr; isStereo: Expr } {
  const { dsp, n } = ctx;
  const instIdx = n.t === "strips" ? sourceInstrumentIndex(key) : -1;
  const hasWire = Boolean(ctx.wireSource?.(key) || ctx.connected[key]);

  let baseL: Expr;
  let baseR: Expr;
  let isStereo: Expr;
  if (instIdx >= 1 && !hasWire) {
    baseL = ctx.extShared(`host.instL${instIdx}`);
    baseR = ctx.extShared(`host.instR${instIdx}`);
    isStereo = ctx.extShared(`host.instStereo${instIdx}`);
  } else {
    const folded = ctx.foldPolyInput(key);
    baseL = folded.l;
    baseR = folded.r;
    isStereo = ctx.builder.constExpr(folded.stereo ? 1 : 0, false);
  }

  if (instIdx < 0) return { l: baseL, r: baseR, isStereo };
  const silent = ctx.extShared(`host.instSilent${instIdx}`);
  return {
    l: dsp`${silent} > 0.5 ? 0 : ${baseL}`,
    r: dsp`${silent} > 0.5 ? 0 : ${baseR}`,
    isStereo,
  };
}

function tracePannedChannel(ctx: ModuleTraceContext, key: string): { l: Expr; r: Expr } {
  const { dsp, p } = ctx;
  const src = traceSourceRead(ctx, key);
  registerStereoMeter(ctx, `in${key}`, src.l, src.r);

  const x = p[`${key}Pan`];
  const vol = p[`${key}Vol`];

  const turnsM = dsp`(${x} + 1) * 0.125`;
  const llM = dsp`${x} >= 1 ? 0 : cosTurns(${turnsM})`;
  const rrM = dsp`${x} <= -1 ? 0 : sinTurns(${turnsM})`;

  const turnsS = dsp`${x} * 0.25`;
  const cosS = dsp`cosTurns(${turnsS})`;
  const sinS = dsp`sinTurns(${turnsS})`;
  const llS = dsp`${x} <= 0 ? 1 : (${x} >= 1 ? 0 : ${cosS})`;
  const rrS = dsp`${x} >= 0 ? 1 : (${x} <= -1 ? 0 : ${cosS})`;
  const lrS = dsp`${x} > 0 ? ${sinS} : 0`;
  const rlS = dsp`${x} < 0 ? -${sinS} : 0`;

  const outLMono = dsp`${vol} * (${src.l} * ${llM})`;
  const outRMono = dsp`${vol} * (${src.r} * ${rrM})`;
  const outLStereo = dsp`${vol} * (${src.l} * ${llS} + ${src.r} * ${rlS})`;
  const outRStereo = dsp`${vol} * (${src.r} * ${rrS} + ${src.l} * ${lrS})`;

  const l = dsp`${src.isStereo} > 0.5 ? ${outLStereo} : ${outLMono}`;
  const r = dsp`${src.isStereo} > 0.5 ? ${outRStereo} : ${outRMono}`;
  ctx.registerMeter(key, dsp`max(abs(${l}), abs(${r}))`);
  return { l, r };
}

function traceStrips(ctx: ModuleTraceContext): void {
  const { dsp, n, p } = ctx;
  const zero = ctx.builder.constExpr(0, false);
  const buses = (n.channels as string[] | undefined) ?? [];
  for (const k of activeSources(n)) {
    const instIdx = sourceInstrumentIndex(k);
    const hasWire = Boolean(ctx.wireSource?.(k) || ctx.connected[k]);
    const live = hasWire || instIdx >= 1;
    if (!live) {
      ctx.setStereoOutput(`${k}Dry`, zero, zero, zero);
      for (const bus of buses) ctx.setStereoOutput(`${k}${bus}`, zero, zero, zero);
      continue;
    }
    const ch = tracePannedChannel(ctx, k);
    ctx.setStereoOutput(`${k}Dry`, ch.l, ch.r);
    for (const bus of buses) {
      const v = p[`${k}Send${bus}`];
      ctx.setStereoOutput(`${k}${bus}`, dsp`${ch.l} * ${v}`, dsp`${ch.r} * ${v}`);
    }
  }
}

function traceSummer(ctx: ModuleTraceContext): void {
  const { dsp, n } = ctx;
  let sumL: Expr = ctx.builder.constExpr(0, false);
  let sumR: Expr = ctx.builder.constExpr(0, false);
  for (const k of (n.channels as string[] | undefined) ?? []) {
    const ch = isSourceChannel(k) ? ctx.foldPolyInput(k) : tracePannedChannel(ctx, k);
    sumL = dsp`${sumL} + ${ch.l}`;
    sumR = dsp`${sumR} + ${ch.r}`;
  }
  ctx.setSpeakerSink(sumL, sumR);
}

function traceSendIn(ctx: ModuleTraceContext): void {
  const { dsp, n } = ctx;
  let sumL: Expr = ctx.builder.constExpr(0, false);
  let sumR: Expr = ctx.builder.constExpr(0, false);
  for (const k of activeSources(n)) {
    const pair = ctx.foldPolyInput(k);
    sumL = dsp`${sumL} + ${pair.l}`;
    sumR = dsp`${sumR} + ${pair.r}`;
  }
  const mono = dsp`(${sumL} + ${sumR}) * 0.5`;
  ctx.setStereoOutput("Stereo", sumL, sumR, mono);
  ctx.setOutput("Mono", mono);
  registerStereoMeter(ctx, n.id, sumL, sumR);
}

export const busTypes = {
  strips: {
    name: "Channels",
    color: "#92edc0",
    inputs: { Main: audio, Drums: audio },
    outputs: {},
    params: {},
    description: "Independent post-fader stereo sends from Instrument and Drums.",
    signature(n: ModuleNode, d: Record<string, unknown>) {
      const list = activeSources(n);
      const inputs: Record<string, string[]> = {};
      const outputs: Record<string, string> = {};
      const params: Record<string, unknown> = {};
      for (const k of list) {
        inputs[k] = audio;
        outputs[k + "Dry"] = "stereo";
        params[k + "Vol"] = faderSpec;
        params[k + "Pan"] = pan;
        for (const bus of (n.channels as string[] | undefined) || []) {
          outputs[k + bus] = "stereo";
          params[k + "Send" + bus] = sendGain;
        }
      }
      return { ...d, inputs, outputs, params };
    },
    prepare: (_ctx?: any) => () => {},
    trace: traceStrips,
  },
  summer: {
    name: "Mixer",
    color: "#92edc0",
    inputs: {},
    outputs: {},
    params: {},
    terminal: true,
    description: "Sums dry channels, returns and extra inputs into the speakers.",
    signature(n: ModuleNode, d: Record<string, unknown>) {
      const inputs: Record<string, string[]> = {};
      const params: Record<string, unknown> = {};
      for (const k of (n.channels as string[] | undefined) || []) {
        if (isSourceChannel(k)) {
          inputs[k] = ["stereo"];
          continue;
        }
        inputs[k] = audio;
        params[k + "Vol"] = faderSpec;
        params[k + "Pan"] = pan;
      }
      return { ...d, inputs, params };
    },
    prepare: (_ctx?: any) => () => {},
    trace: traceSummer,
  },
  sendin: {
    name: "Send input",
    color: "#86ccff",
    inputs: { Main: audio, Drums: audio },
    outputs: { Stereo: "stereo", Mono: "audio" },
    params: {},
    description: "Sum the feeds for a shared effect rack.",
    signature(n: KernelContext["n"], d: Record<string, unknown>) {
      const inputs = Object.fromEntries(activeSources(n).map((k) => [k, audio]));
      return { ...d, inputs };
    },
    prepare: (_ctx?: any) => () => {},
    trace: traceSendIn,
  },
  instout: {
    name: "Instrument output",
    color: "#92edc0",
    inputs: { In: audio },
    outputs: {},
    params: {},
    terminal: true,
    description: "Route an instrument rack to its mixer channel.",
    prepare: (_ctx?: any) => () => {},
    trace(ctx: ModuleTraceContext) {
      const pair = ctx.foldPolyInput("In");
      registerStereoMeter(ctx, "inMain", pair.l, pair.r);
      ctx.setSpeakerSink(pair.l, pair.r);
    },
  },
  sendout: {
    name: "Send output",
    color: "#acb3ff",
    inputs: { In: audio },
    outputs: { Out: "stereo" },
    params: {},
    description: "Return the processed sound to the mixer.",
    prepare: (_ctx?: any) => () => {},
    trace(ctx: ModuleTraceContext) {
      const c = ctx.foldPolyInput("In");
      ctx.setStereoOutput("Out", c.l, c.r);
      registerStereoMeter(ctx, ctx.n.id, c.l, c.r);
    },
  },
  kit: {
    name: "Drums",
    color: "#f8bb84",
    inputs: {},
    outputs: { Pair: "stereo", Mono: "audio" },
    params: {},
    description: "Stereo output of the modular drum kit.",
    prepare: (_ctx?: any) => () => {},
    trace(ctx: ModuleTraceContext) {
      const l = ctx.extShared("host.kitL");
      const r = ctx.extShared("host.kitR");
      const mono = ctx.dsp`(${l} + ${r}) * 0.5`;
      ctx.setStereoOutput("Pair", l, r, mono);
      ctx.setOutput("Mono", mono);
      registerStereoMeter(ctx, "kit", l, r);
    },
  },
  echo: {
    name: "Ping pong",
    color: "#acb3ff",
    inputs: { In: ["stereo"] },
    outputs: { Wet: "stereo" },
    params: {
      Time: [20, 950, 300, "ms"],
      Feedback: [0, 0.94, 0.35, "%"],
      Tone: [150, 18000, 7200, "Hz", 0, "log"],
    },
    description: "Wet stereo echoes with cross-feedback and a low-pass filter.",
    prepare: (_ctx?: any) => () => {},
    trace(ctx: ModuleTraceContext) {
      const { dsp, p, r, sr } = ctx;
      const ringL = allocDelayRing(ctx, "echoL", 1.0);
      const ringR = allocDelayRing(ctx, "echoR", 1.0);
      const bSt = ctx.state("b", 0);
      const cSt = ctx.state("c", 0);

      const lag = dsp`round((${p.Time} * ${sr}) / 1000)`;
      const l = emitDelayRead(ctx, ringL, lag, 2);
      const rightTap = emitDelayRead(ctx, ringR, lag, 2);
      const alpha = dsp`1 - exp((-${2 * Math.PI} * ${p.Tone}) / ${sr})`;

      const inPair = portStereo(ctx, r.In);
      const nextB = dsp`${bSt.read()} + ${alpha} * (${inPair.l} + ${rightTap} * ${p.Feedback} - ${bSt.read()})`;
      const nextC = dsp`${cSt.read()} + ${alpha} * (${inPair.r} + ${l} * ${p.Feedback} - ${cSt.read()})`;
      bSt.write(nextB);
      cSt.write(nextC);

      emitDelayWrite(ctx, ringL, dsp`tanh(${nextB})`);
      emitDelayWrite(ctx, ringR, dsp`tanh(${nextC})`);
      ctx.setStereoOutput("Wet", l, rightTap);
    },
  },
};
