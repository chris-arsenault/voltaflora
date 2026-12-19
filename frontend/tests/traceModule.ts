import { syncSlabsToKernel } from "../src/audio/slabRegistry";
import type { DspKernelHandle } from "../src/audio/wasmInstance";
import { getTracedRegistry } from "../src/engine/dsp/partSignals";
import { bindNodeStateObject, TracedGraphRuntime } from "../src/engine/dsp/runtime";
import type { CompiledProgramTape } from "../src/engine/dsp/types";
import type { ModuleNode, Parameter, Patch } from "../src/engine/model";
import { norm } from "../src/engine/values";
import { signature } from "../src/engine/voices";
import { make, types } from "../src/modules/modules";

export interface TraceModuleOptions {
  sr?: number;
  node?: ModuleNode;
  params?: Record<string, number>;
  /** Map of input port -> upstream domain (or true for default domain). Unlisted inputs stay unconnected. */
  inputs?: Record<string, string | true>;
  /** Wire specified inputs from poly `note.<port>` (or custom `ext.<port>` with poly=true). */
  polyInputs?: Record<string, { extKey: string; domain: string }>;
  activeLanes?: number;
  unison?: number;
  allowSpeaker?: boolean;
  bpm?: number;
}

export interface TransportFields {
  running?: boolean;
  time?: number;
  straight?: number;
  bar?: number;
  beat?: number;
  unit?: number;
  epoch?: number;
  loop?: number;
  turn?: number;
  phase?: number;
}

function writeTransportSlot(
  kernel: DspKernelHandle,
  slot: number,
  sr: number,
  tr: TransportFields
): void {
  if (slot < 0) return;
  const tv = kernel.stateSlotView(slot);
  const full = {
    running: false,
    time: 0,
    bar: 16,
    beat: 4,
    unit: (sr * 15) / 120,
    epoch: 0,
    loop: 0,
    turn: 0,
    phase: 0,
    ...tr,
  };
  tv[0] = full.running ? 1 : 0;
  tv[1] = full.time;
  tv[2] = full.straight ?? full.time;
  tv[3] = full.bar;
  tv[4] = full.beat;
  tv[5] = full.unit;
  tv[6] = full.epoch;
  tv[7] = full.loop;
  tv[8] = full.turn;
  tv[9] = full.phase;
}

function readOutputReg(
  kernel: DspKernelHandle,
  tape: CompiledProgramTape,
  key: string,
  right: boolean
): number {
  const info = tape.signalRegs.get(key);
  if (!info) return 0;
  const reg = right ? (info.regR ?? info.reg) : info.reg;
  return info.poly ? kernel.regsV4View()[reg * 4] : kernel.regsS1View()[reg];
}

function collectExternalWires(
  nodeId: string,
  sigInputs: Record<string, string[]>,
  opts: TraceModuleOptions
) {
  const externalInputs: Record<string, { domain: string; poly: boolean }> = {};
  const wires: Array<[string, string]> = [];
  const inputKeys = new Map<string, string>();
  for (const [port, spec] of Object.entries(opts.inputs ?? {})) {
    const domain = spec === true ? sigInputs[port][0] : spec;
    const extKey = `ext.${port}`;
    externalInputs[extKey] = { domain, poly: false };
    wires.push([extKey, `${nodeId}.${port}`]);
    inputKeys.set(port, extKey);
  }
  for (const [port, info] of Object.entries(opts.polyInputs ?? {})) {
    externalInputs[info.extKey] = { domain: info.domain, poly: true };
    wires.push([info.extKey, `${nodeId}.${port}`]);
    inputKeys.set(port, info.extKey);
  }
  return { externalInputs, wires, inputKeys };
}

function buildModulePatch(typeName: string, opts: TraceModuleOptions) {
  const def = types[typeName];
  const node: ModuleNode = opts.node ? { ...opts.node, p: { ...opts.node.p } } : make(typeName);
  const sig = signature(node, def);
  const paramSpecs = sig.params as Record<string, Parameter>;
  for (const [k, val] of Object.entries(opts.params ?? {})) {
    if (paramSpecs[k]) node.p[k] = norm(paramSpecs[k], val);
  }
  const { externalInputs, wires, inputKeys } = collectExternalWires(node.id, sig.inputs, opts);
  const patch = {
    nodes: [node],
    wires,
    mods: [],
    lanes: [[], []],
    bpm: opts.bpm ?? 120,
    settings: { unison: opts.unison ?? 1, voices: opts.activeLanes ?? 1 },
  } as unknown as Patch;
  return { node, paramSpecs, externalInputs, inputKeys, patch };
}

export function traceModule(typeName: string, opts: TraceModuleOptions = {}) {
  const sr = opts.sr ?? 48000;
  const { node, paramSpecs, externalInputs, inputKeys, patch } = buildModulePatch(typeName, opts);
  const rt = new TracedGraphRuntime(sr);
  const tape = rt.compile(patch, {
    activeLanes: opts.activeLanes ?? 1,
    allowSpeaker: opts.allowSpeaker ?? false,
    registry: getTracedRegistry(),
    externalInputs,
  });
  const kernel = rt.ensureKernel();
  syncSlabsToKernel(kernel);
  if (opts.bpm !== undefined) rt.writeExternalShared("host.bpm", opts.bpm);
  const state = bindNodeStateObject(kernel, {}, tape.stateBindings, 0, false) as Record<
    string,
    unknown
  >;

  return {
    rt,
    tape,
    kernel,
    state,
    setParam(k: string, actualVal: number) {
      rt.setKnob(node.id, k, norm(paramSpecs[k], actualVal));
    },
    setInput(port: string, val: number) {
      const k = inputKeys.get(port);
      if (k) rt.writeExternalShared(k, val);
    },
    setStereo(port: string, l: number, r: number) {
      const k = inputKeys.get(port);
      const info = k ? tape.signalRegs.get(k) : undefined;
      if (!info || info.poly) return;
      const s1 = kernel.regsS1View();
      s1[info.reg] = l;
      if (info.regR !== undefined) s1[info.regR] = r;
    },
    setVoice(extKey: string, lane: number, val: number) {
      rt.writeExternalVoice(extKey, lane, val);
    },
    setHost(key: string, val: number) {
      rt.writeExternalShared(key, val);
    },
    setTransport(tr: TransportFields) {
      writeTransportSlot(kernel, tape.transportSlot, sr, tr);
    },
    step(frames = 1) {
      for (const hook of tape.blockHooks) hook({ kernel, sr, frames });
      rt.stepFrames(frames);
    },
    out: (port: string) => readOutputReg(kernel, tape, `${node.id}.${port}`, false),
    outL: (port: string) => readOutputReg(kernel, tape, `${node.id}.${port}`, false),
    outR: (port: string) => readOutputReg(kernel, tape, `${node.id}.${port}`, true),
    sink: () => ({ l: kernel.outLF64View(1)[0], r: kernel.outRF64View(1)[0] }),
    destroy: () => rt.destroy(),
  };
}
