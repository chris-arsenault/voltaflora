import type { Mapping, Parameter } from "../model";
import { resolveAnalog, type AnalogFilterCircuit } from "../../modules/analog";
import {
  MOD_SRC_BIPOLAR,
  MOD_SRC_HZ,
  MOD_SRC_INTEGER,
  MOD_SRC_PITCH,
  MOD_SRC_UNIPOLAR,
  MOD_SRC_VEL_RANGE,
  POLARITY_BIPOLAR,
  POLARITY_NATIVE,
  POLARITY_POSITIVE,
  TAPER_FADER,
  TAPER_LINEAR,
  TAPER_LOG,
  TAPER_QUAD,
  TAPER_SEND_GAIN,
} from "../../audio/wasmAbi";
import type { AnalogSlotGroup, Expr, LiveAnalogExprs, ParamExpr } from "./types";

const CIRCUIT_INDEX: Record<AnalogFilterCircuit, number> = {
  OTA: 0,
  Ladder: 1,
  MS20: 2,
  SEM: 3,
};

export function analogCircuitToIndex(circuit: AnalogFilterCircuit): number {
  return CIRCUIT_INDEX[circuit] ?? 0;
}

export function fnv1a64(text: string): [number, number] {
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < text.length; i++) {
    h = ((h ^ BigInt(text.charCodeAt(i))) * prime) & mask;
  }
  if (h === 0n) h = 1n;
  return [Number(h & 0xffffffffn) >>> 0, Number((h >> 32n) & 0xffffffffn) >>> 0];
}

export function resolveTaper(spec: Parameter): { taper: number; roundInt: boolean } {
  const [, , , unit, intFlag, logFlag] = spec;
  if (unit === "sendGain") return { taper: TAPER_SEND_GAIN, roundInt: false };
  if (unit === "fader") return { taper: TAPER_FADER, roundInt: false };
  let taper = TAPER_LINEAR;
  if (logFlag === "quad") taper = TAPER_QUAD;
  else if (logFlag) taper = TAPER_LOG;
  return { taper, roundInt: Boolean(intFlag) };
}

const FIXED_MOD_SOURCES: Record<string, [number, number, number]> = {
  integer: [MOD_SRC_INTEGER, 0, 1],
  hz: [MOD_SRC_HZ, 0, 1],
  gate: [MOD_SRC_UNIPOLAR, 0, 1],
  trigger: [MOD_SRC_UNIPOLAR, 0, 1],
};

function resolveVelocityRange(m: Mapping): [number, number, number] {
  if (m.low == null && m.high == null) return [MOD_SRC_UNIPOLAR, 0, 1];
  const lo = m.low ?? 0;
  const hi = m.high ?? 1;
  return [MOD_SRC_VEL_RANGE, lo, Math.max(1e-6, hi - lo)];
}

export function resolveModSourceKind(domain: string, m: Mapping): [number, number, number] {
  if (domain === "pitch") return [MOD_SRC_PITCH, m.center ?? 60, m.span ?? 60];
  if (domain === "velocity") return resolveVelocityRange(m);
  return FIXED_MOD_SOURCES[domain] ?? [MOD_SRC_BIPOLAR, 0, 1];
}

export function resolvePolarityCode(polarity?: string): number {
  if (polarity === "bipolar") return POLARITY_BIPOLAR;
  if (polarity === "positive") return POLARITY_POSITIVE;
  return POLARITY_NATIVE;
}

export interface ModRouteInput {
  modIdx: number;
  mapping: Mapping;
  srcExpr: Expr;
  srcDomain: string;
  sideExpr?: Expr;
  sideDomain?: string;
}

export const ROUTE_FLAG_SOURCE_POLY = 1;
export const ROUTE_FLAG_SIDE_POLY = 4;
export const PARAM_FLAG_POLY = 1 << 9;

export interface CompiledModRoute {
  modIdx: number;
  flags: number;
  srcReg: number;
  sideReg: number;
  curveConst: number;
  alphaConst: number;
  paramAConst: number;
  paramBConst: number;
}

function buildRouteFlags(r: ModRouteInput, srcKind: number, pol: number): number {
  let flags = (srcKind & 0xff) << 8;
  flags |= (pol & 0xff) << 16;
  if (r.srcExpr.poly) flags |= ROUTE_FLAG_SOURCE_POLY;
  if (r.sideExpr) flags |= 2;
  if (r.sideExpr?.poly) flags |= ROUTE_FLAG_SIDE_POLY;
  if (r.sideDomain === "pitch") flags |= 8;
  return flags;
}

export function encodeModRoute(
  r: ModRouteInput,
  sr: number,
  constIndex: (v: number) => number
): CompiledModRoute {
  const [srcKind, paramA, paramB] = resolveModSourceKind(r.srcDomain, r.mapping);
  const pol = resolvePolarityCode(r.mapping.polarity);
  const slewMs = r.mapping.slew ?? 0;
  const alpha = slewMs > 0 ? 1 - Math.exp(-1000 / (sr * slewMs)) : 1;
  return {
    modIdx: r.modIdx,
    flags: buildRouteFlags(r, srcKind, pol),
    srcReg: r.srcExpr.reg,
    sideReg: r.sideExpr?.reg ?? 0,
    curveConst: constIndex(r.mapping.curve ?? 1),
    alphaConst: constIndex(alpha),
    paramAConst: constIndex(paramA),
    paramBConst: constIndex(paramB),
  };
}

const UNIT_SPEC: Parameter = [0, 1, 0, ""];
const CIRCUIT_SPEC: Parameter = [0, 3, 0, "", 1];

export function encodeParameterEntry(
  spec: Parameter,
  baseNorm: number,
  routes: ModRouteInput[],
  sr: number,
  allocReg: (poly: boolean) => number,
  constIndex: (v: number) => number
): {
  paramEntry: {
    flags: number;
    minConst: number;
    maxConst: number;
    baseConst: number;
    outReg: number;
  };
  compiledRoutes: CompiledModRoute[];
  isPoly: boolean;
  outReg: number;
} {
  const isPoly = routes.some((r) => r.srcExpr.poly || Boolean(r.sideExpr?.poly));
  const { taper, roundInt } = resolveTaper(spec);
  const flags = (taper & 0xff) | (roundInt ? 1 << 8 : 0) | (isPoly ? PARAM_FLAG_POLY : 0);
  const outReg = allocReg(isPoly);
  return {
    paramEntry: {
      flags,
      minConst: constIndex(spec[0]),
      maxConst: constIndex(spec[1]),
      baseConst: constIndex(baseNorm),
      outReg,
    },
    compiledRoutes: routes.map((r) => encodeModRoute(r, sr, constIndex)),
    isPoly,
    outReg,
  };
}

export function buildAnalogControlGroup(
  defineParam: (spec: Parameter, baseNorm: number) => ParamExpr,
  rawAnalog: unknown,
  isFilter: boolean
): { exprs: LiveAnalogExprs; slots: AnalogSlotGroup } {
  const cfg = resolveAnalog(rawAnalog, isFilter);
  const on = defineParam(UNIT_SPEC, cfg.on ? 1 : 0);
  const tol = defineParam(UNIT_SPEC, cfg.tol);
  const drift = defineParam(UNIT_SPEC, cfg.drift);
  const warmth = defineParam(UNIT_SPEC, cfg.warmth);
  const circuit = defineParam(CIRCUIT_SPEC, analogCircuitToIndex(cfg.circuit) / 3);
  const track = defineParam(UNIT_SPEC, cfg.track);
  return {
    exprs: { on, tol, drift, warmth, circuit, track },
    slots: {
      on: on.paramSlot,
      tol: tol.paramSlot,
      drift: drift.paramSlot,
      warmth: warmth.paramSlot,
      circuit: circuit.paramSlot,
      track: track.paramSlot,
    },
  };
}
