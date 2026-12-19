import { REDUCE_EQUAL_POWER } from "../../audio/wasmAbi";
import { canBypass } from "../bypass";
import type { ModuleNode } from "../model";
import { createDspTag } from "./expr";
import type { ProgramBuilder } from "./program";
import type {
  DspArg,
  Expr,
  ModuleTraceContext,
  PortExpr,
  StereoExpr,
  TracedModuleFn,
} from "./types";

export const BYPASS_OUTPUTS: Readonly<Record<string, readonly string[]>> = {
  filter: ["Out", "High", "Band", "Notch"],
  delay: ["Out"],
  fold: ["Out"],
  vca: ["Out"],
  resonator: ["Out"],
  lpg: ["Out"],
  stereofilter: ["Out"],
  reverb: ["Out"],
  chorus: ["Out"],
  phaser: ["Out"],
  syncdelay: ["Out"],
  echo: ["Wet"],
  ensemble: ["Out"],
  tape: ["Out", "Mono"],
  drive: ["Out", "Mono"],
  amp: ["Out", "Mono"],
  wah: ["Out", "Mono"],
  flanger: ["Out"],
  tremolo: ["Out", "Mono"],
  rotary: ["Out"],
  convolver: ["Out"],
  compressor: ["Out", "Mono"],
  eq: ["Out", "Mono"],
  pitchshift: ["Out"],
  ringmod: ["Out", "Mono"],
  bitcrush: ["Out", "Mono"],
  trancegate: ["Out", "Mono"],
  stutter: ["Out", "Mono"],
  map: ["Out"],
  slew: ["Out"],
};

export function makeStereoPort(
  b: ProgramBuilder,
  poly: boolean,
  l: Expr,
  r: Expr,
  monoOverride?: Expr,
  explicitStereo = true
): StereoExpr {
  const dsp = createDspTag(b);
  const mono = monoOverride ?? dsp`(${l} + ${r}) * 0.5`;
  return { kind: "stereo", poly, l, r, mono, explicitStereo };
}

export function makeZeroPort(
  b: ProgramBuilder,
  domain: string,
  poly: boolean,
  fallback = 0
): PortExpr {
  const c = b.constExpr(fallback, poly);
  return domain === "stereo"
    ? { kind: "stereo", poly, l: c, r: c, mono: c, explicitStereo: false }
    : c;
}

export function exprScalar(port: PortExpr): Expr {
  return port.kind === "stereo" ? port.mono : port;
}

export function extractAttackExpr(
  b: ProgramBuilder,
  port: PortExpr | undefined,
  poly: boolean
): Expr {
  if (port && port.kind === "expr" && port.attack) {
    return b.coerceArg(port.attack, poly);
  }
  return b.constExpr(0, poly);
}

export function extractPeriodExpr(
  b: ProgramBuilder,
  port: PortExpr | undefined,
  poly: boolean
): Expr {
  if (port && port.kind === "expr" && port.period) {
    return b.coerceArg(port.period, poly);
  }
  return b.constExpr(0, poly);
}

function crossfadePort(
  b: ProgramBuilder,
  cur: PortExpr,
  inPort: PortExpr,
  outDomain: string,
  mix: Expr,
  poly: boolean
): PortExpr {
  const dsp = createDspTag(b);
  if (outDomain === "stereo" && cur.kind === "stereo") {
    const dryL = inPort.kind === "stereo" ? inPort.l : inPort;
    const dryR = inPort.kind === "stereo" ? inPort.r : inPort;
    return makeStereoPort(
      b,
      poly,
      dsp`lerp(${cur.l}, ${dryL}, ${mix})`,
      dsp`lerp(${cur.r}, ${dryR}, ${mix})`
    );
  }
  return dsp`lerp(${exprScalar(cur)}, ${exprScalar(inPort)}, ${mix})`;
}

export function applySmoothBypass(
  b: ProgramBuilder,
  n: ModuleNode,
  inPort: PortExpr | undefined,
  outputs: Map<string, PortExpr>,
  outDomains: Record<string, string>,
  segPoly: boolean
): void {
  const keys = canBypass(n.t) ? BYPASS_OUTPUTS[n.t] : undefined;
  if (!keys?.length) return;
  const bypassFlag = b.defineBypassControl(n.id, Boolean(n.bypass));
  const dryState = b.allocStateVar(n.id, "__bypass_dry", segPoly, n.bypass ? 1 : 0, "dry");
  const dsp = createDspTag(b);
  const step = 1 / (0.006 * b.sr);
  const prevDry = dryState.read();
  const mix = dsp`${bypassFlag} > 0.5 ? min(1, ${prevDry} + ${step}) : max(0, ${prevDry} - ${step})`;
  dryState.write(mix);
  if (!inPort) return;
  for (const key of keys) {
    const cur = outputs.get(key);
    if (cur) outputs.set(key, crossfadePort(b, cur, inPort, outDomains[key], mix, segPoly));
  }
}

export function foldPolyPortToStereo(
  b: ProgramBuilder,
  port: PortExpr,
  upstreamDomain: string,
  unison: number,
  getLeftPoly: () => Expr,
  getRightPoly: () => Expr
): { l: Expr; r: Expr; stereo: boolean } {
  const isUpstreamStereo =
    upstreamDomain === "stereo" || (port.kind === "stereo" && Boolean(port.explicitStereo));
  if (!port.poly) {
    const l = port.kind === "stereo" ? port.l : port;
    const r = port.kind === "stereo" ? port.r : port;
    return { l, r, stereo: isUpstreamStereo };
  }
  let polyL!: Expr;
  let polyR!: Expr;
  b.beginSampleSegment(true, () => {
    const dsp = createDspTag(b);
    const rawL = port.kind === "stereo" ? port.l : port;
    const rawR = port.kind === "stereo" ? port.r : port;
    polyL = dsp`${rawL} * ${getLeftPoly()}`;
    polyR = dsp`${rawR} * ${getRightPoly()}`;
  });
  return {
    l: b.emitReduceVoices(polyL, REDUCE_EQUAL_POWER),
    r: b.emitReduceVoices(polyR, REDUCE_EQUAL_POWER),
    stereo: isUpstreamStereo || unison > 1,
  };
}

export function registerDecayingMeter(b: ProgramBuilder, key: string, absVal: DspArg): void {
  b.beginSampleSegment(false, () => {
    const dsp = createDspTag(b);
    const st = b.allocStateVar("__meters", key, false, 0, null);
    const prev = st.read();
    st.write(dsp`max(${b.coerceArg(absVal, false)}, ${prev} * 0.9997)`);
    b.meterSlots.set(key, { slot: st.slot, offset: 0 });
  });
}

export function buildPitchedPhaseInit(
  activeLanes: number,
  unison: number,
  phaseSpread: number,
  copyOffset = 0
): Float64Array | number {
  if (unison <= 1 && copyOffset === 0) return copyOffset;
  const totalLanes = Math.ceil(activeLanes / 4) * 4;
  const arr = new Float64Array(totalLanes);
  const u = Math.max(1, unison);
  for (let lane = 0; lane < totalLanes; lane++) {
    const seed = u > 1 ? phaseSpread * ((lane % u) / u) : 0;
    arr[lane] = (seed + copyOffset) % 1;
  }
  return arr;
}

function accumulatePortSum(
  b: ProgramBuilder,
  accum: Map<string, PortExpr>,
  copyOutputs: Map<string, PortExpr>
): void {
  const dsp = createDspTag(b);
  for (const [k, v] of copyOutputs) {
    const prev = accum.get(k);
    if (!prev) {
      accum.set(k, v);
    } else if (prev.kind === "stereo" && v.kind === "stereo") {
      accum.set(k, makeStereoPort(b, v.poly, dsp`${prev.l} + ${v.l}`, dsp`${prev.r} + ${v.r}`));
    } else {
      accum.set(k, dsp`${exprScalar(prev)} + ${exprScalar(v)}`);
    }
  }
}

function divideAccumOutputs(
  b: ProgramBuilder,
  accum: Map<string, PortExpr>,
  count: number,
  outMap: Map<string, PortExpr>
): void {
  const dsp = createDspTag(b);
  for (const [k, sumPort] of accum) {
    if (sumPort.kind === "stereo") {
      outMap.set(
        k,
        makeStereoPort(b, sumPort.poly, dsp`${sumPort.l} / ${count}`, dsp`${sumPort.r} / ${count}`)
      );
    } else {
      outMap.set(k, dsp`${sumPort} / ${count}`);
    }
  }
}

function bindCopyStateList(
  b: ProgramBuilder,
  nodeId: string,
  copySlotList: Array<{ idx: number; slot: number; poly: boolean }>
): void {
  const anchor = copySlotList[0];
  if (!anchor) return;
  b.bindStateProperty(
    nodeId,
    "copies",
    { slot: anchor.slot, poly: anchor.poly, perLaneLen: 1 },
    {
      get: (slice, kernel) => {
        const anchorBase = kernel.stateSlotView(anchor.slot);
        const lane =
          anchor.poly && anchorBase.byteLength > 0
            ? Math.max(0, (slice.byteOffset - anchorBase.byteOffset) >> 3)
            : 0;
        const arr: Array<{ a: number } | undefined> = [];
        for (const item of copySlotList) {
          arr[item.idx] = { a: kernel.stateSlotView(item.slot)[item.poly ? lane : 0] ?? 0 };
        }
        return arr;
      },
    }
  );
}

export function runWithLocalUnison(
  b: ProgramBuilder,
  n: ModuleNode,
  baseCtx: ModuleTraceContext,
  nodeOutputs: Map<string, PortExpr>,
  trace: TracedModuleFn,
  phaseSpread: number
): void {
  const count = n.local?.count ?? 1;
  if (count <= 1) {
    trace(baseCtx);
    return;
  }
  const cents = n.local?.cents ?? 0;
  const dsp = baseCtx.dsp;
  const accum = new Map<string, PortExpr>();
  const copySlotList: Array<{ idx: number; slot: number; poly: boolean }> = [];

  for (let i = 0; i < count; i++) {
    const off = (((2 * i) / (count - 1) - 1) * cents) / 100;
    const copyOutputs = new Map<string, PortExpr>();
    const basePitch = baseCtx.r.Pitch ? exprScalar(baseCtx.r.Pitch) : b.constExpr(48, baseCtx.poly);
    const prefix = i === 0 ? "" : `copy${i}:`;
    const subCtx: ModuleTraceContext = {
      ...baseCtx,
      r: { ...baseCtx.r, Pitch: dsp`${basePitch} + ${off}` },
      setOutput: (port, val, meta) =>
        copyOutputs.set(port, b.withMeta(b.coerceArg(val, baseCtx.poly), meta)),
      setStereoOutput: (port, l, r, mono, explicit) =>
        copyOutputs.set(
          port,
          makeStereoPort(
            b,
            baseCtx.poly,
            b.coerceArg(l, baseCtx.poly),
            b.coerceArg(r, baseCtx.poly),
            mono !== undefined ? b.coerceArg(mono, baseCtx.poly) : undefined,
            explicit
          )
        ),
      state: (tag, initial = 0, bindProp = tag) => {
        const initVal =
          tag === "a" && initial === 0
            ? buildPitchedPhaseInit(b.activeLanes, baseCtx.unison, phaseSpread, i / count)
            : initial;
        const sv = b.allocStateVar(
          n.id,
          `${prefix}${tag}`,
          baseCtx.poly,
          initVal,
          i === 0 ? bindProp : null
        );
        if (i > 0 && tag === "a") copySlotList.push({ idx: i, slot: sv.slot, poly: baseCtx.poly });
        return sv;
      },
      stateBuffer: (tag, len, init, forceShared) =>
        b.allocStateBuffer(n.id, `${prefix}${tag}`, forceShared ? false : baseCtx.poly, len, init),
      bindState: (prop, target, accessor) => {
        if (i === 0) baseCtx.bindState(prop, target, accessor);
      },
    };
    trace(subCtx);
    accumulatePortSum(b, accum, copyOutputs);
  }
  divideAccumOutputs(b, accum, count, nodeOutputs);
  bindCopyStateList(b, n.id, copySlotList);
}
