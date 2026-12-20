import { agentTextToDocument } from "../documents/agentGzip";
import { composeDocument } from "../documents/componentGraph";
import { isExpression } from "../engine/expression";
import type { Mapping, ModuleNode, Session, Wire } from "../engine/model";
import { signature } from "../engine/voices";
import { FIXED_TYPES } from "../library/instrumentRack";
import { buildDocumentAuditionPlan } from "../library/listenDocument";
import { clamp, types } from "../modules/modules";
import { expressionColor } from "../views/views";
import type {
  EditableParamsSpec,
  EmbeddedRackProps,
  ExerciseBlueprint,
  ParamAccess,
  ParamRangeClamp,
  RackExercisePolicy,
} from "./types";

const LOCKED_PARAM: ParamAccess = { editable: false, min: 0, max: 1 };
const UNCLAMPED_PARAM: ParamAccess = { editable: true, min: 0, max: 1 };
const CORE_NOTE_SIGNALS = ["Pitch", "Gate", "Velocity", "Trigger"] as const;

const STRIP_COLORS: Readonly<Record<string, string>> = {
  Main: "#fc96b6",
  Inst2: "#86ccff",
  Inst3: "#d6a7ff",
  Inst4: "#ffd089",
  Drums: "#f8bb84",
};

function sanitizeClampRange(range: ParamRangeClamp): ParamAccess {
  const lo = clamp(Math.min(range[0], range[1]), 0, 1);
  const hi = clamp(Math.max(range[0], range[1]), lo, 1);
  return { editable: true, min: lo, max: hi };
}

function lookupParamMap(
  map: Readonly<Record<string, boolean | ParamRangeClamp>>,
  paramId: string
): ParamAccess {
  const [nodeId] = paramId.split(".");
  const entry = map[paramId] ?? map[`${nodeId}.*`] ?? map["*"];
  if (!entry) return LOCKED_PARAM;
  if (entry === true) return UNCLAMPED_PARAM;
  return sanitizeClampRange(entry);
}

function matchesParamList(list: readonly string[], paramId: string): boolean {
  const [nodeId] = paramId.split(".");
  return list.includes(paramId) || list.includes(`${nodeId}.*`) || list.includes("*");
}

export function getParamAccess(
  policy: RackExercisePolicy | undefined,
  paramId: string
): ParamAccess {
  const spec: EditableParamsSpec | undefined = policy?.editable?.params;
  if (!spec) return LOCKED_PARAM;
  if (Array.isArray(spec)) {
    return matchesParamList(spec, paramId) ? UNCLAMPED_PARAM : LOCKED_PARAM;
  }
  return lookupParamMap(spec as Readonly<Record<string, boolean | ParamRangeClamp>>, paramId);
}

export function clampParamByPolicy(
  policy: RackExercisePolicy | undefined,
  paramId: string,
  normValue: number
): number {
  const access = getParamAccess(policy, paramId);
  return clamp(normValue, access.min, access.max);
}

function matchesAllowlist(
  spec: boolean | readonly string[] | undefined,
  tokens: string[]
): boolean {
  if (!spec) return false;
  if (spec === true) return true;
  return tokens.some((tok) => spec.includes(tok) || spec.includes("*"));
}

export function isPortEditable(policy: RackExercisePolicy | undefined, portId: string): boolean {
  const [nodeId] = portId.split(".");
  const tokens = [portId, `${nodeId}.*`, nodeId];
  if (portId === "strips.Main") {
    tokens.push("instrument", "instrument.*", "instrument.In");
  }
  return matchesAllowlist(policy?.editable?.wires, tokens);
}

function collectRenderedPorts(blueprint: ExerciseBlueprint): Set<string> {
  const rendered = new Set<string>([blueprint.terminalPort]);
  for (const sig of blueprint.notePorts) {
    rendered.add(`note.${sig}`);
  }
  const visibleSet = new Set(blueprint.visibleIds);
  for (const n of blueprint.session.nodes) {
    if (!visibleSet.has(n.id) || !types[n.t]) continue;
    const sig = signature(n, types[n.t]);
    for (const k of Object.keys(sig.inputs)) rendered.add(`${n.id}.${k}`);
    for (const k of Object.keys(sig.outputs)) rendered.add(`${n.id}.${k}`);
  }
  return rendered;
}

function addBaselineWirePartners(
  editable: Set<string>,
  rendered: ReadonlySet<string>,
  baselineWires: readonly Wire[],
  policy: RackExercisePolicy | undefined
): void {
  for (const [src, dst] of baselineWires) {
    if (!rendered.has(src) || !rendered.has(dst)) continue;
    const edgeAllowed = matchesAllowlist(policy?.editable?.wires, [`${src}->${dst}`]);
    if (edgeAllowed || editable.has(src) || editable.has(dst)) {
      editable.add(src);
      editable.add(dst);
    }
  }
}

export function buildEditablePortSet(
  blueprint: ExerciseBlueprint,
  baselineWires: readonly Wire[],
  policy: RackExercisePolicy | undefined
): Set<string> {
  const rendered = collectRenderedPorts(blueprint);
  const editable = new Set<string>();
  for (const portId of rendered) {
    if (isPortEditable(policy, portId)) editable.add(portId);
  }
  addBaselineWirePartners(editable, rendered, baselineWires, policy);
  return editable;
}

export function isModEditable(policy: RackExercisePolicy | undefined, mod: Mapping): boolean {
  return matchesAllowlist(policy?.editable?.mods, [mod.dest, `${mod.src}->${mod.dest}`]);
}

export function isAnalogEditable(policy: RackExercisePolicy | undefined, nodeId: string): boolean {
  return matchesAllowlist(policy?.editable?.analog, [nodeId]);
}

export function isBypassEditable(policy: RackExercisePolicy | undefined, nodeId: string): boolean {
  return matchesAllowlist(policy?.editable?.bypass, [nodeId]);
}

export function countEditableCapabilities(
  policy: RackExercisePolicy | undefined,
  nodes: readonly ModuleNode[]
): number {
  let count = 0;
  for (const n of nodes) {
    for (const k of Object.keys(n.p)) {
      if (getParamAccess(policy, `${n.id}.${k}`).editable) count++;
    }
  }
  return count;
}

export function resolveWireColor(session: Session, portKey: string): string {
  if (portKey.startsWith("strips.")) {
    const match = /^(Main|Inst[2-4]|Drums)/.exec(portKey.slice(7));
    if (match && STRIP_COLORS[match[1]]) return STRIP_COLORS[match[1]];
  }
  if (isExpression(portKey)) {
    return expressionColor(portKey.split(".")[1]) || "#efb684";
  }
  const found = session.nodes.find((n) => n.id === portKey.split(".")[0]);
  return found && types[found.t] ? types[found.t].color : "#97a6ae";
}

function selectVisibleIds(
  session: Session,
  docKind: string,
  policy: RackExercisePolicy | undefined
): string[] {
  if (policy?.modules && policy.modules.length > 0) {
    const existing = new Set(session.nodes.map((n) => n.id));
    return policy.modules.filter((id) => existing.has(id));
  }
  const wantFx = docKind === "fx";
  return session.nodes
    .filter((n) => {
      if (FIXED_TYPES.has(n.t)) return false;
      const section = n.section || "main";
      return wantFx ? section === "A" : section === "main";
    })
    .map((n) => n.id);
}

function addAllowlistedNotePorts(used: Set<string>, policy: RackExercisePolicy | undefined): void {
  if (!policy?.editable?.wires) return;
  for (const sig of CORE_NOTE_SIGNALS) {
    if (isPortEditable(policy, `note.${sig}`)) used.add(sig);
  }
}

function collectNotePorts(
  session: Session,
  visibleSet: ReadonlySet<string>,
  policy: RackExercisePolicy | undefined
): string[] {
  const used = new Set<string>();
  for (const [src, dst] of session.wires) {
    if (src.startsWith("note.") && visibleSet.has(dst.split(".")[0])) {
      used.add(src.slice(5));
    }
  }
  addAllowlistedNotePorts(used, policy);
  const ordered: string[] = CORE_NOTE_SIGNALS.filter((sig) => used.has(sig));
  for (const sig of used) {
    if (!ordered.includes(sig)) ordered.push(sig);
  }
  return ordered;
}

async function resolveInputDocument(props: EmbeddedRackProps): Promise<Record<string, unknown>> {
  if (props.document) {
    return props.document;
  }
  if (props.agentText) {
    return agentTextToDocument(props.agentText);
  }
  if (props.bundle) {
    const sha = props.componentSha256 || props.bundle.rootSha256;
    return composeDocument(props.bundle, sha, props.title ?? props.bundle.name);
  }
  throw new Error("EmbeddedRack requires a Seedbank bundle, document, or agentText.");
}

function resolveTerminalTarget(
  session: Session,
  docKind: string
): { terminalNodeId: string; terminalPort: string; terminalLabel: string } {
  const sendOut =
    docKind === "fx"
      ? session.nodes.find((n) => n.t === "sendout" && n.section === "A")
      : undefined;
  if (sendOut) {
    return {
      terminalNodeId: sendOut.id,
      terminalPort: `${sendOut.id}.In`,
      terminalLabel: "FX Return",
    };
  }
  return { terminalNodeId: "strips", terminalPort: "strips.Main", terminalLabel: "Audio Out" };
}

function resolveExerciseTitle(doc: Record<string, unknown>, override?: string): string {
  const cleanOverride = override?.trim();
  if (cleanOverride) return cleanOverride;
  const rawName = typeof doc.name === "string" ? doc.name.trim() : "";
  return rawName || "Exercise";
}

function formatPhraseSummary(session: Session): string {
  const barsLabel = `${session.bars} ${session.bars === 1 ? "bar" : "bars"}`;
  const beats = session.meter?.[0] ?? 4;
  const unit = session.meter?.[1] ?? 4;
  return `${Math.round(session.bpm)} BPM · ${beats}/${unit} · ${barsLabel} · Locked sequence`;
}

export async function buildExerciseBlueprint(props: EmbeddedRackProps): Promise<ExerciseBlueprint> {
  const doc = await resolveInputDocument(props);
  const docKind = typeof doc.kind === "string" ? doc.kind : "patch";
  const plan = buildDocumentAuditionPlan(doc, "");
  const session = structuredClone(plan.session);
  const visibleIds = selectVisibleIds(session, docKind, props.policy);
  const notePorts = collectNotePorts(session, new Set(visibleIds), props.policy);
  const terminal = resolveTerminalTarget(session, docKind);

  return {
    title: resolveExerciseTitle(doc, props.title),
    docKind,
    phraseSummary: formatPhraseSummary(session),
    session,
    visibleIds,
    notePorts,
    ...terminal,
  };
}
