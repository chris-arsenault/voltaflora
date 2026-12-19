// Graph SCC compiler for TypeScript-traced DSP modules.

import { REDUCE_EQUAL_POWER } from "../../audio/wasmAbi";
import { layout } from "../graph";
import type { Mapping, ModuleNode, Parameter, Patch } from "../model";
import { owner, resolve, signature } from "../voices";
import {
  buildModuleTraceContext,
  type GraphBuildEnv,
  resolveSingleInput,
  type TracedRegistryEntry,
  type WireCell,
} from "./compilerContext";
import {
  applySmoothBypass,
  exprScalar,
  makeStereoPort,
  makeZeroPort,
  runWithLocalUnison,
} from "./compilerHelpers";
import { createDspTag } from "./expr";
import { ProgramBuilder, type ModRouteInput } from "./program";
import { packetBufferLength } from "./standalonePackets";
import type { CompiledProgramTape, Expr, ParamExpr, PortExpr } from "./types";

export { TracedGraphRuntime } from "./runtime";
export type { TracedRegistryEntry };

function lookupRouteSource(
  env: GraphBuildEnv,
  srcKey: string,
  dest: string
): { expr: Expr; domain: string } | null {
  const cell = env.cells.get(srcKey);
  if (!cell) return null;
  if (env.delayedSet.has(`${srcKey}->${dest}`)) {
    const fb = env.latched.get(srcKey);
    return fb ? { expr: fb, domain: cell.domain } : null;
  }
  return cell.expr ? { expr: exprScalar(cell.expr), domain: cell.domain } : null;
}

function collectParamRoutes(env: GraphBuildEnv, dest: string): ModRouteInput[] {
  const routes: ModRouteInput[] = [];
  for (let idx = 0; idx < env.g.mods.length; idx++) {
    const m = env.g.mods[idx];
    if (m.dest !== dest) continue;
    const src = lookupRouteSource(env, m.src, dest);
    if (!src) continue;
    const side = m.via ? lookupRouteSource(env, m.via, dest) : null;
    routes.push({
      modIdx: env.modIndices[idx],
      mapping: m,
      srcExpr: src.expr,
      srcDomain: src.domain,
      sideExpr: side?.expr,
      sideDomain: side?.domain,
    });
  }
  return routes;
}

function publishNodeOutputs(
  env: GraphBuildEnv,
  n: ModuleNode,
  outDomains: Record<string, string>,
  nodeOutputs: Map<string, PortExpr>,
  segPoly: boolean
): void {
  for (const [outName, domain] of Object.entries(outDomains)) {
    const portKey = `${n.id}.${outName}`;
    const cell = env.cells.get(portKey)!;
    let produced = nodeOutputs.get(outName);
    if (!produced) {
      env.b.beginSampleSegment(cell.poly, () => {
        produced = makeZeroPort(env.b, domain, cell.poly, 0);
      });
    } else if (!cell.poly && produced.poly) {
      env.b.beginSampleSegment(false, () => {
        produced = env.b.emitExtractLane(exprScalar(produced!), 0);
      });
    }
    env.b.ensureSampleScope(segPoly);
    cell.expr = produced!;
    if (produced!.kind === "stereo") {
      env.b.signalRegs.set(portKey, {
        poly: produced!.poly,
        reg: produced!.l.reg,
        regR: produced!.r.reg,
        regMono: produced!.mono.reg,
      });
    } else {
      env.b.signalRegs.set(portKey, {
        poly: produced!.poly,
        reg: produced!.reg,
        packetSlot: produced!.packetSlot,
        selectedSlot: produced!.selectedSlot,
      });
    }
  }
}

function traceSingleNode(env: GraphBuildEnv, n: ModuleNode, segPoly: boolean): void {
  const { b } = env;
  b.ensureSampleScope(segPoly);
  const entry = env.registry[n.t];
  const sig = signature(n, entry.def);
  const inputs: Record<string, PortExpr> = {};
  const connected: Record<string, boolean> = {};
  const upstreamDomains: Record<string, string> = {};
  const dsp = createDspTag(b);

  for (const [inName, accepted] of Object.entries(sig.inputs)) {
    const destKey = `${n.id}.${inName}`;
    connected[inName] = env.wireMap.has(destKey);
    const fallback = (sig.defaults?.[inName] as number | undefined) ?? 0;
    const resolved = resolveSingleInput(
      env,
      n,
      destKey,
      (accepted as string[])[0],
      fallback,
      segPoly
    );
    upstreamDomains[inName] = resolved.domain;
    inputs[inName] =
      segPoly && entry.def.pitched && inName === "Pitch"
        ? dsp`${exprScalar(resolved.port)} + ${env.getExtVoice("note.__detune")}`
        : resolved.port;
  }

  const params: Record<string, ParamExpr> = {};
  for (const [pKey, pSpec] of Object.entries(sig.params as Record<string, Parameter>)) {
    const dest = `${n.id}.${pKey}`;
    const baseNorm = Number.isFinite(n.p?.[pKey]) ? n.p[pKey] : 0.5;
    params[pKey] = b.defineParameter(dest, pSpec, baseNorm, collectParamRoutes(env, dest));
  }

  const nodeOutputs = new Map<string, PortExpr>();
  const ctx = buildModuleTraceContext({
    env,
    n,
    def: entry.def,
    segPoly,
    inputs,
    connected,
    upstreamDomains,
    params,
    nodeOutputs,
  });
  runWithLocalUnison(b, n, ctx, nodeOutputs, entry.trace, env.phaseSpread);
  const outDomains = sig.outputs as Record<string, string>;
  applySmoothBypass(b, n, inputs.In, nodeOutputs, outDomains, segPoly);
  publishNodeOutputs(env, n, outDomains, nodeOutputs, segPoly);
}

function registerPatchCells(
  b: ProgramBuilder,
  orderedNodes: ModuleNode[],
  polySet: ReturnType<typeof resolve>,
  registry: Readonly<Record<string, TracedRegistryEntry>>,
  externalInputs?: Readonly<Record<string, { domain: string; poly: boolean }>>
) {
  const cells = new Map<string, WireCell>();
  const allocExternal = (key: string, domain: string, poly: boolean): Expr => {
    const existing = cells.get(key);
    if (existing?.expr) return exprScalar(existing.expr);
    if (domain === "stereo") {
      const lReg = b.allocReg(poly);
      const rReg = b.allocReg(poly);
      b.signalRegs.set(key, { poly, reg: lReg, regR: rReg });
      let stPort!: PortExpr;
      b.beginSampleSegment(poly, () => {
        stPort = makeStereoPort(b, poly, b.makeExpr(poly, lReg), b.makeExpr(poly, rReg));
      });
      cells.set(key, { domain, poly, expr: stPort });
      return exprScalar(stPort);
    }
    const reg = b.allocReg(poly);
    const pktLen = packetBufferLength(domain);
    const packetSlot =
      pktLen > 0 ? b.allocStateBuffer("__ext__", `pkt:${key}`, false, pktLen).slot : undefined;
    b.signalRegs.set(key, { poly, reg, ...(packetSlot !== undefined ? { packetSlot } : {}) });
    const atk =
      key === "note.Gate" || key === "note.Trigger"
        ? allocExternal("note.__attack", "trigger", true)
        : undefined;
    const expr = b.makeExpr(poly, reg, undefined, { attack: atk, packetSlot });
    cells.set(key, { domain, poly, expr });
    return expr;
  };
  for (const [k, ext] of Object.entries(externalInputs ?? {}))
    allocExternal(k, ext.domain, ext.poly);
  for (const n of orderedNodes) {
    const entry = registry[n.t];
    if (!entry) throw new Error(`Missing traced module definition for "${n.t}"`);
    const sig = signature(n, entry.def);
    const nodePoly = polySet.has(n.id);
    for (const [outName, domain] of Object.entries(sig.outputs)) {
      const portKey = `${n.id}.${outName}`;
      cells.set(portKey, {
        domain: domain as string,
        poly: nodePoly && !polySet.single.has(portKey),
      });
    }
  }
  return {
    cells,
    getExtShared: (k: string) => allocExternal(k, "cv", false),
    getExtVoice: (k: string) => allocExternal(k, "cv", true),
  };
}

function initFeedbackLatches(
  b: ProgramBuilder,
  feedbackSources: Set<string>,
  cells: Map<string, WireCell>
): Map<string, Expr> {
  const latched = new Map<string, Expr>();
  for (const polyScope of [true, false]) {
    const scoped = [...feedbackSources].filter((k) => cells.get(k)?.poly === polyScope);
    if (!scoped.length) continue;
    b.beginSampleSegment(polyScope, () => {
      for (const k of scoped) {
        const cell = cells.get(k)!;
        cell.fbLatch = b.allocStateVar(owner(k), `fb:${k}`, cell.poly, 0, null);
        latched.set(k, cell.fbLatch.read());
      }
    });
  }
  return latched;
}

function emitPostSampleCommits(env: GraphBuildEnv): void {
  for (const polyScope of [true, false]) {
    const scopedCommits = env.commits.filter((c) => c.poly === polyScope);
    const scopedFb = [...env.feedbackSources].filter((k) => env.cells.get(k)?.poly === polyScope);
    if (!scopedCommits.length && !scopedFb.length) continue;
    env.b.beginSampleSegment(polyScope, () => {
      for (const c of scopedCommits) c.fn();
      for (const k of scopedFb) {
        const cell = env.cells.get(k);
        if (cell?.fbLatch && cell.expr) cell.fbLatch.write(exprScalar(cell.expr));
      }
    });
  }
}

function finalizeSinks(env: GraphBuildEnv): [number, number] {
  const { b, sinks } = env;
  if (sinks.speakerL && sinks.speakerR) return [sinks.speakerL.reg, sinks.speakerR.reg];
  let weightedL: Expr | null = null;
  let weightedR: Expr | null = null;
  if (sinks.polyL && sinks.polyR) {
    b.beginSampleSegment(true, () => {
      const dsp = createDspTag(b);
      const act = env.getExtVoice("note.__active");
      weightedL = dsp`${sinks.polyL!} * ${env.getExtVoice("note.__left")} * ${act}`;
      weightedR = dsp`${sinks.polyR!} * ${env.getExtVoice("note.__right")} * ${act}`;
    });
  }
  let outLReg = -1;
  let outRReg = -1;
  b.beginSampleSegment(false, () => {
    const dsp = createDspTag(b);
    let finalL: Expr = sinks.sharedL ?? b.constExpr(0, false);
    let finalR: Expr = sinks.sharedR ?? b.constExpr(0, false);
    if (weightedL && weightedR) {
      finalL = dsp`${finalL} + ${b.emitReduceVoices(weightedL, REDUCE_EQUAL_POWER)}`;
      finalR = dsp`${finalR} + ${b.emitReduceVoices(weightedR, REDUCE_EQUAL_POWER)}`;
    }
    outLReg = finalL.reg;
    outRReg = finalR.reg;
  });
  return [outLReg, outRReg];
}

export interface CompileTracedOptions {
  readonly sr: number;
  readonly activeLanes?: number;
  readonly partTag?: string;
  readonly allowSpeaker?: boolean;
  readonly registry: Readonly<Record<string, TracedRegistryEntry>>;
  readonly externalInputs?: Readonly<Record<string, { domain: string; poly: boolean }>>;
}

function detectPatchSpeaker(orderedNodes: readonly ModuleNode[], allowSpeaker?: boolean): boolean {
  if (!(allowSpeaker ?? true)) return false;
  return orderedNodes.some((n) => n.t === "summer" || n.t === "instout");
}

function resolvePatchDimensions(
  g: Patch,
  opts: CompileTracedOptions
): { unison: number; lanes: number; phaseSpread: number; partTag: string } {
  const voices = g.settings?.voices ?? 1;
  const unison = g.settings?.unison ?? 1;
  return {
    unison,
    lanes: opts.activeLanes ?? Math.max(1, voices * unison),
    phaseSpread: g.settings?.phase ?? 0,
    partTag: opts.partTag ?? "main",
  };
}

function buildGraphEnv(
  g: Patch,
  opts: CompileTracedOptions
): { env: GraphBuildEnv; orderedNodes: ModuleNode[]; polySet: ReturnType<typeof resolve> } {
  const dims = resolvePatchDimensions(g, opts);
  const b = new ProgramBuilder(opts.sr, dims.lanes, dims.partTag);
  const polySet = resolve(g);
  const { nodes: rawNodes, delayed } = layout(g);
  const orderedNodes = rawNodes.filter((n): n is ModuleNode => Boolean(n));
  const { cells, getExtShared, getExtVoice } = registerPatchCells(
    b,
    orderedNodes,
    polySet,
    opts.registry,
    opts.externalInputs
  );
  const feedbackSources = new Set<string>(delayed.map(([src]) => src));
  const latched = initFeedbackLatches(b, feedbackSources, cells);
  const env: GraphBuildEnv = {
    b,
    g,
    unison: dims.unison,
    phaseSpread: dims.phaseSpread,
    hasSpeaker: detectPatchSpeaker(orderedNodes, opts.allowSpeaker),
    registry: opts.registry,
    wireMap: new Map<string, string>(g.wires.map(([s, t]) => [t, s])),
    delayedSet: new Set(delayed.map(([s, t]) => `${s}->${t}`)),
    feedbackSources,
    cells,
    modIndices: g.mods.map((m: Mapping) => b.registerModDepth(m.depth)),
    sinks: {
      polyL: null,
      polyR: null,
      sharedL: null,
      sharedR: null,
      speakerL: null,
      speakerR: null,
    },
    latched,
    commits: [],
    getExtShared,
    getExtVoice,
  };
  return { env, orderedNodes, polySet };
}

export function compileTracedPatch(g: Patch, opts: CompileTracedOptions): CompiledProgramTape {
  const { env, orderedNodes, polySet } = buildGraphEnv(g, opts);
  for (const n of orderedNodes) traceSingleNode(env, n, polySet.has(n.id));
  emitPostSampleCommits(env);
  const [outLReg, outRReg] = finalizeSinks(env);
  const polySinkLReg = env.sinks.speakerL ? -1 : (env.sinks.polyL?.reg ?? -1);
  const polySinkRReg = env.sinks.speakerR ? -1 : (env.sinks.polyR?.reg ?? -1);
  return env.b.finish(outLReg, outRReg, polySinkLReg, polySinkRReg);
}
