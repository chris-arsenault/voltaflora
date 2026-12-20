import { make, ports } from "../modules/modules";
import type { ModuleNode, Patch, Session } from "./model";
import { bindStacksToRuntime } from "./dsp/partSignals";
import { TracedGraphRuntime } from "./dsp/runtime";
import type { CompiledProgramTape } from "./dsp/types";
import type { PartProgram } from "./programs";
import { VoiceHost } from "./voiceHost";
import { resolve } from "./voices";

export const effects = ["delay", "filter", "fold", "vca", "mix", "scope"];

interface InsertNodeSpec extends Partial<ModuleNode> {
  t: string;
  uid?: string | number;
  p?: Record<string, number>;
}

interface InsertChainRunner {
  (x: number): number;
  host: VoiceHost;
  runtime: TracedGraphRuntime;
}

export function buildInsertPatch(nodes: InsertNodeSpec[]): { graph: Session; wire: string } {
  const graph = {
    nodes: [make("busin")],
    wires: [] as Array<[string, string]>,
    notes: [[], []],
    lanes: [[], []],
    mods: [],
  } as unknown as Session;
  let wire = "busin.Out";
  for (const [i, n] of nodes.entries()) {
    if (!effects.includes(n.t)) throw Error("Unknown bus effect");
    const id = `${n.t}_${n.uid ?? i}`;
    graph.nodes.push({ ...n, id, p: n.p ?? {}, scope: "auto" } as ModuleNode);
    const inPort = n.t === "mix" ? ".A" : ".In";
    graph.wires.push([wire, id + inPort]);
    wire = id + (n.t === "scope" ? ".Thru" : ".Out");
  }
  return { graph, wire };
}

function chain(
  nodes: InsertNodeSpec[],
  sr: number,
  tape: CompiledProgramTape,
  old?: InsertChainRunner
): InsertChainRunner {
  const host = old?.host ?? new VoiceHost(sr);
  const runtime = old?.runtime ?? new TracedGraphRuntime(sr);
  const { graph, wire } = buildInsertPatch(nodes);
  host.g = graph;
  const outputs = ports(graph as Patch, "outputs");
  runtime.load(tape, graph);
  bindStacksToRuntime({
    runtime,
    tape,
    track: graph,
    stacks: [host],
    outputs,
    poly: resolve(graph as Patch),
  });
  const outInfo = tape.signalRegs.get(wire);
  const outReg = outInfo && !outInfo.poly ? outInfo.reg : -1;
  const outCell = host.signals[wire];
  const run = ((x: number) => {
    host.busIn = x;
    runtime.writeExternalShared("host.busL", x);
    runtime.writeExternalShared("host.busR", x);
    runtime.stepFrames(1);
    const val = outReg >= 0 ? runtime.ensureKernel().regsS1View()[outReg] : 0;
    if (outCell) outCell.v = val;
    return val;
  }) as InsertChainRunner;
  run.host = host;
  run.runtime = runtime;
  return run;
}

function syncInsertKnobs(nodes: InsertNodeSpec[], pair: InsertChainRunner[]): void {
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    const nodeId = `${n.t}_${n.uid ?? i}`;
    for (const [k, val] of Object.entries(n.p ?? {})) {
      for (const run of pair) {
        const bound = run.host.g?.nodes.find((x) => x.id === nodeId);
        if (bound) bound.p[k] = val;
        run.runtime.setKnob(nodeId, k, val);
      }
    }
  }
}

const pass = (x: number) => x;

export function stereo(
  nodes: InsertNodeSpec[] = [],
  sr: number,
  program?: PartProgram,
  previous?: Array<(x: number) => number> & { signature?: string }
) {
  const sig = program?.signature ?? "";
  if (previous?.signature === sig) {
    if (nodes.length > 0) syncInsertKnobs(nodes, previous as InsertChainRunner[]);
    return previous;
  }
  const pair = program
    ? [
        chain(nodes, sr, program.tape, previous?.[0] as InsertChainRunner | undefined),
        chain(nodes, sr, program.tape, previous?.[1] as InsertChainRunner | undefined),
      ]
    : [pass, pass];
  return Object.assign(pair, { signature: sig });
}
