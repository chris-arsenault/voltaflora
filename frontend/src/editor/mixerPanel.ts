import {
  folded,
  active,
  consoleRack,
  clampActiveInstrument,
  instrumentAccent,
  node,
  nice,
  wireColor,
} from "./selection";
import { icon, esc, btn } from "./dom";
import { nameField, targets } from "./kitPanel";
import { studioState } from "./state";
import { help } from "../components/hints";
import { rackOrder } from "./rackLayout";
import { moduleCard, jack, knob } from "./moduleCard";
import { strips, hasLocalMix, normalSend, boundary, sendLinks, mixer } from "../library/sketch";
import {
  findTypeNode,
  instrumentAt,
  instrumentCount,
  MAX_INSTRUMENTS,
} from "../library/multiInstrument";
import {
  activeSources,
  isExtraChannel,
  isSourceChannel,
  sourceInstrumentIndex,
} from "../modules/summer";
import { types } from "../modules/modules";
import type { ModuleNode, Patch } from "../engine/model";
import { signature } from "../engine/voices";

function mainZoneControls(): string {
  if (studioState.focusPad !== null) return "";
  const cur = active();
  const count = instrumentCount(studioState.g);
  const dup =
    count < MAX_INSTRUMENTS
      ? btn("dupInst", "", "duplicate", "ghost", "Duplicate " + cur.name)
      : "";
  const rm = count > 1 ? btn("rmInst", "", "trash", "ghost", "Remove " + cur.name) : "";
  return (
    '<span class="rackPatch">' +
    nameField("instTitle", "Instrument", cur.name) +
    "</span>" +
    btn("loadMain", "Load patch", "folder", "ghost loadMain", "Load patch into " + cur.name) +
    dup +
    rm
  );
}

export function fold(id: string, label: string, meta: any, actions: any, content: any) {
  const open = !folded.has(id);
  return (
    '<div class="zone ' +
    (open ? "" : "shut") +
    '" data-zone="' +
    id +
    '"><div class="zonebar"><button class="fold" aria-expanded="' +
    open +
    '" aria-label="' +
    (open ? "Collapse " : "Expand ") +
    label +
    '" data-do="fold:' +
    id +
    '">' +
    icon(open ? "collapse" : "unfold") +
    label +
    "</button>" +
    (id === "main" ? targets() + mainZoneControls() : "<small>" + meta + "</small>") +
    '<div class="grow"></div>' +
    actions +
    "</div>" +
    (open ? '<div class="zonebody">' + content() + "</div>" : "") +
    "</div>"
  );
}

export const fixed = ["summer", "strips", "kit", "sendin", "sendout", "instout", "fxin", "fxout"];

export const busColor = (k: any) =>
  (({ A: "#86ccff", B: "#d6a7ff", C: "#ffc487" }) as Record<string, string>)[k] || "#93edc1";

export function terminal(
  side: string,
  label: string,
  meter: any,
  ports: any,
  connected = true,
  k = "",
  nodeId?: string
) {
  const id = nodeId ?? (meter === "inMain" ? "strips" : meter);
  return `<article data-id="${id}" class="terminal ${side} ${connected ? "" : "unplugged"}" style="--c:${busColor(k)}">
 <div data-move-module tabindex="0" role="button" aria-label="Move ${label} ${side}" ${help({ title: label + " · " + side.toUpperCase(), body: "Drag to reorder, or use the left and right arrow keys. Double-click to follow the connected module." })}><svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><path d="M1 1h2v2H1zm5 0h2v2H6zM1 6h2v2H1zm5 0h2v2H6zM1 11h2v2H1zm5 0h2v2H6z"/></svg><strong>${side.toUpperCase()}</strong></div><small>${label}</small>
 <div class="pairMeter" aria-label="Stereo peak">${["L", "R"].map((ch) => `<div class="peakBar" data-signal="${meter + ch}"><i></i></div>`).join("")}</div>
 ${connected ? "" : "<small>Unpatched</small>"}<div class="jacks">${ports}</div></article>`;
}

export function inlineRack(
  row: any,
  src: any,
  input: any,
  dst: any,
  output: any,
  thru = false,
  graph: Patch = active()
) {
  const nodes = rackOrder(row, graph.wires, src, dst);
  const cards = nodes.map((n: any) => (n === src ? input : n === dst ? output : moduleCard(n)));
  if (thru) cards.splice(1, 0, '<span class="thruLabel">Stereo passthrough</span>');
  return `<div class="modules signalPath${thru ? " passThrough" : ""}">${cards.join("")}</div>`;
}

function mainPanelLabel(bus: boolean): string {
  if (studioState.focusPad === null) return "Instrument";
  return bus ? "Drums" : "Kit bus";
}

export function mainPanel(row: any) {
  const graph = active(),
    bus = studioState.focusPad === "sum",
    instOut = findTypeNode(graph, "instout"),
    outNode = instOut ?? strips(graph);
  const outPort = instOut ? "In" : "Main";
  const src = graph.wires.find(([, t]: any) => t === outNode.id + "." + outPort)?.[0];
  const input = bus
    ? terminal("in", "Pad sum", "kit", jack(node("kit"), "outputs", "Pair", "stereo", "Stereo"))
    : "";
  const output = terminal(
    "out",
    mainPanelLabel(bus),
    "inMain",
    jack(outNode, "inputs", outPort, types[outNode.t].inputs[outPort], "Audio"),
    Boolean(src),
    "",
    outNode.id
  );
  const thru = bus && !row.length && src === "kit.Pair" && !hasLocalMix(graph);
  return inlineRack(row, bus ? node("kit") : null, input, outNode, output, thru, graph);
}

export function sendPanel(k: any, row: any) {
  const con = consoleRack();
  if (normalSend(con, k)) {
    const src = boundary(con, k, "sendin"),
      dst = boundary(con, k, "sendout");
    const input = terminal(
      "in",
      "Send " + k,
      src.id,
      jack(src, "outputs", "Stereo", "stereo") + jack(src, "outputs", "Mono", "audio"),
      true,
      k
    );
    const output = terminal(
      "out",
      "Return " + k,
      dst.id,
      jack(dst, "inputs", "In", types.sendout.inputs.In, "Audio"),
      con.wires.some(([, t]: any) => t === dst.id + ".In"),
      k
    );
    return inlineRack(row, src, input, dst, output, false, con);
  }
  const input = boundary(con, k, "sendin"),
    output = boundary(con, k, "sendout"),
    sources = activeSources(strips(con)),
    inSig = signature(input, types.sendin);
  const port = (n: ModuleNode, side: string, key: string, label?: string) =>
    jack(n, side, key, signature(n, types[n.t])[side][key], label);
  const linked = (dest: string) => con.wires.find((w: any) => w[1] === dest)?.[0];
  const feed = (key: string) => {
    const source = linked(input.id + "." + key);
    return source ? nice(source) : "Unpatched";
  };
  const wet = linked(output.id + ".In");
  const missing = sendLinks(con, k).some(([, dest]) => !linked(dest));
  const inputJacks = sources
    .filter((s) => Boolean(inSig.inputs[s]))
    .map((s) => port(input, "inputs", s, s === "Main" ? "Inst" : s))
    .join("");
  return (
    '<div class="modules sendRack"><article class="busEnd" style="--c:#86ccff"><strong>Inputs · ' +
    k +
    "</strong>" +
    '<div class="busInfo"><small>From mixer</small>' +
    sources.map((s) => esc(feed(s))).join("<br>") +
    "</div>" +
    (missing
      ? btn("relink:" + k, "Reconnect", "", "soft", "Reconnect missing mixer cables for " + k)
      : "") +
    '<div class="jacks">' +
    inputJacks +
    '<div class="grow"></div>' +
    port(input, "outputs", "Mono") +
    port(input, "outputs", "Stereo") +
    "</div></article>" +
    row.map(moduleCard).join("") +
    '<article class="busEnd returnEnd" style="--c:#acb3ff"><strong>Output · ' +
    k +
    '</strong><div class="busInfo"><small>From effect</small>' +
    esc(wet ? nice(wet) : "Patch effect here") +
    "</div>" +
    '<div class="jacks">' +
    port(output, "inputs", "In", "Wet") +
    '<div class="grow"></div>' +
    port(output, "outputs", "Out", "Return") +
    "</div></article></div>"
  );
}

export function sendDials(n: any, k: any) {
  if (!n.channels.length) return "";
  const con = consoleRack();
  return (
    '<div class="sendBank"><small>Post-fader sends</small><div>' +
    n.channels
      .map(
        (bus: any) =>
          '<div class="sendDial" style="--c:' +
          ({ A: "#86ccff", B: "#d6a7ff", C: "#ffc487" } as Record<string, string>)[bus] +
          '">' +
          knob(n, k + "Send" + bus) +
          (normalSend(con, bus) ? "" : jack(n, "outputs", k + bus, "stereo", bus)) +
          "</div>"
      )
      .join("") +
    "</div></div>"
  );
}

function localChannelTitle(k: string): string {
  if (k === "Main") return studioState.focusPad === "sum" ? "Kit bus" : "Pad";
  if (k === "Drums") return "Pad sum";
  return isExtraChannel(k) ? "Input " + k.slice(2) : "Return " + k;
}

function channelTitle(k: string, local: boolean, multi: boolean): string {
  if (local) return localChannelTitle(k);
  const idx = sourceInstrumentIndex(k);
  if (idx >= 0) return multi ? "Inst " + (idx + 1) : "Instrument";
  if (k === "Drums") return "Drums";
  return isExtraChannel(k) ? "Input " + k.slice(2) : "Return " + k;
}

function resolveLayerSource(idx: number): {
  src: string | undefined;
  color: string;
  label: string;
} {
  const layer = instrumentAt(studioState.g, idx);
  const src = layer.wires.find(([, t]) => t === "instout.In")?.[0];
  const mod = src ? layer.nodes.find((x: ModuleNode) => x.id === src.split(".")[0]) : undefined;
  return {
    src,
    color: mod ? types[mod.t].color : instrumentAccent(idx),
    label: src ? layer.name : "Unpatched",
  };
}

function resolveDirectSource(
  con: Patch,
  destPort: string,
  overrideLabel?: string
): { src: string | undefined; color: string; label: string } {
  const src = con.wires.find((e) => e[1] === destPort)?.[0];
  if (!src) return { src: undefined, color: "#97a6ae", label: "Unpatched" };
  return { src, color: wireColor(src), label: overrideLabel ?? nice(src) };
}

function resolveChannelSource(
  con: Patch,
  n: ModuleNode,
  k: string,
  local: boolean,
  multi: boolean
): { src: string | undefined; color: string; label: string } {
  if (!local) {
    const idx = sourceInstrumentIndex(k);
    if (idx > 0) return resolveLayerSource(idx);
    if (idx === 0 && multi) return resolveDirectSource(con, "strips.Main", studioState.g.name);
  }
  return resolveDirectSource(con, n.id + "." + k);
}

function stripMuteControls(srcIdx: number, local: boolean): string {
  if (local || srcIdx < 0) return "";
  const tr = instrumentAt(studioState.g, srcIdx);
  return (
    '<div class="stripMute">' +
    btn("muteInst:" + srcIdx, "M", "", tr.muted ? "active" : "ghost", "Mute " + tr.name) +
    btn("soloInst:" + srcIdx, "S", "", tr.solo ? "active" : "ghost", "Solo " + tr.name) +
    "</div>"
  );
}

function isCustomChannel(
  con: Patch,
  k: string,
  src: string | undefined,
  local: boolean,
  dry: boolean
): boolean {
  if (isExtraChannel(k)) return true;
  if (k === "Drums") {
    const standard = src === "kit.Pair" && con.wires.filter(([a]) => a === src).length === 1;
    return local || !standard;
  }
  return !dry && !normalSend(con, k);
}

function channelFeedButton(
  k: string,
  name: string,
  rawLabel: string,
  custom: boolean,
  dry: boolean
): string {
  const drum = k === "Drums";
  let source = rawLabel;
  if (!custom && drum) source = "Kit bus";
  else if (!custom && !dry) source = "Send " + k;
  if (custom) return esc(source);
  const target = drum ? "Kit bus" : dry ? name + " output" : "Send " + k;
  return btn("jumpRack:" + k, esc(source), "", "ghost feedLink", "Show " + target);
}

function drumPadJack(kit: ModuleNode | undefined, k: string, custom: boolean): string {
  if (k !== "Drums" || !custom || !kit || studioState.focusPad === "sum") return "";
  return '<div class="kitSource">' + jack(kit, "outputs", "Pair", "stereo") + "</div>";
}

function stripClassName(dry: boolean, local: boolean, multi: boolean, srcIdx: number): string {
  const parts = ["channel"];
  if (dry) parts.push("origin");
  if (!local && multi && srcIdx >= 0 && clampActiveInstrument() === srcIdx) {
    parts.push("focusedStrip");
  }
  return parts.join(" ");
}

function renderMixChannel(
  con: Patch,
  m: ModuleNode,
  kit: ModuleNode | undefined,
  local: boolean,
  multi: boolean,
  k: string
): string {
  const dry = isSourceChannel(k);
  const n = dry ? strips(con) : m;
  const srcIdx = local ? -1 : sourceInstrumentIndex(k);
  const name = channelTitle(k, local, multi);
  const { src, color, label: rawLabel } = resolveChannelSource(con, n, k, local, multi);
  const custom = isCustomChannel(con, k, src, local, dry);
  const feed = channelFeedButton(k, name, rawLabel, custom, dry);
  const socket = custom ? jack(n, "inputs", k, signature(n, types[n.t]).inputs[k]) : "";
  const removeBtn = isExtraChannel(k)
    ? btn("rmchannel:" + k, "×", "", "ghost", "Remove " + name)
    : "";
  return (
    '<div class="' +
    stripClassName(dry, local, multi, srcIdx) +
    '" data-channel="' +
    k +
    '" style="--c:' +
    color +
    '"><div class="channelHead">' +
    socket +
    "<strong>" +
    name +
    "</strong>" +
    stripMuteControls(srcIdx, local) +
    drumPadJack(kit, k, custom) +
    removeBtn +
    "</div>" +
    '<small class="feed">' +
    feed +
    '</small><div class="params">' +
    knob(n, k + "Vol") +
    '<div class="sideStrip">' +
    knob(n, k + "Pan") +
    '<div class="peakBar" title="Post-fader peak" data-signal="' +
    k +
    '"><i></i></div></div></div>' +
    (dry ? sendDials(n, k) : "") +
    "</div>"
  );
}

export function mixView() {
  const con = consoleRack(),
    m = mixer(con),
    kit = con.nodes.find((x: ModuleNode) => x.t === "kit");
  const local = studioState.focusPad !== null && studioState.localMix;
  const multi = !local && instrumentCount(studioState.g) > 1;
  const channels = (m.channels as string[]).filter(
    (k) =>
      !local ||
      k !== "Drums" ||
      con.wires.some(([s, t]) => t === "strips.Drums" && s !== "kit.Pair")
  );
  let destination = "Speakers";
  if (local) destination = studioState.focusPad === "sum" ? "Drums" : "Kit bus";
  return (
    '<div class="mixDeck">' +
    channels.map((k) => renderMixChannel(con, m, kit, local, multi, k)).join("") +
    '<div class="speaker">' +
    icon("volume") +
    "<strong>" +
    destination +
    '</strong><small>STEREO OUT</small><meter min="0" max="1" id="speakerPeak"></meter></div></div>'
  );
}
