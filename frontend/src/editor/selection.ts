import { isExpression } from "../engine/expression";
import { heldInstrumentIndex, isHeldPrefix } from "../engine/laneSignals";
import { expressionColor } from "../views/views";
import { moduleTitle } from "../modules/moduleNames";
import { types, ports } from "../modules/modules";
import { studioState } from "./state";
import { isAutomation } from "../views/desk";
import { $ } from "./dom";
import { hasLocalMix } from "../library/sketch";
import { instrumentAt, instrumentCount, isConsoleNode } from "../library/multiInstrument";
import { instrumentFocus, type Focus } from "../audio/protocol";
import { resetView } from "./studioController";
import { draw } from "./draw";
import type { ModuleNode, Patch, Session } from "../engine/model";

export const folded = new Set();
export const CONSOLE_OFFSET = 10000;

const INST_ACCENTS = ["#95e8be", "#86ccff", "#d6a7ff", "#ffd089"];
const STRIP_COLORS: Record<string, string> = {
  Main: "#fc96b6",
  Inst2: "#86ccff",
  Inst3: "#d6a7ff",
  Inst4: "#ffd089",
  Drums: "#f8bb84",
};

export function instrumentAccent(index: number): string {
  return INST_ACCENTS[index] ?? INST_ACCENTS[0];
}

export function clampActiveInstrument(): number {
  const max = Math.max(0, instrumentCount(studioState.g) - 1);
  studioState.activeInstrument = Math.max(0, Math.min(studioState.activeInstrument, max));
  return studioState.activeInstrument;
}

function stripChannelPrefix(port: string): string | null {
  if (!port.startsWith("strips.")) return null;
  const match = /^(Main|Inst[2-4]|Drums)/.exec(port.slice(7));
  return match ? match[1] : null;
}

export function wireColor(key: string): string {
  const stripCh = stripChannelPrefix(key);
  if (stripCh) return STRIP_COLORS[stripCh];
  if (isExpression(key)) return expressionColor(key.split(".")[1]) || "#efb684";
  const found = node(key.split(".")[0]);
  return found ? types[found.t].color : "#97a6ae";
}

export function active(): Patch {
  const onComposerNotes =
    studioState.tab === "Composer" && (!isAutomation() || Boolean(studioState.mode));
  if (onComposerNotes || studioState.focusPad === null) {
    return instrumentAt(studioState.g, clampActiveInstrument());
  }
  if (studioState.focusPad === "sum") return studioState.g.kit.bus;
  return typeof studioState.focusPad === "number"
    ? studioState.g.kit.pads[studioState.focusPad]?.patch || studioState.g
    : studioState.g;
}

export function consoleRack(): Patch {
  return studioState.focusPad !== null && studioState.localMix ? active() : studioState.g;
}

export function graphForId(idOrPort: string): Patch {
  const [id, port] = idOrPort.split(".");
  const cur = active();
  const con = consoleRack();
  if (
    con !== cur &&
    !(studioState.focusPad !== null && id === "strips" && port === "Main") &&
    con.nodes.some((n: ModuleNode) => n.id === id && isConsoleNode(n))
  ) {
    return con;
  }
  if (cur.nodes.some((n: ModuleNode) => n.id === id)) return cur;
  return con !== cur && con.nodes.some((n: ModuleNode) => n.id === id) ? con : cur;
}

export function targetGraph(): Patch {
  return studioState.target ? graphForId(studioState.target) : active();
}

export function modOffsetFor(graph: Patch): number {
  return graph === consoleRack() && consoleRack() !== active() ? CONSOLE_OFFSET : 0;
}

export function resolveEdge(raw: number): { graph: Patch; index: number; offset: number } {
  if (raw >= CONSOLE_OFFSET && consoleRack() !== active()) {
    return { graph: consoleRack(), index: raw - CONSOLE_OFFSET, offset: CONSOLE_OFFSET };
  }
  return { graph: active(), index: raw, offset: 0 };
}

export function viewFor(graph: Patch = active()): Session {
  return graph === studioState.g ? studioState.g : { ...studioState.g, ...graph, clip: true };
}

export function view(): Session {
  return viewFor(active());
}

export function focusForGraph(graph: Patch = active()): Focus {
  if (graph === studioState.g) return null;
  if (studioState.focusPad !== null) return studioState.focusPad;
  const layerIdx = studioState.g.layers.indexOf(graph as Session);
  return layerIdx >= 0 ? instrumentFocus(layerIdx + 1) : null;
}

export function activeWorkletFocus(): Focus {
  if (studioState.tab === "Rack" && studioState.focusPad !== null) return studioState.focusPad;
  return instrumentFocus(clampActiveInstrument());
}

export function selectInstrument(index: number, switchToRack = true): void {
  studioState.activeInstrument = Math.max(0, Math.min(index, instrumentCount(studioState.g) - 1));
  if (switchToRack) {
    selectRack(null);
    return;
  }
  studioState.focusPad = null;
  studioState.localMix = false;
  resetView();
  draw();
}

export function selectRack(i: Focus) {
  $("#tracks")?.classList.remove("revealed");
  studioState.focusPad = i;
  if (typeof i === "number" && Number.isInteger(i)) {
    studioState.lastPad = i;
    studioState.laneSource = "pad" + (i + 1);
  }
  studioState.tab = "Rack";
  studioState.localMix = i !== null && hasLocalMix(active());
  if (studioState.localMix) {
    folded.delete("mix");
    folded.delete("sends");
  }
  folded.delete("main");
  resetView();
  draw();
}

function formatStripNice(suffix: string): string {
  const multi = instrumentCount(studioState.g) > 1;
  let mainLabel = multi ? "Inst 1 " : "Instrument ";
  if (studioState.focusPad !== null) {
    mainLabel = studioState.focusPad === "sum" ? "Kit output " : "Kit bus ";
  }
  const drumsLabel = studioState.focusPad === null ? "Drums " : "Pad sum ";
  return suffix
    .replace(/^Main/, mainLabel)
    .replace(/^Inst([2-4])/, "Inst $1 ")
    .replace(/^Drums/, drumsLabel)
    .replace("Send", "Send ")
    .trim();
}

function formatExpressionNice(key: string): string {
  const [prefix, signal] = key.split(".");
  if (prefix === "note") return "Note · " + signal;
  if (prefix === "mainHeld") {
    return (instrumentCount(studioState.g) > 1 ? "Inst 1 newest" : "Main newest") + " · " + signal;
  }
  if (isHeldPrefix(prefix)) {
    return "Inst " + (heldInstrumentIndex(prefix) + 1) + " newest · " + signal;
  }
  return "Pad " + prefix.slice(3) + " · " + signal;
}

export const node = (id: string) => graphForId(id).nodes.find((n: ModuleNode) => n.id === id)!,
  param = (k: any) => ports(viewFor(graphForId(k)), "params")[k],
  cname = (id: string) => {
    const g = graphForId(id),
      n = g.nodes.find((x: ModuleNode) => x.id === id)!;
    if (["sendin", "sendout"].includes(n.t)) {
      return "Send " + n.section + (n.t === "sendin" ? " input" : " output");
    }
    return moduleTitle(n, types[n.t].name);
  },
  nice = (k: string) =>
    k.startsWith("strips.")
      ? formatStripNice(k.slice(7))
      : isExpression(k)
        ? formatExpressionNice(k)
        : cname(k.split(".")[0]) +
          " · " +
          (k.split(".")[1] === "Pair" ? "Stereo" : k.split(".")[1]);

import { formatParamValue } from "../modules/formatValue";

export const val = formatParamValue;
