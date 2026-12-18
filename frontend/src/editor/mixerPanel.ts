import { folded, active, node, nice, wireColor } from "./selection";
import { icon, esc, btn } from "./dom";
import { targets } from "./kitPanel";
import { studioState } from "./state";
import { help } from "../components/hints";
import { rackOrder } from "./rackLayout";
import { moduleCard, jack, knob } from "./moduleCard";
import { strips, hasLocalMix, normalSend, boundary, sendLinks, mixer } from "../library/sketch";
import { types } from "../modules/modules";
import type { ModuleNode } from "../engine/model";
import { signature } from "../engine/voices";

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
    (id === "main"
      ? targets() +
        (studioState.focusPad === null
          ? '<span class="rackPatch" data-hint="' +
            esc(studioState.g.name) +
            '">' +
            esc(studioState.g.name) +
            "</span>" +
            btn(
              "loadMain",
              "Load patch",
              "folder",
              "ghost loadMain",
              "Load patch into main instrument"
            )
          : "")
      : "<small>" + meta + "</small>") +
    '<div class="grow"></div>' +
    actions +
    "</div>" +
    (open ? '<div class="zonebody">' + content() + "</div>" : "") +
    "</div>"
  );
}

export const fixed = ["summer", "strips", "kit", "sendin", "sendout"];

export const busColor = (k: any) =>
  (({ A: "#86ccff", B: "#d6a7ff", C: "#ffc487" }) as Record<string, string>)[k] || "#93edc1";

export function terminal(
  side: string,
  label: string,
  meter: any,
  ports: any,
  connected = true,
  k = ""
) {
  const id = meter === "inMain" ? "strips" : meter;
  return `<article data-id="${id}" class="terminal ${side} ${connected ? "" : "unplugged"}" style="--c:${busColor(k)}">
 <div data-move-module tabindex="0" role="button" aria-label="Move ${label} ${side}" ${help({ title: label + " · " + side.toUpperCase(), body: "Drag to reorder, or use the left and right arrow keys. Double-click to follow the connected module." })}><svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><path d="M1 1h2v2H1zm5 0h2v2H6zM1 6h2v2H1zm5 0h2v2H6zM1 11h2v2H1zm5 0h2v2H6z"/></svg><strong>${side.toUpperCase()}</strong></div><small>${label}</small>
 <div class="pairMeter" aria-label="Stereo peak">${["L", "R"].map((ch) => `<div class="peakBar" data-signal="${meter + ch}"><i></i></div>`).join("")}</div>
 ${connected ? "" : "<small>Unpatched</small>"}<div class="jacks">${ports}</div></article>`;
}

export function inlineRack(row: any, src: any, input: any, dst: any, output: any, thru = false) {
  const nodes = rackOrder(row, active().wires, src, dst);
  const cards = nodes.map((n: any) => (n === src ? input : n === dst ? output : moduleCard(n)));
  if (thru) cards.splice(1, 0, '<span class="thruLabel">Stereo passthrough</span>');
  return `<div class="modules signalPath${thru ? " passThrough" : ""}">${cards.join("")}</div>`;
}

export function mainPanel(row: any) {
  const graph = active(),
    bus = studioState.focusPad === "sum",
    n = strips(graph);
  const label = studioState.focusPad === null ? "Instrument" : bus ? "Drums" : "Kit bus";
  const src = graph.wires.find(([, t]: any) => t === "strips.Main")?.[0];
  const input = bus
    ? terminal("in", "Pad sum", "kit", jack(node("kit"), "outputs", "Pair", "stereo", "Stereo"))
    : "";
  const output = terminal(
    "out",
    label,
    "inMain",
    jack(n, "inputs", "Main", types.strips.inputs.Main, "Audio"),
    !!src
  );
  const thru = bus && !row.length && src === "kit.Pair" && !hasLocalMix(graph);
  return inlineRack(row, bus ? node("kit") : null, input, n, output, thru);
}

export function sendPanel(k: any, row: any) {
  if (normalSend(active(), k)) {
    const src = boundary(active(), k, "sendin"),
      dst = boundary(active(), k, "sendout");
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
      active().wires.some(([, t]: any) => t === dst.id + ".In"),
      k
    );
    return inlineRack(row, src, input, dst, output);
  }
  const input = boundary(active(), k, "sendin"),
    output = boundary(active(), k, "sendout");
  const port = (n: ModuleNode, side: string, key: string, label?: string) =>
    jack(n, side, key, types[n.t][side][key], label);
  const linked = (dest: string) => active().wires.find((w: any) => w[1] === dest)?.[0];
  const feed = (key: string) => {
    const source = linked(input.id + "." + key);
    return source ? nice(source) : "Unpatched";
  };
  const wet = linked(output.id + ".In");
  const missing = sendLinks(active(), k).some(([, dest]) => !linked(dest));
  return (
    '<div class="modules sendRack"><article class="busEnd" style="--c:#86ccff"><strong>Inputs · ' +
    k +
    "</strong>" +
    '<div class="busInfo"><small>From mixer</small>' +
    esc(feed("Main")) +
    "<br>" +
    esc(feed("Drums")) +
    "</div>" +
    (missing
      ? btn("relink:" + k, "Reconnect", "", "soft", "Reconnect missing mixer cables for " + k)
      : "") +
    '<div class="jacks">' +
    port(input, "inputs", "Main", "Inst") +
    port(input, "inputs", "Drums") +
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
  return (
    '<div class="sendBank"><small>Post-fader sends</small><div>' +
    n.channels
      .map(
        (bus: any) =>
          '<div class="sendDial" style="--c:' +
          ({ A: "#86ccff", B: "#d6a7ff", C: "#ffc487" } as Record<string, string>)[bus] +
          '">' +
          knob(n, k + "Send" + bus) +
          (normalSend(active(), bus) ? "" : jack(n, "outputs", k + bus, "stereo", bus)) +
          "</div>"
      )
      .join("") +
    "</div></div>"
  );
}

export function mixView() {
  const m = mixer(active()),
    kit = node("kit");
  const local = studioState.focusPad !== null;
  const channels = m.channels.filter(
    (k: any) =>
      !local ||
      k !== "Drums" ||
      active().wires.some(([s, t]: any) => t === "strips.Drums" && s !== "kit.Pair")
  );
  const destination = !local ? "Speakers" : studioState.focusPad === "sum" ? "Drums" : "Kit bus";
  return (
    '<div class="mixDeck">' +
    channels
      .map((k: string) => {
        const dry = k === "Main" || k === "Drums",
          n = dry ? strips(active()) : m;
        const name =
          k === "Main"
            ? studioState.focusPad === null
              ? "Instrument"
              : studioState.focusPad === "sum"
                ? "Kit bus"
                : "Pad"
            : k === "Drums"
              ? studioState.focusPad === null
                ? "Drums"
                : "Pad sum"
              : k.startsWith("In")
                ? "Input " + k.slice(2)
                : "Return " + k;
        const src = active().wires.find((e: any) => e[1] === n.id + "." + k)?.[0];
        const extra = k.startsWith("In"),
          drum = k === "Drums";
        const standardKit =
          src === "kit.Pair" && active().wires.filter(([a]: any) => a === src).length === 1;
        const custom =
          extra ||
          (drum ? studioState.focusPad !== null || !standardKit : !dry && !normalSend(active(), k));
        const source = custom
          ? src
            ? nice(src)
            : "Unpatched"
          : drum
            ? "Kit bus"
            : dry
              ? src
                ? nice(src)
                : "Unpatched"
              : "Send " + k;
        const feed = custom
          ? esc(source)
          : btn(
              "jumpRack:" + k,
              esc(source),
              "",
              "ghost feedLink",
              "Show " + (drum ? "Kit bus" : dry ? "instrument output" : "Send " + k)
            );
        const pads =
          drum && custom && studioState.focusPad !== "sum"
            ? '<div class="kitSource">' + jack(kit, "outputs", "Pair", "stereo") + "</div>"
            : "";
        const socket = custom ? jack(n, "inputs", k, signature(n, types[n.t]).inputs[k]) : "";
        return (
          '<div class="channel ' +
          (dry ? "origin" : "") +
          '" data-channel="' +
          k +
          '" style="--c:' +
          (src ? wireColor(src) : "#97a6ae") +
          '"><div class="channelHead">' +
          socket +
          "<strong>" +
          name +
          "</strong>" +
          pads +
          (k.startsWith("In") ? btn("rmchannel:" + k, "×", "", "ghost", "Remove " + name) : "") +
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
      })
      .join("") +
    '<div class="speaker">' +
    icon("volume") +
    "<strong>" +
    destination +
    '</strong><small>STEREO OUT</small><meter min="0" max="1" id="speakerPeak"></meter></div></div>'
  );
}
