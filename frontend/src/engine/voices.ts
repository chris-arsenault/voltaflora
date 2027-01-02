import {
  REDUCE_ALL_POS,
  REDUCE_ANY_POS,
  REDUCE_COUNT_POS,
  REDUCE_EQUAL_POWER,
  REDUCE_MEAN,
  REDUCE_SUM,
} from "../audio/wasmAbi";
import { extensions } from "../modules/extensions";
import { emitPackAllLanes, emitPackHeldLanes, emitReduceMasked } from "./dsp/solversRouting";
import type { Expr, ModuleTraceContext } from "./dsp/types";
import type { Mapping, ModuleNode, Patch } from "./model";

export const reductions: Record<string, [string, string, string, string[], string]> = {
  excite: [
    "Voice Exciter",
    "audio",
    "excitation",
    ["Lane array"],
    "Send each voice to a distinct oscillator on a shared Mycelium. Patch Out to Voices.",
  ],
  triggermerge: [
    "Trigger Merge",
    "trigger",
    "trigger",
    ["Any"],
    "Combine trigger pulses across lanes.",
  ],
  voicecount: [
    "Voice Count",
    "gate",
    "integer",
    ["High lanes"],
    "Count the high gates. Unison lanes count separately.",
  ],
  collect: [
    "Chord Collector",
    "pitch",
    "notes",
    ["Held"],
    "Collect held pitches with velocity and start order. Unison copies share one entry.",
  ],
  stereosum: [
    "Stereo Sum",
    "stereo",
    "stereo",
    ["Equal power", "Average", "Sum"],
    "Combine (mux) all polyphonic stereo voice lanes down to 1 shared stereo stream.",
  ],
  voicesum: [
    "Voice Sum",
    "audio",
    "audio",
    ["Equal power", "Average", "Sum"],
    "Mix (mux) all polyphonic mono voice lanes (including release tails) down to 1 shared audio stream. Equal power divides by √N.",
  ],
  voiceselect: [
    "Voice Select",
    "pitch",
    "pitch",
    ["Highest", "Lowest", "Newest", "Oldest", "Index"],
    "Mux a single held voice by pitch, age, or fixed lane # into 1 shared output (retains input signal type).",
  ],
  voicereduce: [
    "Voice Reduce",
    "cv",
    "cv",
    ["Mean", "Maximum", "Minimum", "Sum", "RMS"],
    "Combine per-voice CV or velocity across voices into 1 shared control stream.",
  ],
  gatereduce: [
    "Gate Reduce",
    "gate",
    "gate",
    ["Any", "All", "Threshold"],
    "Combine per-voice gates into 1 shared gate (Any, All, or at least N voices held).",
  ],
};

export const domains = ["pitch", "velocity", "gate", "trigger", "cv", "audio"];
export const isBoundary = (n: ModuleNode) => Object.hasOwn(reductions, n.t);
export const AUTO_SUM_ANALYSIS = new Set(["buffer", "spectrum", "band"]);
export const isAutoSumAnalysis = (t: string) => AUTO_SUM_ANALYSIS.has(t);

function traceNonPolyPacket(ctx: ModuleTraceContext, scalar: Expr): void {
  const hasSource = Boolean(ctx.connected.In || ctx.wireSource?.("In"));
  const isExcite = ctx.n.t === "excite";
  const pkt = ctx.stateBuffer(isExcite ? "excPkt" : "colPkt", isExcite ? 33 : 97, undefined, true);
  const count = ctx.builder.constExpr(hasSource ? 1 : 0, false);
  pkt.writeScalar(0, count);
  pkt.writeScalar(1, scalar);
  if (!isExcite) pkt.writeScalar(33, 1);
  ctx.setOutput("Out", count, { packetSlot: pkt.slot });
}

function traceNonPolyFallback(ctx: ModuleTraceContext): void {
  const { n, r } = ctx;
  const scalar = r.In.kind === "stereo" ? r.In.mono : r.In;
  if (n.t === "stereosum") {
    const l = r.In.kind === "stereo" ? r.In.l : r.In;
    const right = r.In.kind === "stereo" ? r.In.r : r.In;
    ctx.setStereoOutput("Out", l, right);
    return;
  }
  if (n.t === "excite" || n.t === "collect") {
    traceNonPolyPacket(ctx, scalar);
    return;
  }
  ctx.setOutput("Out", scalar);
}

function sumReduceMethod(method: number): number {
  if (method === 0) return REDUCE_EQUAL_POWER;
  if (method === 1) return REDUCE_MEAN;
  return REDUCE_SUM;
}

function traceGateReducePoly(
  ctx: ModuleTraceContext,
  scalar: Expr,
  method: number,
  index: number
): void {
  if (method === 0) {
    ctx.setOutput("Out", ctx.reduceVoices(scalar, REDUCE_ANY_POS));
  } else if (method === 1) {
    ctx.setOutput("Out", ctx.reduceVoices(scalar, REDUCE_ALL_POS));
  } else {
    const count = ctx.reduceVoices(scalar, REDUCE_COUNT_POS);
    ctx.setOutput("Out", ctx.dsp`${count} >= ${index + 1} ? 1 : 0`);
  }
}

function traceMaskedReducerPoly(
  ctx: ModuleTraceContext,
  scalar: Expr,
  method: number,
  index: number
): void {
  const gate = ctx.extVoice("note.Gate");
  if (ctx.n.t === "voicereduce") {
    const res = emitReduceMasked(ctx, {
      src: scalar,
      gate,
      key: gate,
      mode: method,
      arg: ctx.n.all ? 1 : 0,
    });
    ctx.setOutput("Out", res.value);
    return;
  }
  const key = method < 2 ? ctx.extVoice("note.Pitch") : ctx.extVoice("note.__started");
  const res = emitReduceMasked(ctx, {
    src: scalar,
    gate,
    key,
    mode: method === 4 ? 14 : 10 + method,
    arg: method === 4 ? index : 0,
  });
  const selBuf = ctx.stateBuffer("vsSel", 1, [-1], true);
  selBuf.writeScalar(0, res.selected);
  ctx.setOutput("Out", res.value, { selectedSlot: selBuf.slot });
}

function traceStereoSumPoly(ctx: ModuleTraceContext, method: number): void {
  const { dsp, r } = ctx;
  const rm = sumReduceMethod(method);
  const outL = ctx.reduceVoices(r.In.kind === "stereo" ? r.In.l : r.In, rm);
  const outR = ctx.reduceVoices(r.In.kind === "stereo" ? r.In.r : r.In, rm);
  ctx.setStereoOutput("Out", outL, outR, dsp`(${outL} + ${outR}) * 0.5`);
}

function tracePacketReducerPoly(ctx: ModuleTraceContext, scalar: Expr): void {
  if (ctx.n.t === "excite") {
    const pkt = ctx.stateBuffer("excPkt", 33, undefined, true);
    ctx.setOutput("Out", emitPackAllLanes(ctx, scalar, pkt), { packetSlot: pkt.slot });
    return;
  }
  const pkt = ctx.stateBuffer("colPkt", 97, undefined, true);
  const count = emitPackHeldLanes(ctx, {
    val: scalar,
    gate: ctx.extVoice("note.Gate"),
    vel: ctx.extVoice("note.Velocity"),
    age: ctx.extVoice("note.__started"),
    pktBuf: pkt,
  });
  ctx.setOutput("Out", count, { packetSlot: pkt.slot });
}

const SIMPLE_REDUCE_METHODS: Readonly<Record<string, number>> = {
  voicecount: REDUCE_COUNT_POS,
  triggermerge: REDUCE_ANY_POS,
};

function tracePolyReducer(ctx: ModuleTraceContext): void {
  const { n, r } = ctx;
  const method = n.method ?? 0;
  const index = (n.index ?? 1) - 1;
  const scalar: Expr = r.In.kind === "stereo" ? r.In.mono : r.In;

  if (n.t === "stereosum") return traceStereoSumPoly(ctx, method);
  if (n.t === "voicesum") {
    ctx.setOutput("Out", ctx.reduceVoices(scalar, sumReduceMethod(method)));
    return;
  }
  if (n.t === "excite" || n.t === "collect") return tracePacketReducerPoly(ctx, scalar);
  const simpleRm = SIMPLE_REDUCE_METHODS[n.t];
  if (simpleRm !== undefined) {
    ctx.setOutput("Out", ctx.reduceVoices(scalar, simpleRm));
    return;
  }
  if (n.t === "gatereduce") return traceGateReducePoly(ctx, scalar, method, index);
  traceMaskedReducerPoly(ctx, scalar, method, index);
}

function traceReducer(ctx: ModuleTraceContext): void {
  if (!ctx.r.In.poly) {
    traceNonPolyFallback(ctx);
    return;
  }
  tracePolyReducer(ctx);
}

export const voiceModules = Object.fromEntries(
  Object.entries(reductions).map(([key, [name, input, output, , description]]) => [
    key,
    {
      name,
      inputs: { In: key === "voicereduce" ? ["cv", "velocity"] : [input] },
      outputs: { Out: output },
      params: {},
      color: "#ffd083",
      description,
      prepare: () => () => {},
      trace: traceReducer,
    },
  ])
);

export function signature(n: ModuleNode, d: any) {
  if (d.signature) return d.signature(n, d);
  if (n.t !== "voiceselect") return d;
  const type = n.domain ?? "pitch";
  return { ...d, inputs: { In: [type] }, outputs: { Out: type } };
}

export function dependencies(g: Patch) {
  return [
    ...g.wires,
    ...g.mods.flatMap((m: Mapping) =>
      m.via
        ? [
            [m.src, m.dest],
            [m.via, m.dest],
          ]
        : [[m.src, m.dest]]
    ),
  ];
}

export const owner = (k: string) => k.split(".")[0];

export function polyPort(poly: any, key: string) {
  const id = owner(key);
  return poly.has(id) && !poly.single?.has(key);
}

function validateScopeNode(n: ModuleNode, poly: Set<string> & { single: Set<string> }): void {
  if (
    ["summer", "strips", "sendin", "sendout", "kit", "instout"].includes(n.t) &&
    n.scope === "voice"
  ) {
    throw Error("This module runs once after summation.");
  }
  const def = extensions[n.t];
  for (const k of def?.sharedOutputs || []) poly.single.add(n.id + "." + k);
  if (def?.global && n.scope === "voice") throw Error("Clock has project scope");
  if (def?.perVoice && n.scope === "shared") throw Error("This module requires voice lanes");
  if (def?.perVoice) poly.add(n.id);
  if (!["auto", "voice", "shared"].includes(n.scope ?? "auto")) throw Error("Invalid voice scope");
  if (isBoundary(n)) {
    const methodOk = Number.isInteger(n.method ?? 0) && Boolean(reductions[n.t][3][n.method ?? 0]);
    const indexVal = n.index ?? 1;
    const idxOk = Number.isInteger(indexVal) && indexVal >= 1 && indexVal <= 32;
    if (n.scope === "voice" || !methodOk || !domains.includes(n.domain ?? "pitch") || !idxOk) {
      throw Error("Invalid reduction settings");
    }
  } else if (AUTO_SUM_ANALYSIS.has(n.t)) {
    // Analysis modules always run once (shared) and auto-sum polyphonic inputs.
  } else if (n.t === "clip" || n.scope === "voice") {
    poly.add(n.id);
  }
  if (n.t === "clip" && n.scope === "shared") throw Error("Clip supplies per-voice notes");
  if (
    n.local &&
    (!["osc", "osc3", "complex", "terrain", "wavetable"].includes(n.t) ||
      ![1, 2, 3, 4, 5, 6, 7, 8].includes(n.local.count) ||
      !Number.isFinite(n.local.cents) ||
      n.local.cents < 0 ||
      n.local.cents > 100)
  ) {
    throw Error("Invalid oscillator unison");
  }
}

const SHARED_MIX_TERMINALS = new Set(["summer", "strips", "sendin", "sendout", "kit", "instout"]);

function assertSharedInputAllowed(g: Patch, n: ModuleNode, src: string, dest: string): boolean {
  if (SHARED_MIX_TERMINALS.has(n.t)) {
    if (g.wires.some(([a, b]) => a === src && b === dest)) return false;
    throw Error("Reduce per-voice modulation before mapping a shared control.");
  }
  if (extensions[n.t]?.sharedInputs?.includes(dest.split(".")[1])) {
    throw Error("This input requires a shared signal. Reduce voices first.");
  }
  return true;
}

function isAutoSumWire(g: Patch, n: ModuleNode, src: string, dest: string): boolean {
  const autoSum = AUTO_SUM_ANALYSIS.has(n.t) || (n.t === "scope" && n.scope === "shared");
  return autoSum && g.wires.some(([a, b]) => a === src && b === dest);
}

function propagatePolyEdge(
  g: Patch,
  poly: Set<string> & { single: Set<string> },
  nodes: Map<string, ModuleNode>,
  src: string,
  dest: string
): boolean {
  const id = owner(dest);
  const n = nodes.get(id);
  if (!n || !polyPort(poly, src) || isBoundary(n) || isAutoSumWire(g, n, src, dest)) return false;
  if (!assertSharedInputAllowed(g, n, src, dest) || poly.has(id)) return false;
  if (n.scope === "shared") {
    throw Error(
      dest +
        " needs a shared signal. Insert Voice Sum / Stereo Sum (under Voices), click “Combine voices → Shared” in module options, or select Auto."
    );
  }
  poly.add(id);
  return true;
}

export function resolve(g: Patch) {
  const poly = Object.assign(new Set(["note"]), { single: new Set<string>() });
  const nodes = new Map<string, ModuleNode>();
  const edges = dependencies(g);

  for (const n of g.nodes) {
    validateScopeNode(n, poly);
    nodes.set(n.id, n);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const [src, dest] of edges) {
      if (propagatePolyEdge(g, poly, nodes, src, dest)) changed = true;
    }
  }
  return poly;
}
