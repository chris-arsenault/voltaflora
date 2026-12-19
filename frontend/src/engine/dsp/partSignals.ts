import type { DspKernelHandle } from "../../audio/wasmInstance";
import { types } from "../../modules/modules";
import { contract } from "../bindings";
import type { VoiceHost } from "../voiceHost";
import { expressionPorts, noteInput } from "../expression";
import { allLanes } from "../laneSignals";
import type { Mapping, ModuleNode, Patch, Session, Signal } from "../model";
import { clamp } from "../values";
import { owner, polyPort, resolve } from "../voices";
import type { TracedRegistryEntry } from "./compiler";
import {
  bindMetersObject,
  bindNodeStateObject,
  sliceForLane,
  type TracedGraphRuntime,
} from "./runtime";
import type { CompiledProgramTape, NetworkStateBinding, StatePropertyBinding } from "./types";

let cachedRegistry: Record<string, TracedRegistryEntry> | null = null;

export function getTracedRegistry(): Readonly<Record<string, TracedRegistryEntry>> {
  if (cachedRegistry) return cachedRegistry;
  const reg: Record<string, TracedRegistryEntry> = {};
  for (const [key, def] of Object.entries(types)) {
    if (typeof def.trace === "function") reg[key] = { def, trace: def.trace };
  }
  cachedRegistry = reg;
  return reg;
}

export function collectReferencedExternals(
  g: Patch
): Record<string, { domain: string; poly: boolean }> {
  const out: Record<string, { domain: string; poly: boolean }> = {};
  const consider = (key: string | undefined) => {
    if (!key) return;
    if (Object.hasOwn(expressionPorts, key)) {
      out[key] = { domain: expressionPorts[key], poly: true };
    } else if (Object.hasOwn(allLanes, key)) {
      out[key] = { domain: allLanes[key], poly: false };
    }
  };
  for (const [src] of g.wires) consider(src);
  for (const m of g.mods as Mapping[]) {
    consider(m.src);
    consider(m.via);
  }
  return out;
}

export function resolveInstoutStereo(
  track: Patch,
  poly: ReturnType<typeof resolve>,
  outputs: Record<string, string>,
  inputs: Map<string, string>,
  unison: number
): boolean | null {
  const instout = track.nodes.find((n: ModuleNode) => n.t === "instout");
  if (!instout) return null;
  const src = inputs.get(`${instout.id}.In`);
  if (!src) return false;
  if (outputs[src] === "stereo") return true;
  return Boolean(polyPort(poly, src) && unison > 1);
}

const BOUND_STATE_MARK = Symbol("wasmBoundState");

function groupBindingsByNode(
  bindings: readonly StatePropertyBinding[]
): Map<string, StatePropertyBinding[]> {
  const byNode = new Map<string, StatePropertyBinding[]>();
  for (const b of bindings) {
    let list = byNode.get(b.nodeId);
    if (!list) {
      list = [];
      byNode.set(b.nodeId, list);
    }
    list.push(b);
  }
  return byNode;
}

function allocateFreshSignalCell(domain: string, old: Signal | undefined): Signal {
  const cell: Signal = { v: old?.v ?? 0 };
  if (domain === "stereo") {
    cell.l = old?.l ?? 0;
    cell.r = old?.r ?? 0;
  }
  return cell;
}

function createOrReuseSignalCell(
  k: string,
  domain: string,
  lane: number,
  isGlobal: boolean,
  isPoly: boolean,
  first: VoiceHost | undefined,
  prev: Record<string, Signal> | undefined,
  globalBank: Record<string, Signal> | undefined
): Signal {
  if (isGlobal && globalBank) return globalBank[k];
  if (lane > 0 && first && !isPoly) return first.signals[k];
  return allocateFreshSignalCell(domain, prev?.[k]);
}

function resolveSignalCardinality(
  isGlobal: boolean,
  isModuleGlobal: boolean,
  isPoly: boolean
): string {
  if (isGlobal || isModuleGlobal) return "global";
  return isPoly ? "voice" : "shared";
}

function bindVoiceSignals(
  host: VoiceHost,
  lane: number,
  first: VoiceHost | undefined,
  outputs: Record<string, string>,
  poly: ReturnType<typeof resolve> | undefined,
  globalBank: Record<string, Signal> | undefined,
  nodesById: Map<string, ModuleNode>
): void {
  const prev = host.signals;
  const sigs: Record<string, Signal> = {};
  for (const [k, domain] of Object.entries(outputs)) {
    const isGlobal = Boolean(globalBank && Object.hasOwn(globalBank, k));
    const isPoly = Boolean(poly && polyPort(poly, k));
    const cell = createOrReuseSignalCell(
      k,
      domain,
      lane,
      isGlobal,
      isPoly,
      first,
      prev,
      globalBank
    );
    if (!cell.contract) {
      const modNode = nodesById.get(owner(k));
      const modDef = modNode ? types[modNode.t] : undefined;
      const card = resolveSignalCardinality(isGlobal, Boolean(modDef?.global), isPoly);
      cell.contract = contract(domain, card, host.sr, modDef?.formats?.[k.split(".")[1]]);
    }
    sigs[k] = cell;
  }
  host.signals = sigs;
}

function defineScopeSnapshotGetter(
  scopes: Record<string, unknown>,
  nodeId: string,
  target: Record<string, unknown>
): void {
  Object.defineProperty(scopes, nodeId, {
    enumerable: true,
    configurable: true,
    get: () => ({ a: target.a, trace: target.trace }),
  });
}

function bindSingleNodeState(
  getKernel: () => DspKernelHandle | null,
  states: Record<string, Record<string, unknown>>,
  scopes: Record<string, unknown>,
  n: ModuleNode,
  bindings: readonly StatePropertyBinding[],
  lane: number
): void {
  const target: Record<string, unknown> = states[n.id] ?? {};
  const marked = target as Record<symbol, unknown>;
  const alreadyBound = Boolean(marked[BOUND_STATE_MARK]);
  bindNodeStateObject(getKernel, target, bindings, lane, !alreadyBound);
  marked[BOUND_STATE_MARK] = true;
  states[n.id] = target;
  if (n.t === "scope") defineScopeSnapshotGetter(scopes, n.id, target);
}

function bindVoiceStatesAndScopes(
  runtime: TracedGraphRuntime,
  host: VoiceHost,
  lane: number,
  nodes: ModuleNode[],
  poly: ReturnType<typeof resolve> | undefined,
  byNode: Map<string, StatePropertyBinding[]>
): void {
  const states = (host.states ??= {});
  const validIds = new Set<string>();
  const scopes: Record<string, unknown> = {};
  const getKernel = () => runtime.peekKernel();

  for (const n of nodes) {
    if (lane > 0 && poly && !poly.has(n.id)) continue;
    validIds.add(n.id);
    bindSingleNodeState(getKernel, states, scopes, n, byNode.get(n.id) ?? [], lane);
  }
  for (const key of Object.keys(states)) {
    if (!validIds.has(key)) delete states[key];
  }
  host.scopes = scopes;
}

function bindVoiceNetworks(
  runtime: TracedGraphRuntime,
  host: VoiceHost,
  lane: number,
  networkBindings: readonly NetworkStateBinding[]
): void {
  const nets: Record<string, unknown> = {};
  for (const nb of networkBindings) {
    if (lane > 0 && !nb.poly) continue;
    nets[nb.nodeId] = {
      get phases() {
        const k = runtime.peekKernel();
        return k ? sliceForLane(k, nb, lane).subarray(0, 32) : new Float64Array(32);
      },
    };
  }
  host.networks = nets;
}

function initVoiceEffectiveMap(
  host: VoiceHost,
  nodesById: Map<string, ModuleNode>,
  tape: CompiledProgramTape,
  runtime: TracedGraphRuntime,
  lane: number
): void {
  const eff: Record<string, number> = {};
  const k = runtime.peekKernel();
  const effView = k ? k.effectiveLanesView() : null;
  const hasView = Boolean(effView && effView.length >= (lane + 1) * tape.numParams);
  for (const [dest, slot] of tape.paramSlots) {
    if (hasView) {
      eff[dest] = effView![lane * tape.numParams + slot];
    } else {
      const dot = dest.indexOf(".");
      const node = nodesById.get(dest.slice(0, dot));
      eff[dest] = clamp(node?.p?.[dest.slice(dot + 1)] ?? 0.5);
    }
  }
  host.effective = eff;
  host.modActivity = {};
  host.baselines = {};
}

export interface BindStacksOptions {
  runtime: TracedGraphRuntime;
  tape: CompiledProgramTape;
  track: Session;
  stacks: VoiceHost[];
  outputs: Record<string, string>;
  poly: ReturnType<typeof resolve> | undefined;
  globalBank?: Record<string, Signal>;
}

function syncPerformancePreserveState(host: VoiceHost): void {
  const prior = host.performance as unknown as Record<string, unknown> | undefined;
  const nextPerf = noteInput.prepare({ host });
  if (prior) {
    const dst = nextPerf as unknown as Record<string, unknown>;
    for (const k of ["last", "pitch", "velocity", "pulse"]) dst[k] = prior[k];
  }
  host.performance = nextPerf;
}

function collectSamplerStates(nodes: readonly ModuleNode[], host: VoiceHost): unknown[] {
  const out: unknown[] = [];
  for (const n of nodes) {
    if (n.t === "sampler" && host.states[n.id]) out.push(host.states[n.id]);
  }
  return out;
}

export function bindStacksToRuntime(opts: BindStacksOptions): void {
  const { runtime, tape, track, stacks, outputs, poly, globalBank } = opts;
  const nodesById = new Map<string, ModuleNode>(track.nodes.map((n: ModuleNode) => [n.id, n]));
  const byNode = groupBindingsByNode(tape.stateBindings);
  const first = stacks[0];
  const getKernel = () => runtime.peekKernel();

  for (let lane = 0; lane < stacks.length; lane++) {
    const host = stacks[lane];
    host.poly = poly;
    bindVoiceSignals(host, lane, first, outputs, poly, globalBank, nodesById);
    syncPerformancePreserveState(host);
    bindVoiceStatesAndScopes(runtime, host, lane, track.nodes, poly, byNode);
    bindVoiceNetworks(runtime, host, lane, tape.networkBindings);
    host.meters = lane === 0 ? bindMetersObject(getKernel, host.meters ?? {}, tape.meterSlots) : {};
    initVoiceEffectiveMap(host, nodesById, tape, runtime, lane);
    host.sampleStates = collectSamplerStates(track.nodes, host);
    runtime.writeExternalVoice("note.__left", lane, host.left);
    runtime.writeExternalVoice("note.__right", lane, host.right);
    runtime.writeExternalVoice("note.__detune", lane, host.detune);
    runtime.writeExternalVoice("note.__seed", lane, host.seed);
  }

  runtime.writeExternalShared("host.bpm", track.bpm || 120);
  if (first) {
    runtime.writeExternalShared("host.delta", first.delta);
    runtime.writeExternalShared("host.slot", first.slot);
    runtime.writeExternalShared("host.copy", first.copy);
  }
}
