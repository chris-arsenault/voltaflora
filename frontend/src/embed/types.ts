import type { ComponentBundle } from "../documents/componentGraph";
import type { Mapping, ModuleNode, Session } from "../engine/model";

export type ParamRangeClamp = readonly [min: number, max: number];

export type EditableParamsSpec =
  readonly string[] | Readonly<Record<string, boolean | ParamRangeClamp>>;

export interface RackExerciseEditable {
  /** Allowlisted `"nodeId.Param"` keys (or `"*"` / `"nodeId.*"`), optionally clamped to `[min, max]` in `0..1`. */
  params?: EditableParamsSpec;
  /** `true` to allow patching any visible socket, or an explicit list of `"nodeId.Port"` socket IDs. */
  wires?: boolean | readonly string[];
  /** `true` to allow adjusting any visible modulation depth, or `"destNode.Param"` / `"src.Port->dest.Param"` keys. */
  mods?: boolean | readonly string[];
  /** `true` or list of `nodeId`s whose `ANA` analog emulation pill can be toggled. */
  analog?: boolean | readonly string[];
  /** `true` or list of `nodeId`s whose module bypass switch can be toggled. */
  bypass?: boolean | readonly string[];
}

export interface RackExercisePolicy {
  /** Explicit list of creative module IDs to display in the simplified rack. */
  modules?: readonly string[];
  /** Default-locked capability allowlist; everything omitted stays locked. */
  editable?: RackExerciseEditable;
  /** Pinned live inspection panels (`"scope"`, `"spectrum"`, or module IDs in the session). */
  inspect?: readonly string[];
  /** Audition phrase style when the Seedbank item is a standalone `patch` or `fx` (defaults to `"Keys"`). */
  style?: string;
}

export interface ParamAccess {
  editable: boolean;
  min: number;
  max: number;
}

export interface ExerciseBlueprint {
  title: string;
  docKind: string;
  phraseSummary: string;
  session: Session;
  visibleIds: string[];
  notePorts: string[];
  terminalNodeId: string;
  terminalPort: string;
  terminalLabel: string;
}

export type EmbeddedRackProps = Partial<{
  /** Seedbank `ComponentBundle` fetched from `/api/public/items/<slug>/bundle` or `/api/public/components/<sha>/bundle`. */
  bundle: ComponentBundle;
  /** Optional target component SHA-256 within `bundle` (defaults to `bundle.rootSha256`). */
  componentSha256: string;
  /** Pre-composed Voltaflora document object (`{ voltaflora: 1, kind, ... }`). */
  document: Record<string, unknown>;
  /** Plain `Voltaflora <kind> 1` agent text document. */
  agentText: string;
  /** Default-locked tutorial restriction and inspection policy. */
  policy: RackExercisePolicy;
  /** Fixed outer container height in pixels (defaults to 440, or 540 when `policy.inspect` is non-empty). */
  height: number;
  /** Display title override. */
  title: string;
  /** External `"Open in Voltaflora"` deep link (`https://voltaflora.ahara.io/?open=<slug>...`). */
  openInVoltafloraUrl: string;
  /** Base URL for fetching `/audio/<bank>-1.mp3` sample banks when embedded on another origin. */
  sampleBaseUrl: string;
  /** Extra CSS class on the `.vf-embed` root element. */
  className: string;
}>;

export interface ModDragTarget {
  modIndex: number;
  mod: Mapping;
}

export interface VisibleCardContext {
  session: Session;
  poly: Set<string>;
  copies: number;
  chosenPort: string;
  chosenIsOutput: boolean;
  compatiblePorts: ReadonlySet<string>;
  editablePorts: ReadonlySet<string>;
  policy?: RackExercisePolicy;
}

export type ModuleCardHandlers = {
  onParamChange: (nodeId: string, paramKey: string, nextValue: number) => void;
  onModDepthChange: (modIndex: number, nextDepth: number) => void;
  onToggleAnalog: (node: ModuleNode) => void;
  onToggleBypass: (node: ModuleNode) => void;
  onPortSelect: (portId: string, isOutput: boolean) => void;
  onArmPort: (portId: string, isOutput: boolean) => void;
  onConnectPorts: (sourcePort: string, destPort: string) => void;
  onDisconnectInput: (destPort: string, armSource: boolean) => string;
  onCancelPortChoice: () => void;
};
