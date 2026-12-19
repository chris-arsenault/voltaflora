import { REDUCE_EQUAL_POWER } from "../../audio/wasmAbi";
import type { KernelContext, ModuleNode, Parameter } from "../model";
import { norm } from "../values";
import { isBoundary } from "../voices";
import {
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
import { num, packetBufferLength } from "./standalonePackets";
import type {
  SinkMode,
  StandaloneFamily,
  StandaloneInputBind,
  StandaloneOutputBind,
} from "./standaloneSync";
import type {
  Expr,
  ModuleTraceContext,
  ParamExpr,
  PortExpr,
  StateBuffer,
  StatePropertyAccessor,
} from "./types";

const POLY_FOLD_MODULES = new Set(["summer", "strips", "sendin", "sendout", "instout"]);

function isPolySource(
  n: ModuleNode,
  polySrc: string | undefined,
  family: StandaloneFamily | undefined
): boolean {
  if (!isBoundary(n) && !POLY_FOLD_MODULES.has(n.t)) return false;
  if (!polySrc || !family?.poly) return false;
  if (!family.poly.has(polySrc.split(".")[0])) return false;
  return !family.poly.single?.has(polySrc);
}

function pickInputDomain(
  accepted: string[],
  cell: Record<string, unknown> | undefined,
  famOut: string | undefined
): string {
  if (famOut) return famOut;
  const contract = cell?.contract as { domain?: string } | undefined;
  if (contract?.domain) return contract.domain;
  if (cell && ("l" in cell || "r" in cell) && accepted.includes("stereo")) return "stereo";
  return accepted[0];
}

function makeInputPortExpr(
  b: ProgramBuilder,
  nId: string,
  inName: string,
  domain: string,
  isPoly: boolean
) {
  const isStereo = domain === "stereo";
  const regL = b.allocReg(isPoly);
  const regR = isStereo ? b.allocReg(isPoly) : regL;
  const attackReg = b.allocReg(isPoly);
  const periodReg = b.allocReg(isPoly);
  const pktLen = packetBufferLength(domain);
  const packetSlot =
    pktLen > 0 ? b.allocStateBuffer(nId, `__in_pkt:${inName}`, false, pktLen).slot : -1;
  if (isStereo) {
    let port!: PortExpr;
    b.beginSampleSegment(isPoly, () => {
      port = makeStereoPort(b, isPoly, b.makeExpr(isPoly, regL), b.makeExpr(isPoly, regR));
    });
    return { port, regL, regR, attackReg, periodReg, packetSlot };
  }
  const port = b.makeExpr(isPoly, regL, undefined, {
    attack: b.makeExpr(isPoly, attackReg),
    period: b.makeExpr(isPoly, periodReg),
    ...(packetSlot >= 0 ? { packetSlot } : {}),
  });
  return { port, regL, regR, attackReg, periodReg, packetSlot };
}

function resolveFamilyOutput(
  polySrc: string | undefined,
  family: StandaloneFamily | undefined
): string | undefined {
  return polySrc && family?.outputs ? family.outputs[polySrc] : undefined;
}

export function buildStandaloneInputs(
  b: ProgramBuilder,
  n: ModuleNode,
  sig: { inputs: Record<string, string[]>; defaults?: Record<string, number> },
  rawCtx: KernelContext,
  family?: StandaloneFamily
) {
  const inputBinds: StandaloneInputBind[] = [];
  const inputs: Record<string, PortExpr> = {};
  const connected: Record<string, boolean> = {};
  const upstreamDomains: Record<string, string> = {};
  const rMap = (rawCtx.r ?? {}) as Record<string, Record<string, unknown> | undefined>;

  for (const [inName, accepted] of Object.entries(sig.inputs)) {
    const cell = rMap[inName];
    const polySrc = family?.inputs?.get(`${n.id}.${inName}`);
    const isPoly = isPolySource(n, polySrc, family);
    const domain = pickInputDomain(accepted, cell, resolveFamilyOutput(polySrc, family));
    connected[inName] = Boolean(polySrc ?? cell?.contract);
    upstreamDomains[inName] = domain;

    const built = makeInputPortExpr(b, n.id, inName, domain, isPoly);
    inputs[inName] = built.port;
    inputBinds.push({
      name: inName,
      domain,
      poly: isPoly,
      stereo: domain === "stereo",
      fallback: num(sig.defaults?.[inName]),
      regL: built.regL,
      regR: built.regR,
      attackReg: built.attackReg,
      periodReg: built.periodReg,
      packetSlot: built.packetSlot,
      polySrcKey: polySrc,
    });
  }
  return { inputBinds, inputs, connected, upstreamDomains };
}

function extractOptionalLaneZero(b: ProgramBuilder, expr: Expr | undefined): Expr | undefined {
  if (!expr) return undefined;
  return expr.poly ? b.emitExtractLane(expr, 0) : expr;
}

function flattenPolyOutputPort(b: ProgramBuilder, port: PortExpr): PortExpr {
  if (!port.poly) return port;
  const atk = port.kind === "expr" ? extractOptionalLaneZero(b, port.attack) : undefined;
  const per = port.kind === "expr" ? extractOptionalLaneZero(b, port.period) : undefined;
  return b.withMeta(b.emitExtractLane(exprScalar(port), 0), {
    attack: atk,
    period: per,
    packetSlot: port.kind === "expr" ? port.packetSlot : undefined,
    selectedSlot: port.kind === "expr" ? port.selectedSlot : undefined,
  });
}

function makeMonoOutputBind(
  outName: string,
  outDom: string,
  port: Exclude<PortExpr, { kind: "stereo" }>
): StandaloneOutputBind {
  const isExpr = !port.isParam;
  return {
    name: outName,
    domain: outDom,
    stereo: false,
    regV: port.reg,
    regL: port.reg,
    regR: port.reg,
    attackReg: isExpr && port.attack ? port.attack.reg : -1,
    periodReg: isExpr && port.period ? port.period.reg : -1,
    packetSlot: isExpr ? (port.packetSlot ?? -1) : -1,
    selectedSlot: isExpr ? (port.selectedSlot ?? -1) : -1,
  };
}

export function collectStandaloneOutputs(
  b: ProgramBuilder,
  outDomains: Record<string, string>,
  nodeOutputs: Map<string, PortExpr>
): StandaloneOutputBind[] {
  const outBinds: StandaloneOutputBind[] = [];
  for (const [outName, outDom] of Object.entries(outDomains)) {
    const rawPort = nodeOutputs.get(outName) ?? makeZeroPort(b, outDom, false, 0);
    const port = flattenPolyOutputPort(b, rawPort);
    if (port.kind === "stereo") {
      outBinds.push({
        name: outName,
        domain: outDom,
        stereo: true,
        regV: port.mono.reg,
        regL: port.l.reg,
        regR: port.r.reg,
        attackReg: -1,
        periodReg: -1,
        packetSlot: -1,
        selectedSlot: -1,
      });
    } else {
      outBinds.push(makeMonoOutputBind(outName, outDom, port));
    }
  }
  return outBinds;
}

export function buildStandaloneParams(
  b: ProgramBuilder,
  nId: string,
  sigParams: Record<string, Parameter>,
  rawParams?: Record<string, number>
) {
  const paramSpecs: Array<[string, Parameter, number, number]> = [];
  const params: Record<string, ParamExpr> = {};
  const pMap = rawParams ?? {};
  for (const [pKey, pSpec] of Object.entries(sigParams)) {
    const pe = b.defineParameter(`${nId}.${pKey}`, pSpec, norm(pSpec, num(pMap[pKey], pSpec[2])));
    params[pKey] = pe;
    paramSpecs.push([pKey, pSpec, pe.paramSlot, pe.reg]);
  }
  return { paramSpecs, params };
}

function makeStandaloneStateMethods(b: ProgramBuilder, n: ModuleNode) {
  return {
    state: (tag: string, initial: number | ArrayLike<number> = 0, bindProp: string | null = tag) =>
      b.allocStateVar(n.id, tag, false, initial, bindProp),
    sharedState: (
      tag: string,
      initial: number | ArrayLike<number> = 0,
      bindProp: string | null = tag
    ) => b.allocStateVar(n.id, tag, false, initial, bindProp),
    stateBuffer: (tag: string, len: number, init?: ArrayLike<number>) =>
      b.allocStateBuffer(n.id, tag, false, len, init),
    liveTable: (tag: string, init: ArrayLike<number>) => {
      const buf = b.allocStateBuffer(n.id, `tbl:${tag}`, false, init.length, init);
      b.liveTables.set(`${n.id}:${tag}`, buf.slot);
      return buf;
    },
    bindState: (
      prop: string,
      target: { slot: number; poly: boolean; perLaneLen: number },
      accessor?: StatePropertyAccessor
    ) => b.bindStateProperty(n.id, prop, target, accessor),
    bindNetwork: (buf: StateBuffer) =>
      b.networkBindings.push({
        nodeId: n.id,
        slot: buf.slot,
        poly: false,
        perLaneLen: buf.perLaneLen,
      }),
  };
}

export interface StandaloneCtxArgs {
  b: ProgramBuilder;
  n: ModuleNode;
  sr: number;
  activeLanes: number;
  unison: number;
  hasSpeaker: boolean;
  family?: StandaloneFamily;
  inputs: Record<string, PortExpr>;
  connected: Record<string, boolean>;
  upstreamDomains: Record<string, string>;
  params: Record<string, ParamExpr>;
  nodeOutputs: Map<string, PortExpr>;
  commits: Array<() => void>;
  sinks: { l: Expr | null; r: Expr | null; mode: SinkMode };
  allocExt: (k: string, poly: boolean) => Expr;
}

function makeStandaloneSinkMethods(
  b: ProgramBuilder,
  dsp: ReturnType<typeof createDspTag>,
  sinks: { l: Expr | null; r: Expr | null; mode: SinkMode }
) {
  return {
    addSink: (l: number | Expr, r: number | Expr) => {
      const el = b.coerceArg(l, false);
      const er = b.coerceArg(r, false);
      sinks.l = sinks.l ? dsp`${sinks.l} + ${el}` : el;
      sinks.r = sinks.r ? dsp`${sinks.r} + ${er}` : er;
      sinks.mode = 1;
    },
    setSpeakerSink: (l: number | Expr, r: number | Expr) => {
      sinks.l = b.coerceArg(l, false);
      sinks.r = b.coerceArg(r, false);
      sinks.mode = 2;
    },
  };
}

export function makeStandaloneTraceCtx(a: StandaloneCtxArgs): ModuleTraceContext {
  const { b, n, sr, inputs, upstreamDomains, nodeOutputs, commits, sinks, allocExt } = a;
  const dsp = createDspTag(b);
  return {
    builder: b,
    n,
    sr,
    poly: false,
    activeLanes: a.activeLanes,
    unison: a.unison,
    hasSpeaker: a.hasSpeaker,
    dsp,
    p: a.params,
    r: inputs,
    connected: a.connected,
    upstreamDomains,
    wireSource: (port) => a.family?.inputs?.get(`${n.id}.${port}`),
    ...makeStandaloneStateMethods(b, n),
    ...makeStandaloneSinkMethods(b, dsp, sinks),
    setOutput: (port, val, meta) =>
      nodeOutputs.set(port, b.withMeta(b.coerceArg(val, false), meta)),
    setStereoOutput: (port, l, r, mono, explicit = true) =>
      nodeOutputs.set(
        port,
        makeStereoPort(
          b,
          false,
          b.coerceArg(l, false),
          b.coerceArg(r, false),
          mono !== undefined ? b.coerceArg(mono, false) : undefined,
          explicit
        )
      ),
    registerMeter: (key, expr) => registerDecayingMeter(b, key, expr),
    onBeforeBlock: (hook) => b.blockHooks.push(hook),
    commit: (fn) => commits.push(fn),
    analog: (isFilter) => b.defineAnalogControls(n.id, n.analog, isFilter),
    tick16: (guards, compute) => b.beginTick16Segment(false, guards, compute),
    voiceIndex: () => b.emitVoiceIndex(),
    unisonLeft: () => b.constExpr(1, false),
    unisonRight: () => b.constExpr(1, false),
    unisonSeed: () => b.constExpr(0, false),
    foldPolyInput: (port) =>
      foldPolyPortToStereo(
        b,
        inputs[port],
        upstreamDomains[port] ?? "audio",
        a.unison,
        () => allocExt("note.__left", true),
        () => allocExt("note.__right", true)
      ),
    inputAttack: (port) => extractAttackExpr(b, inputs[port], false),
    inputPeriod: (port) => extractPeriodExpr(b, inputs[port], false),
    inputPacketSlot: (port, fallbackLen) => {
      const inp = inputs[port];
      if (inp && inp.kind === "expr" && inp.packetSlot !== undefined) return inp.packetSlot;
      return b.allocStateBuffer(n.id, `__fallback:${port}`, false, fallbackLen).slot;
    },
    extShared: (k) => allocExt(k, false),
    extVoice: (k) => allocExt(k, true),
    transportSlot: () => b.getTransportSlot(),
    allocConvolver: (tag = "ir") => b.allocConvolver(n.id, tag, false),
    reduceVoices: (expr, method = REDUCE_EQUAL_POWER) => b.emitReduceVoices(expr, method),
  };
}
