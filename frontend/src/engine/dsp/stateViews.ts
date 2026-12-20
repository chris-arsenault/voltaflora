// How node state held in kernel memory appears to displays and voice hosts. A view is plain data so
// a compiled program can cross threads.

import type { DspKernelHandle } from "../../audio/wasmInstance";

export interface StateAccess {
  get(cells: Float64Array, kernel: DspKernelHandle): unknown;
  set?(cells: Float64Array, value: unknown): void;
}

export interface CopyCell {
  readonly idx: number;
  readonly slot: number;
  readonly poly: boolean;
}

const ENV_STAGES = ["Idle", "Attack", "Decay", "Sustain", "Release"];

const isOn = (cells: Float64Array, at: number) => (cells[at] ?? 0) > 0.5;

const VIEWS = {
  /** A single writable number. */
  scalar: (): StateAccess => ({
    get: (s) => s[0] ?? 0,
    set: (s, v) => {
      if (s.length > 0) s[0] = Number(v);
    },
  }),
  cell: (at: number, fallback = 0): StateAccess => ({ get: (s) => s[at] ?? fallback }),
  flag: (at: number): StateAccess => ({ get: (s) => isOn(s, at) }),
  /** A writable boolean in the first cell. */
  toggle: (): StateAccess => ({
    get: (s) => isOn(s, 0),
    set: (s, v) => {
      s[0] = v ? 1 : 0;
    },
  }),
  cells: (from: number, to: number): StateAccess => ({ get: (s) => s.subarray(from, to) }),
  snapshot: (from: number, to: number): StateAccess => ({ get: (s) => s.slice(from, to) }),
  text: (value: string): StateAccess => ({ get: () => value }),
  envelopeStage: (): StateAccess => ({
    get: (s) => ENV_STAGES[Math.max(0, Math.min(4, s[0] | 0))] ?? "Idle",
    set: (s, v) => {
      s[0] = Math.max(0, ENV_STAGES.indexOf(v as string));
    },
  }),
  scopeHead: (): StateAccess => ({
    get: (s) => s[0] ?? 0,
    set: (s, v) => {
      s[0] = Number(v) & 511;
    },
  }),
  filterCut: (): StateAccess => ({ get: (s) => ({ cut: s[0] ?? 0 }) }),
  sampleLength: (at: number): StateAccess => ({
    get: (s) => {
      const length = Math.max(1, s[at] ?? 1);
      return { left: { length }, right: { length } };
    },
  }),
  bernoulliOdds: (): StateAccess => ({
    get: (s) => ((s[0] ?? 0) === 0 || (s[7] ?? -1) < 0 ? null : s[7]),
  }),
  voicePool: (capacity: number): StateAccess => ({
    get: (s) =>
      Array.from({ length: capacity }, (_, j) => {
        const b = 4 + j * 5;
        return {
          pitch: s[b] ?? 60,
          vel: s[b + 1] ?? 0,
          start: s[b + 2] ?? -1,
          gate: s[b + 3] ?? 0,
          trigger: s[b + 4] ?? 0,
        };
      }),
  }),
  /** Phases of a node's local unison copies, found from the anchor copy's lane. */
  copies: (items: readonly CopyCell[]): StateAccess => ({
    get: (s, kernel) => {
      const [anchor] = items;
      const base = kernel.stateSlotView(anchor.slot);
      const lane = anchor.poly && base.byteLength > 0 ? (s.byteOffset - base.byteOffset) >> 3 : 0;
      const out: Array<{ a: number } | undefined> = [];
      for (const c of items) {
        out[c.idx] = { a: kernel.stateSlotView(c.slot)[c.poly ? Math.max(0, lane) : 0] ?? 0 };
      }
      return out;
    },
  }),
};

type Views = typeof VIEWS;

/** A view name followed by its arguments, such as `["cell", 3]`. */
export type StateView = {
  [K in keyof Views]: readonly [K, ...Parameters<Views[K]>];
}[keyof Views];

export function openStateView([name, ...args]: StateView): StateAccess {
  return (VIEWS[name] as (...a: readonly unknown[]) => StateAccess)(...args);
}
