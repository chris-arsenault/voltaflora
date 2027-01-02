import type { Expr, ModuleTraceContext } from "../engine/dsp/types";

const MOD = 2147483647;
const MULT = 48271;

export interface SeededRngStep {
  u1: Expr;
  u2: Expr;
  u3: Expr;
  u4: Expr;
}

/**
 * Bit-exact deterministic Park-Miller LCG in IEEE 754 float64.
 * Advances when `advance > 0.5` and re-seeds when `seed` changes or `reset > 0.5`.
 */
export function traceSeededRng(
  ctx: ModuleTraceContext,
  tag: string,
  seed: Expr,
  advance: Expr,
  reset?: Expr
): SeededRngStep {
  const { dsp } = ctx;
  const st = ctx.state(`${tag}S`, 0, null);
  const lastSeedSt = ctx.state(`${tag}Last`, -1, null);

  const seedInt = dsp`max(1, floor(abs(${seed})))`;
  const seedInit = dsp`((${seedInt} * 16807) % ${MOD}) + 1`;
  const seedChanged = dsp`abs(${seedInt} - ${lastSeedSt.read()}) > 0.5 ? 1 : 0`;
  const doReset = reset
    ? dsp`(${seedChanged} + (${reset} > 0.5 ? 1 : 0)) > 0.5 ? 1 : 0`
    : seedChanged;
  lastSeedSt.write(seedInt);

  const cur = dsp`${doReset} > 0.5 ? ${seedInit} : max(1, ${st.read()})`;
  const s1 = dsp`(${cur} * ${MULT} + 1) % ${MOD}`;
  const s2 = dsp`(${s1} * ${MULT} + 1) % ${MOD}`;
  const s3 = dsp`(${s2} * ${MULT} + 1) % ${MOD}`;
  const s4 = dsp`(${s3} * ${MULT} + 1) % ${MOD}`;

  const next = dsp`${advance} > 0.5 ? ${s4} : ${cur}`;
  st.write(next);

  const inv = 1 / MOD;
  return {
    u1: dsp`${s1} * ${inv}`,
    u2: dsp`${s2} * ${inv}`,
    u3: dsp`${s3} * ${inv}`,
    u4: dsp`${s4} * ${inv}`,
  };
}
