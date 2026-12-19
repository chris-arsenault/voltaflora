import type { KernelContext, ModuleDefinition, ModuleNode, Parameter } from "../engine/model";
import { clamp } from "../engine/values";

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

interface BoundBusInput {
  cell: { v: number; l?: number; r?: number };
  stereo: boolean;
}

interface BoundBusLane {
  ins: BoundBusInput[];
  outMono: { v: number };
  outPair: { v: number; l?: number; r?: number };
  levelKey: string;
}

function prepareBus({ n, r, o, p }: KernelContext): () => void {
  const lanes = normalizeBusLanes(n.lanes);
  const bound: BoundBusLane[] = lanes.map((lane, idx) => {
    const prefix = "L" + (idx + 1);
    const ins: BoundBusInput[] = [];
    for (let j = 1; j <= lane.inputs; j++) {
      const cell = r[prefix + "In" + j];
      if (cell) {
        ins.push({ cell, stereo: cell.contract?.domain === "stereo" });
      }
    }
    return {
      ins,
      outMono: o[prefix + "Out"],
      outPair: o[prefix + "Pair"],
      levelKey: prefix + "Level",
    };
  });

  return () => {
    for (let i = 0; i < bound.length; i++) {
      const lane = bound[i];
      const gain = p[lane.levelKey] ?? 1;
      let sumV = 0;
      let sumL = 0;
      let sumR = 0;
      for (let j = 0; j < lane.ins.length; j++) {
        const src = lane.ins[j];
        if (src.stereo) {
          const l = src.cell.l ?? 0;
          const right = src.cell.r ?? 0;
          sumL += l;
          sumR += right;
          sumV += (l + right) * 0.5;
        } else {
          const v = src.cell.v;
          sumV += v;
          sumL += v;
          sumR += v;
        }
      }
      const outL = clamp(sumL * gain, -16, 16);
      const outR = clamp(sumR * gain, -16, 16);
      lane.outMono.v = clamp(sumV * gain, -16, 16);
      lane.outPair.l = outL;
      lane.outPair.r = outR;
      lane.outPair.v = (outL + outR) * 0.5;
    }
  };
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
    prepare: prepareBus,
  },
};
