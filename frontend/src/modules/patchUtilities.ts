import type { Expr, ModuleTraceContext } from "../engine/dsp/types";
import type { ModuleDefinition, ModuleNode, Parameter } from "../engine/model";
import { clamp } from "../engine/values";
import { portScalar } from "./dspHelpers";

export interface BusLane {
  name: string;
  inputs: number;
}

export const MAX_BUS_LANES = 8;
export const MAX_BUS_INPUTS = 8;
export const MAX_NOTES_LENGTH = 8192;

export const DEFAULT_NOTES_TEXT =
  "## Patch Notes\n\nDescribe signal routing, macro controls, or performance cues.";

export const DEFAULT_BUS_LANES: BusLane[] = [
  { name: "Lane A", inputs: 2 },
  { name: "Lane B", inputs: 2 },
];

const BUS_SIGNAL_DOMAINS = ["audio", "stereo", "cv", "pitch", "gate", "trigger", "velocity"];
const BUS_LEVEL_SPEC: Parameter = [0, 2, 1, "×"];

export function defaultLaneName(index: number): string {
  return "Lane " + String.fromCharCode(65 + (index % 26));
}

export function normalizeBusLanes(raw: unknown): BusLane[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    return DEFAULT_BUS_LANES.map((l) => ({ ...l }));
  }
  const count = Math.min(MAX_BUS_LANES, raw.length);
  const out: BusLane[] = [];
  for (let i = 0; i < count; i++) {
    const item = raw[i] as Partial<BusLane> | undefined;
    const rawName = typeof item?.name === "string" ? item.name.trim() : "";
    const name = (rawName || defaultLaneName(i)).slice(0, 24);
    const rawInputs = typeof item?.inputs === "number" ? Math.round(item.inputs) : 2;
    const inputs = clamp(Number.isFinite(rawInputs) ? rawInputs : 2, 1, MAX_BUS_INPUTS);
    out.push({ name, inputs });
  }
  return out;
}

function validLaneName(val: unknown): boolean {
  return typeof val === "string" && val.trim().length >= 1 && val.length <= 24;
}

function validLaneInputs(val: unknown): boolean {
  return typeof val === "number" && Number.isInteger(val) && val >= 1 && val <= MAX_BUS_INPUTS;
}

function isValidBusLane(item: unknown): boolean {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  const lane = item as Record<string, unknown>;
  if (Object.keys(lane).some((k) => k !== "name" && k !== "inputs")) return false;
  return validLaneName(lane.name) && validLaneInputs(lane.inputs);
}

export function validBusLanes(raw: unknown): boolean {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_BUS_LANES) return false;
  return raw.every(isValidBusLane);
}

export function validNotesNode(n: ModuleNode): boolean {
  const textOk =
    n.text === undefined || (typeof n.text === "string" && n.text.length <= MAX_NOTES_LENGTH);
  const wideOk = n.wide === undefined || typeof n.wide === "boolean";
  return textOk && wideOk;
}

export function busPortNames(lanes: BusLane[]): {
  inputs: Record<string, string[]>;
  outputs: Record<string, string>;
  params: Record<string, Parameter>;
} {
  const inputs: Record<string, string[]> = {};
  const outputs: Record<string, string> = {};
  const params: Record<string, Parameter> = {};
  for (let i = 0; i < lanes.length; i++) {
    const prefix = "L" + (i + 1);
    for (let j = 1; j <= lanes[i].inputs; j++) {
      inputs[prefix + "In" + j] = BUS_SIGNAL_DOMAINS;
    }
    outputs[prefix + "Out"] = "audio";
    outputs[prefix + "Pair"] = "stereo";
    params[prefix + "Level"] = BUS_LEVEL_SPEC;
  }
  return { inputs, outputs, params };
}

export function syncBusParams(node: ModuleNode): void {
  const lanes = normalizeBusLanes(node.lanes);
  node.lanes = lanes;
  const nextParams: Record<string, number> = {};
  for (let i = 0; i < lanes.length; i++) {
    const key = "L" + (i + 1) + "Level";
    nextParams[key] = Number.isFinite(node.p?.[key]) ? node.p[key] : 0.5;
  }
  node.p = nextParams;
}

function traceBus(ctx: ModuleTraceContext): void {
  const { dsp, n, r, p } = ctx;
  const lanes = normalizeBusLanes(n.lanes);
  const zero = ctx.builder.constExpr(0);
  for (let idx = 0; idx < lanes.length; idx++) {
    const prefix = "L" + (idx + 1);
    const gain = p[prefix + "Level"] ?? ctx.builder.constExpr(1);
    let sumV: Expr = zero;
    let sumL: Expr = zero;
    let sumR: Expr = zero;
    for (let j = 1; j <= lanes[idx].inputs; j++) {
      const port = r[prefix + "In" + j];
      if (!port) continue;
      if (port.kind === "stereo") {
        sumL = dsp`${sumL} + ${port.l}`;
        sumR = dsp`${sumR} + ${port.r}`;
        sumV = dsp`${sumV} + (${port.l} + ${port.r}) * 0.5`;
      } else {
        const v = portScalar(port);
        sumV = dsp`${sumV} + ${v}`;
        sumL = dsp`${sumL} + ${v}`;
        sumR = dsp`${sumR} + ${v}`;
      }
    }
    const outL = dsp`clamp(${sumL} * ${gain}, -16, 16)`;
    const outR = dsp`clamp(${sumR} * ${gain}, -16, 16)`;
    const outMono = dsp`clamp(${sumV} * ${gain}, -16, 16)`;
    ctx.setOutput(prefix + "Out", outMono);
    ctx.setStereoOutput(prefix + "Pair", outL, outR, dsp`(${outL} + ${outR}) * 0.5`);
  }
}

const defaultBusPorts = busPortNames(DEFAULT_BUS_LANES);

export const patchUtilities: Record<string, ModuleDefinition> = {
  notes: {
    name: "Patch Notes",
    color: "#c8d9e6",
    global: true,
    inputs: {},
    outputs: {},
    params: {},
    display: { kind: "fixed", ports: [] },
    description:
      "Document a patch with Markdown notes. Edit plain ASCII text, render formatted headings and tables, and toggle single-card or full-row width.",
    prepare: () => () => {},
    trace: () => {},
  },
  bus: {
    name: "Patch Bus",
    color: "#8fe3cf",
    inputs: defaultBusPorts.inputs,
    outputs: defaultBusPorts.outputs,
    params: defaultBusPorts.params,
    display: { kind: "fixed", ports: [] },
    description:
      "Full-width horizontal rack separator with independent named lanes. Each lane sums arbitrary inputs into mono/CV and stereo outputs.",
    signature(n: ModuleNode, d: ModuleDefinition) {
      return { ...d, ...busPortNames(normalizeBusLanes(n.lanes)) };
    },
    prepare: () => () => {},
    trace: traceBus,
  },
};
