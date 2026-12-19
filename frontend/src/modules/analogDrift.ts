import type { Expr, LiveAnalogExprs, ModuleTraceContext } from "../engine/dsp/types";

function hashSeed(id: string, slot: number, copy: number, salt: number): number {
  let h =
    (2166136261 ^ Math.imul(slot + 1, 374761393) ^ Math.imul(copy + 1, 668265263) ^ salt) >>> 0;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x6d2b79f5;
}

function signedHash(seed: number): number {
  let x = seed >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x / 2147483648 - 1;
}

function buildAnalogTrimTable(
  nodeId: string,
  lanes: number,
  unison: number,
  poly: boolean,
  copySalt = 0
): { pitch: Float64Array; cut: Float64Array; res: Float64Array; freePhase: Float64Array } {
  const total = poly ? Math.ceil(lanes / 4) * 4 : 1;
  const u = Math.max(1, unison);
  const pitch = new Float64Array(total);
  const cut = new Float64Array(total);
  const res = new Float64Array(total);
  const freePhase = new Float64Array(total);
  for (let lane = 0; lane < total; lane++) {
    const slot = poly ? Math.floor(lane / u) : 0;
    const copy = (poly ? lane % u : 0) + copySalt;
    const seed = hashSeed(nodeId, slot, copy, 0x9e3779b9);
    pitch[lane] = signedHash(seed ^ 0x13579bdf);
    cut[lane] = signedHash(seed ^ 0x2468ace0);
    res[lane] = signedHash(seed ^ 0x55aa55aa);
    freePhase[lane] = ((seed >>> 8) & 0xffff) / 65536;
  }
  return { pitch, cut, res, freePhase };
}

export interface TracedAnalogDrift {
  readonly analog: LiveAnalogExprs;
  readonly pitchSemi: Expr;
  readonly cutoffFactor: Expr;
  readonly resOffset: Expr;
  readonly freePhase: Expr;
}

export function traceAnalogDrift(
  ctx: ModuleTraceContext,
  tagPrefix: string,
  isFilter: boolean,
  existingAnalog?: LiveAnalogExprs,
  copySalt = 0
): TracedAnalogDrift {
  const { dsp, sr, poly, activeLanes, unison, n } = ctx;
  const analog = existingAnalog ?? ctx.analog(isFilter);
  const trims = buildAnalogTrimTable(n.id, activeLanes, unison, poly, copySalt);
  const trimPitch = ctx.state(`${tagPrefix}:trimP`, trims.pitch, null).read();
  const trimCut = ctx.state(`${tagPrefix}:trimC`, trims.cut, null).read();
  const trimRes = ctx.state(`${tagPrefix}:trimR`, trims.res, null).read();
  const freePhase = ctx.state(`${tagPrefix}:freePh`, trims.freePhase, null).read();

  const rngSt = ctx.state(`${tagPrefix}:rng`, 0, null);
  const slowSt = ctx.state(`${tagPrefix}:slow`, 0, null);
  const medSt = ctx.state(`${tagPrefix}:med`, 0, null);
  const wanderSt = ctx.state(`${tagPrefix}:wander`, 0, null);

  const blockRate = Math.max(100, sr / 64);
  const slowAlpha = 1 - Math.exp((-2 * Math.PI * 0.16) / blockRate);
  const medAlpha = 1 - Math.exp((-2 * Math.PI * 0.95) / blockRate);

  const b = ctx.builder;
  const zeroS1 = b.constExpr(0, false);
  const halfS1 = b.constExpr(0.5, false);

  ctx.tick16([], () => {
    const stepWander = () => {
      const white = rngSt.noise();
      const nextSlow = dsp`${slowSt.read()} + ${slowAlpha} * (${white} - ${slowSt.read()})`;
      const nextMed = dsp`${medSt.read()} + ${medAlpha} * (${white} - ${medSt.read()})`;
      slowSt.write(nextSlow);
      medSt.write(nextMed);
      wanderSt.write(dsp`clamp(${nextSlow} * 2.6 + ${nextMed} * 0.85, -1, 1)`);
      return zeroS1;
    };
    const clearWander = () => {
      wanderSt.write(0);
      return zeroS1;
    };
    b.emitLazyGtS1(
      analog.on,
      halfS1,
      () => b.emitLazyGtS1(analog.drift, zeroS1, stepWander, () => zeroS1),
      clearWander
    );
  });

  const wander = wanderSt.read();
  const zero = b.constExpr(0);
  const one = b.constExpr(1);
  const pitchSemi = isFilter
    ? zero
    : b.emitLazyGtS1(
        analog.on,
        halfS1,
        () => dsp`${trimPitch} * 0.15 * ${analog.tol} + ${wander} * 0.11 * ${analog.drift}`,
        () => zero
      );
  const cutoffFactor = !isFilter
    ? one
    : b.emitLazyGtS1(
        analog.on,
        halfS1,
        () => dsp`exp2(${trimCut} * 0.16 * ${analog.tol} + ${wander} * 0.09 * ${analog.drift})`,
        () => one
      );
  const resOffset = !isFilter
    ? zero
    : b.emitLazyGtS1(
        analog.on,
        halfS1,
        () => dsp`${trimRes} * 0.05 * ${analog.tol}`,
        () => zero
      );
  return { analog, pitchSemi, cutoffFactor, resOffset, freePhase };
}
