import type { ModuleDefinition, ModuleNode, Patch } from "../model";
import { isBoundary } from "../voices";
import {
  buildPitchedPhaseInit,
  exprScalar,
  extractAttackExpr,
  extractPeriodExpr,
  foldPolyPortToStereo,
  makeStereoPort,
  makeZeroPort,
  registerDecayingMeter,
} from "./compilerHelpers";
import { createDspTag } from "./expr";
import type { ProgramBuilder } from "./program";
import type { Expr, ModuleTraceContext, ParamExpr, PortExpr, TracedModuleFn } from "./types";

const POLY_FOLD_MODULES = new Set([
  "summer",
  "strips",
  "sendin",
  "sendout",
  "instout",
  "scope",
  "buffer",
  "spectrum",
  "band",
]);

function splatSharedPortToPoly(b: ProgramBuilder, raw: PortExpr): PortExpr {
  if (raw.kind === "stereo") {
    return makeStereoPort(
      b,
      true,
      b.splatToPoly(raw.l),
      b.splatToPoly(raw.r),
      b.splatToPoly(raw.mono),
      raw.explicitStereo
    );
  }
  const splatted = b.splatToPoly(raw);
  const attack = raw.attack ? b.splatToPoly(raw.attack) : undefined;
  const period = raw.period ? b.splatToPoly(raw.period) : undefined;
  return b.makeExpr(true, splatted.reg, undefined, {
    attack,
    period,
    packetSlot: raw.packetSlot,
    selectedSlot: raw.selectedSlot,
  });
}

function gatePolyTailByActive(env: GraphBuildEnv, raw: PortExpr, domain: string): PortExpr {
  if (!raw.poly || (domain !== "audio" && domain !== "stereo")) return raw;
  let gated!: PortExpr;
  env.b.beginSampleSegment(true, () => {
    const dsp = createDspTag(env.b);
    const act = env.getExtVoice("note.__active");
    if (raw.kind === "stereo") {
      gated = makeStereoPort(
        env.b,
        true,
        dsp`${raw.l} * ${act}`,
        dsp`${raw.r} * ${act}`,
        dsp`${raw.mono} * ${act}`,
        raw.explicitStereo
      );
    } else {
      gated = dsp`${raw} * ${act}`;
    }
  });
  return gated;
}

function adaptInputScope(
  env: GraphBuildEnv,
  n: ModuleNode,
  raw: PortExpr,
  domain: string,
  segPoly: boolean
): PortExpr {
  if (segPoly && !raw.poly) return splatSharedPortToPoly(env.b, raw);
  const src = !segPoly && raw.poly ? gatePolyTailByActive(env, raw, domain) : raw;
  const allowPoly = isBoundary(n) || POLY_FOLD_MODULES.has(n.t);
  if (!segPoly && src.poly && !allowPoly) return env.b.emitExtractLane(exprScalar(src), 0);
  return src;
}

export function resolveSingleInput(
  env: GraphBuildEnv,
  n: ModuleNode,
  destKey: string,
  defaultDomain: string,
  fallback: number,
  segPoly: boolean
): { port: PortExpr; domain: string } {
  const srcKey = env.wireMap.get(destKey);
  const cell = srcKey ? env.cells.get(srcKey) : undefined;
  if (!srcKey || !cell) {
    return { port: makeZeroPort(env.b, defaultDomain, segPoly, fallback), domain: defaultDomain };
  }
  const fbExpr = env.delayedSet.has(`${srcKey}->${destKey}`) ? env.latched.get(srcKey) : undefined;
  if (fbExpr) {
    const fb = env.b.coerceArg(fbExpr, segPoly);
    const port = cell.domain === "stereo" ? makeStereoPort(env.b, segPoly, fb, fb) : fb;
    return { port, domain: cell.domain };
  }
  const raw = cell.expr ?? makeZeroPort(env.b, cell.domain, cell.poly, fallback);
  return { port: adaptInputScope(env, n, raw, cell.domain, segPoly), domain: cell.domain };
}

export interface TracedRegistryEntry {
  readonly def: ModuleDefinition;
  readonly trace: TracedModuleFn;
}

export interface WireCell {
  domain: string;
  poly: boolean;
  expr?: PortExpr;
  fbLatch?: ReturnType<ProgramBuilder["allocStateVar"]>;
}

export interface SinkAccumulator {
  polyL: Expr | null;
  polyR: Expr | null;
  sharedL: Expr | null;
  sharedR: Expr | null;
  speakerL: Expr | null;
  speakerR: Expr | null;
}

export interface GraphBuildEnv {
  b: ProgramBuilder;
  g: Patch;
  unison: number;
  phaseSpread: number;
  hasSpeaker: boolean;
  registry: Readonly<Record<string, TracedRegistryEntry>>;
  wireMap: Map<string, string>;
  delayedSet: Set<string>;
  feedbackSources: Set<string>;
  cells: Map<string, WireCell>;
  modIndices: number[];
  sinks: SinkAccumulator;
  latched: Map<string, Expr>;
  commits: Array<{ poly: boolean; fn: () => void }>;
  getExtShared(key: string): Expr;
  getExtVoice(key: string): Expr;
}

function appendToSink(
  b: ProgramBuilder,
  sinks: SinkAccumulator,
  poly: boolean,
  l: Expr,
  r: Expr
): void {
  const dsp = createDspTag(b);
  if (poly) {
    sinks.polyL = sinks.polyL ? dsp`${sinks.polyL} + ${l}` : l;
    sinks.polyR = sinks.polyR ? dsp`${sinks.polyR} + ${r}` : r;
    return;
  }
  sinks.sharedL = sinks.sharedL ? dsp`${sinks.sharedL} + ${l}` : l;
  sinks.sharedR = sinks.sharedR ? dsp`${sinks.sharedR} + ${r}` : r;
}

export interface NodeContextArgs {
  env: GraphBuildEnv;
  n: ModuleNode;
  def: ModuleDefinition;
  segPoly: boolean;
  inputs: Record<string, PortExpr>;
  connected: Record<string, boolean>;
  upstreamDomains: Record<string, string>;
  params: Record<string, ParamExpr>;
  nodeOutputs: Map<string, PortExpr>;
}

function makeContextStateMethods(
  env: GraphBuildEnv,
  n: ModuleNode,
  pitched: boolean,
  segPoly: boolean
) {
  const { b } = env;
  return {
    state: (
      tag: string,
      initial: number | ArrayLike<number> = 0,
      bindProp: string | null = tag
    ) => {
      const initVal =
        segPoly && pitched && tag === "a" && initial === 0
          ? buildPitchedPhaseInit(b.activeLanes, env.unison, env.phaseSpread, 0)
          : initial;
      return b.allocStateVar(n.id, tag, segPoly, initVal, bindProp);
    },
    sharedState: (
      tag: string,
      initial: number | ArrayLike<number> = 0,
      bindProp: string | null = tag
    ) => b.allocStateVar(n.id, tag, false, initial, bindProp),
    stateBuffer: (tag: string, len: number, init?: ArrayLike<number>, forceShared = false) =>
      b.allocStateBuffer(n.id, tag, forceShared ? false : segPoly, len, init),
    liveTable: (tag: string, initial: ArrayLike<number>) => {
      const buf = b.allocStateBuffer(n.id, `tbl:${tag}`, false, initial.length, initial);
      b.liveTables.set(`${n.id}:${tag}`, buf.slot);
      return buf;
    },
    bindState: (
      prop: string,
      target: { slot: number; poly: boolean; perLaneLen: number },
      view: import("./stateViews").StateView
    ) => b.bindStateProperty(n.id, prop, target, view),
    bindNetwork: (buf: import("./types").StateBuffer) =>
      b.networkBindings.push({
        nodeId: n.id,
        slot: buf.slot,
        poly: buf.poly,
        perLaneLen: buf.perLaneLen,
      }),
  };
}

function makeContextSinkMethods(
  env: GraphBuildEnv,
  n: ModuleNode,
  segPoly: boolean,
  nodeOutputs: Map<string, PortExpr>
) {
  const { b } = env;
  return {
    setOutput: (
      port: string,
      val: import("./types").DspArg,
      meta?: import("./types").PortOutputMeta
    ) => {
      const wantPoly = env.cells.get(`${n.id}.${port}`)?.poly ?? segPoly;
      b.beginSampleSegment(wantPoly, () => {
        nodeOutputs.set(port, b.withMeta(b.coerceArg(val, wantPoly), meta));
      });
    },
    setStereoOutput: (
      port: string,
      left: import("./types").DspArg,
      right: import("./types").DspArg,
      mono?: import("./types").DspArg,
      explicit = true
    ) =>
      nodeOutputs.set(
        port,
        makeStereoPort(
          b,
          segPoly,
          b.coerceArg(left, segPoly),
          b.coerceArg(right, segPoly),
          mono !== undefined ? b.coerceArg(mono, segPoly) : undefined,
          explicit
        )
      ),
    addSink: (left: import("./types").DspArg, right: import("./types").DspArg) =>
      appendToSink(b, env.sinks, segPoly, b.coerceArg(left, segPoly), b.coerceArg(right, segPoly)),
    setSpeakerSink: (left: import("./types").DspArg, right: import("./types").DspArg) =>
      b.beginSampleSegment(false, () => {
        const lExpr = b.coerceArg(left, false);
        const rExpr = b.coerceArg(right, false);
        if (env.hasSpeaker) {
          env.sinks.speakerL = lExpr;
          env.sinks.speakerR = rExpr;
        } else {
          env.sinks.sharedL = lExpr;
          env.sinks.sharedR = rExpr;
        }
      }),
    registerMeter: (key: string, expr: import("./types").DspArg) =>
      registerDecayingMeter(b, key, expr),
  };
}

export function buildModuleTraceContext(args: NodeContextArgs): ModuleTraceContext {
  const { env, n, def, segPoly, inputs, connected, upstreamDomains, params, nodeOutputs } = args;
  const { b } = env;
  return {
    builder: b,
    n,
    sr: b.sr,
    poly: segPoly,
    activeLanes: b.activeLanes,
    unison: env.unison,
    hasSpeaker: env.hasSpeaker,
    dsp: createDspTag(b),
    p: params,
    r: inputs,
    connected,
    upstreamDomains,
    wireSource: (port) => env.wireMap.get(`${n.id}.${port}`),
    ...makeContextStateMethods(env, n, Boolean(def.pitched), segPoly),
    ...makeContextSinkMethods(env, n, segPoly, nodeOutputs),
    onBeforeBlock: (task) => b.blockTasks.push(task),
    commit: (fn) => env.commits.push({ poly: segPoly, fn }),
    analog: (isFilter) => b.defineAnalogControls(n.id, n.analog, isFilter),
    tick16: (guards, compute) => b.beginTick16Segment(segPoly, guards, compute),
    voiceIndex: () => b.emitVoiceIndex(),
    unisonLeft: () => (segPoly ? env.getExtVoice("note.__left") : b.constExpr(1, false)),
    unisonRight: () => (segPoly ? env.getExtVoice("note.__right") : b.constExpr(1, false)),
    unisonSeed: () => (segPoly ? env.getExtVoice("note.__seed") : b.constExpr(0, false)),
    foldPolyInput: (port) =>
      foldPolyPortToStereo(
        b,
        inputs[port],
        upstreamDomains[port] ?? "audio",
        env.unison,
        () => env.getExtVoice("note.__left"),
        () => env.getExtVoice("note.__right")
      ),
    inputAttack: (port) => extractAttackExpr(b, inputs[port], segPoly),
    inputPeriod: (port) => extractPeriodExpr(b, inputs[port], segPoly),
    inputPacketSlot: (port, fallbackLen) => {
      const inp = inputs[port];
      if (inp && inp.kind === "expr" && inp.packetSlot !== undefined) return inp.packetSlot;
      return b.allocStateBuffer(n.id, `__fallback_pkt:${port}`, false, fallbackLen).slot;
    },
    extShared: (key) => env.getExtShared(key),
    extVoice: (key) => env.getExtVoice(key),
    transportSlot: () => b.getTransportSlot(),
    allocConvolver: (tag = "ir", forceShared = false) =>
      b.allocConvolver(n.id, tag, forceShared ? false : segPoly),
    reduceVoices: (expr, method) => b.emitReduceVoices(expr, method),
  };
}
