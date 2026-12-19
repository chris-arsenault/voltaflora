import { getSlabGeneration, syncSlabsToKernel } from "../../audio/slabRegistry";
import { DspKernelHandle } from "../../audio/wasmInstance";
import type { KernelContext, ModuleDefinition, ModuleNode, Parameter } from "../model";
import { norm } from "../values";
import { signature } from "../voices";
import { runWithLocalUnison } from "./compilerHelpers";
import { ProgramBuilder } from "./program";
import { bindMetersObject, bindNodeStateObject } from "./runtime";
import { num } from "./standalonePackets";
import {
  buildStandaloneInputs,
  buildStandaloneParams,
  collectStandaloneOutputs,
  makeStandaloneTraceCtx,
} from "./standalonePorts";
import {
  type FallbackTransportState,
  type SinkMode,
  syncHostAndTransport,
  syncStandaloneInputs,
  writeBackOutputs,
  type StandaloneFamily,
  type StandaloneInputBind,
  type StandaloneOutputBind,
} from "./standaloneSync";
import type { CompiledProgramTape, Expr, PortExpr, TracedModuleFn } from "./types";

function syncStepParams(
  kernel: DspKernelHandle,
  paramSpecs: ReadonlyArray<[string, Parameter, number, number]>,
  lastParams: Float64Array,
  rawParams: Record<string, unknown> | undefined
): void {
  const s1 = kernel.regsS1View();
  for (let idx = 0; idx < paramSpecs.length; idx++) {
    const [pKey, pSpec, slot, outReg] = paramSpecs[idx];
    const actualVal = num(rawParams?.[pKey], pSpec[2]);
    if (actualVal !== lastParams[idx]) {
      lastParams[idx] = actualVal;
      kernel.setParam(slot, norm(pSpec, actualVal));
      s1[outReg] = actualVal;
    }
  }
}

function syncStepCurve(
  kernel: DspKernelHandle,
  curveSlot: number | undefined,
  curve: unknown
): void {
  if (curveSlot === undefined || !Array.isArray(curve)) return;
  const view = kernel.stateSlotView(curveSlot);
  const count = Math.min(view.length, curve.length);
  for (let i = 0; i < count; i++) view[i] = curve[i];
}

function hasSignalPrefix(tape: CompiledProgramTape, prefix: string): boolean {
  for (const key of tape.signalRegs.keys()) {
    if (key.startsWith(prefix)) return true;
  }
  return false;
}

const EMPTY_HOST: Record<string, unknown> = {};

function stepStandaloneHooks(
  kernel: DspKernelHandle,
  hooks: CompiledProgramTape["blockHooks"],
  sr: number
): void {
  for (let i = 0; i < hooks.length; i++) hooks[i]({ kernel, sr, frames: 1 });
}

function makeStepClosure(
  kernel: DspKernelHandle,
  tape: CompiledProgramTape,
  n: ModuleNode,
  sr: number,
  rawCtx: KernelContext,
  family: StandaloneFamily | undefined,
  activeLanes: number,
  paramSpecs: ReadonlyArray<[string, Parameter, number, number]>,
  inputBinds: readonly StandaloneInputBind[],
  outBinds: readonly StandaloneOutputBind[],
  sinkMode: SinkMode,
  instoutStereo: boolean
): () => void {
  const curveSlot = tape.liveTables.get(`${n.id}:curve`);
  const lastParams = new Float64Array(paramSpecs.length).fill(Number.NaN);
  const fallbackTransport: FallbackTransportState = { turn: 0, loop: 0, phase: 0 };
  const instFam = n.t === "instout" ? family : undefined;
  const hasHostRegs = hasSignalPrefix(tape, "host.");
  const needHostSync = hasHostRegs || tape.transportSlot >= 0;
  const hasNotePoly = tape.numV4 > 0 && hasSignalPrefix(tape, "note.");
  const hooks = tape.blockHooks;
  let curLanes = 0;
  let lastSlabGen = -1;
  return () => {
    const liveLanes = family ? Math.max(1, num(family.size, activeLanes)) : 1;
    if (liveLanes !== curLanes) {
      curLanes = liveLanes;
      kernel.setActiveLanes(liveLanes, 0);
    }
    syncStepParams(kernel, paramSpecs, lastParams, rawCtx.p as Record<string, unknown> | undefined);
    if (hooks.length > 0) stepStandaloneHooks(kernel, hooks, sr);
    const curSlabGen = getSlabGeneration();
    if (curSlabGen !== lastSlabGen) {
      lastSlabGen = curSlabGen;
      syncSlabsToKernel(kernel);
    }
    if (needHostSync) {
      const hostObj = (rawCtx.host ?? EMPTY_HOST) as Record<string, unknown>;
      syncHostAndTransport(kernel, tape, hostObj, family, sr, fallbackTransport, hasHostRegs);
    }
    syncStandaloneInputs(kernel, tape, rawCtx, inputBinds, family, curLanes, hasNotePoly);
    if (curveSlot !== undefined) syncStepCurve(kernel, curveSlot, n.curve);
    kernel.stepFrames(1);
    writeBackOutputs(kernel, rawCtx, outBinds, sinkMode, instFam, instoutStereo);
  };
}

function normalizeStandaloneNode(typeName: string, rawNode?: Partial<ModuleNode>): ModuleNode {
  const base = rawNode ?? {};
  return Object.assign({ id: typeName, t: typeName, scope: "auto", p: {} }, base, {
    t: base.t ?? typeName,
    id: base.id ?? typeName,
    scope: base.scope ?? "auto",
  });
}

function resolveStandaloneLanes(
  rawHost: unknown,
  family: StandaloneFamily | undefined
): { unison: number; activeLanes: number } {
  const hostG = (
    rawHost as
      { g?: { settings?: { unison?: number; voices?: number }; chord?: unknown[] } } | undefined
  )?.g;
  const unison = Math.max(1, num(hostG?.settings?.unison, 1));
  const voices = Math.max(1, num(hostG?.settings?.voices, 1));
  const chordLen = Array.isArray(hostG?.chord) ? hostG.chord.length : 1;
  const inferredLanes = Math.max(voices, chordLen) * unison;
  const activeLanes = family ? Math.max(num(family.size, 1), inferredLanes) : 1;
  return { unison, activeLanes };
}

function extractStandaloneSetup(typeName: string, rawCtx: KernelContext) {
  const sr = num(rawCtx.sr, 48000);
  const n = normalizeStandaloneNode(typeName, rawCtx.n as Partial<ModuleNode> | undefined);
  const family = rawCtx.family as StandaloneFamily | undefined;
  const { unison, activeLanes } = resolveStandaloneLanes(rawCtx.host, family);
  return { sr, n, family, activeLanes, unison };
}

function createExtAllocator(b: ProgramBuilder): (k: string, poly: boolean) => Expr {
  const extMap = new Map<string, Expr>();
  return (k: string, poly: boolean): Expr => {
    const hit = extMap.get(k);
    if (hit) return hit;
    const reg = b.allocReg(poly);
    b.signalRegs.set(k, { poly, reg });
    const e = b.makeExpr(poly, reg);
    extMap.set(k, e);
    return e;
  };
}

function isInstoutStereo(
  n: ModuleNode,
  upstreamIn: string | undefined,
  firstInputPoly: boolean | undefined,
  unison: number
): boolean {
  if (n.t !== "instout") return false;
  return upstreamIn === "stereo" || Boolean(firstInputPoly && unison > 1);
}

function attachHostBindings(
  kernel: DspKernelHandle,
  tape: CompiledProgramTape,
  n: ModuleNode,
  rawCtx: KernelContext,
  stateObj: Record<string, unknown>
): void {
  if (!rawCtx.host) return;
  const hostObj = rawCtx.host as Record<string, unknown>;
  if (tape.meterSlots.size > 0) {
    const prev = (hostObj.meters as Record<string, number> | undefined) ?? {};
    hostObj.meters = bindMetersObject(kernel, prev, tape.meterSlots);
  }
  if (tape.networkBindings.length > 0) {
    const slot = tape.networkBindings[0].slot;
    const nets = ((hostObj.networks as Record<string, unknown> | undefined) ??= {});
    nets[n.id] = {
      get phases() {
        return kernel.stateSlotView(slot).subarray(0, 32);
      },
    };
  }
  if (n.t === "scope") {
    const scopes = ((hostObj.scopes as Record<string, unknown> | undefined) ??= {});
    scopes[n.id] = stateObj;
  }
}

function instantiateStandaloneKernel(
  sr: number,
  tape: CompiledProgramTape,
  n: ModuleNode,
  rawCtx: KernelContext,
  existingKernel?: DspKernelHandle
): DspKernelHandle {
  const kernel = existingKernel ?? new DspKernelHandle(sr);
  kernel.loadProgram(tape.words, tape.consts);
  syncSlabsToKernel(kernel);
  const stateObj = bindNodeStateObject(
    kernel,
    (rawCtx.s ?? {}) as Record<string, unknown>,
    tape.stateBindings,
    0,
    !existingKernel
  );
  attachHostBindings(kernel, tape, n, rawCtx, stateObj);
  return kernel;
}

function compileStandaloneModule(
  typeName: string,
  def: ModuleDefinition,
  trace: TracedModuleFn,
  rawCtx: KernelContext,
  existingKernel?: DspKernelHandle
): { kernel: DspKernelHandle; step: () => void } {
  const { sr, n, family, activeLanes, unison } = extractStandaloneSetup(typeName, rawCtx);
  const sig = signature(n, def);
  const b = new ProgramBuilder(sr, activeLanes, "standalone");
  const allocExt = createExtAllocator(b);

  b.ensureSampleScope(false);
  const { inputBinds, inputs, connected, upstreamDomains } = buildStandaloneInputs(
    b,
    n,
    sig,
    rawCtx,
    family
  );
  const { paramSpecs, params } = buildStandaloneParams(
    b,
    n.id,
    sig.params as Record<string, Parameter>,
    rawCtx.p as Record<string, number> | undefined
  );

  const nodeOutputs = new Map<string, PortExpr>();
  const commits: Array<() => void> = [];
  const sinks: { l: Expr | null; r: Expr | null; mode: SinkMode } = { l: null, r: null, mode: 0 };
  const traceCtx = makeStandaloneTraceCtx({
    b,
    n,
    sr,
    activeLanes,
    unison,
    hasSpeaker: Boolean(family?.speaker),
    family,
    inputs,
    connected,
    upstreamDomains,
    params,
    nodeOutputs,
    commits,
    sinks,
    allocExt,
  });

  runWithLocalUnison(b, n, traceCtx, nodeOutputs, trace, 0);
  for (const fn of commits) fn();
  const outBinds = collectStandaloneOutputs(b, sig.outputs as Record<string, string>, nodeOutputs);
  const zeroReg = b.constExpr(0, false).reg;
  const tape = b.finish(sinks.l ? sinks.l.reg : zeroReg, sinks.r ? sinks.r.reg : zeroReg);
  const kernel = instantiateStandaloneKernel(sr, tape, n, rawCtx, existingKernel);

  const step = makeStepClosure(
    kernel,
    tape,
    n,
    sr,
    rawCtx,
    family,
    activeLanes,
    paramSpecs,
    inputBinds,
    outBinds,
    sinks.mode,
    isInstoutStereo(n, upstreamDomains.In, inputBinds[0]?.poly, unison)
  );
  return { kernel, step };
}

function readContractKey(
  inputNames: readonly string[],
  rMap: Record<string, Record<string, unknown> | undefined> | undefined
): string {
  if (!rMap) return "";
  let out = "";
  for (let i = 0; i < inputNames.length; i++) {
    const k = inputNames[i];
    const contract = rMap[k]?.contract as { domain?: string } | undefined;
    if (contract) out += `${k}:${contract.domain ?? "*"};`;
  }
  return out;
}

export function createStandalonePrepareFromTrace(
  typeName: string,
  def: ModuleDefinition,
  trace: TracedModuleFn
): (ctx: KernelContext) => () => void {
  return (rawCtx: KernelContext) => {
    const { n } = extractStandaloneSetup(typeName, rawCtx);
    const inputNames = Object.keys(signature(n, def).inputs);
    let lastKey = readContractKey(
      inputNames,
      rawCtx.r as Record<string, Record<string, unknown> | undefined> | undefined
    );
    let inst = compileStandaloneModule(typeName, def, trace, rawCtx);
    return () => {
      const curKey = readContractKey(
        inputNames,
        rawCtx.r as Record<string, Record<string, unknown> | undefined> | undefined
      );
      if (curKey !== lastKey) {
        lastKey = curKey;
        inst = compileStandaloneModule(typeName, def, trace, rawCtx, inst.kernel);
      }
      inst.step();
    };
  };
}
