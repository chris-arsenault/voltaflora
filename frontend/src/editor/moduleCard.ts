import type { ModuleNode, Mapping, Lane } from "../engine/model";
import { signature, polyPort, isBoundary, resolve } from "../engine/voices";
import { laneCount } from "../engine/programs";
import { types, actual, ports, colors } from "../modules/modules";
import { graphForId, modOffsetFor, nice, viewFor, wireColor, val, node, cname } from "./selection";
import { studioState } from "./state";
import { fader, controlHelp, root, arc, toneChoice, timeChoice } from "./faders";
import { esc, arr, icon, btn, dlg } from "./dom";
import { ringMarkup } from "../components/modRings";
import { automationArc } from "../views/automationUi";
import { labels as toneLabels } from "../modules/tone";
import { portHelp } from "../views/views";
import { dressPanel } from "../components/panelControls";
import { checkpoint } from "./history";
import { studio } from "./studioController";
import { scopePanel, summary } from "../views/scopeUi";
import { help } from "../components/hints";
import { special } from "../views/studio";
import { mapping as sampleMap } from "../samples/sampleBanks";
import { canBypass } from "../engine/bypass";
import { delayKnobShown, delayTools, knobLabel } from "./delayCard";
import { stereoFx } from "../modules/stereoFx";
import { sampleTools } from "./samplePanel";
import { sequencePanel } from "../views/sequencingUi";
import {
  analogHeaderButton,
  renderBusCard,
  renderNotesCard,
  spectrumRangeSelect,
} from "./rackCards";
import { renderMixCard } from "./mixCard";
import { compEjectButton, renderCompCard } from "./compCard";

export function knob(n: ModuleNode, k: any) {
  const graph = graphForId(n.id),
    x = n.p[k],
    id = n.id + "." + k,
    d = signature(n, types[n.t]).params[k],
    m = graph.mods.find((m: Mapping) => m.dest === id),
    l = graph.lanes[studioState.mode].find((l: Lane) => l.dest === id && l.on);
  if (d[3] === "fader") return fader(id, x, m || l);
  return (
    '<div tabindex="0" role="slider" aria-label="' +
    nice(id) +
    '" aria-valuemin="' +
    d[0] +
    '" aria-valuemax="' +
    d[1] +
    '" aria-valuenow="' +
    actual(d, x) +
    '" class="control ' +
    (m || l ? "linked" : "") +
    '" data-knob="' +
    id +
    '" ' +
    controlHelp(nice(id)) +
    ' ><span data-config="' +
    id +
    '">' +
    (d[3] === "sendGain"
      ? "Send " + k.at(-1)
      : ["strips", "summer"].includes(n.t)
        ? "Pan"
        : n.t === "macro"
          ? esc(n.names["ABCD".indexOf(k)].slice(0, 7))
          : knobLabel(n, k)) +
    (m ? " <em>" + graph.mods.filter((m: Mapping) => m.dest === id).length + "</em>" : "") +
    '</span><svg viewBox="0 0 56 54">' +
    arr(
      13,
      (i: number) =>
        '<path d="M' + root(i / 12, 26) + "L" + root(i / 12, 27.5) + '" stroke="#a9b1b1"/>'
    ) +
    '<path d="' +
    arc(1) +
    '" stroke="#101415" fill="none" stroke-width="3"/><path d="' +
    arc(x) +
    '" stroke="var(--c)" fill="none" stroke-linecap="round" stroke-width="2.5"/>' +
    '<circle cx="28" cy="30" r="19.6" fill="#0b0d0e"/><circle cx="28" cy="28" r="18.6" fill="url(#bevel)" stroke="#0c0f11"/><circle cx="28" cy="28" r="15.7" fill="url(#face)" stroke="#555a5c" stroke-width=".6"/><path d="M' +
    root(x, 8) +
    "L" +
    root(x, 16) +
    '" stroke="#f5f5ec" stroke-linecap="round" stroke-width="2.6"/>' +
    (m
      ? ringMarkup(
          graph.mods,
          id,
          ports(viewFor(graph), "outputs"),
          wireColor,
          nice,
          esc,
          modOffsetFor(graph)
        )
      : "") +
    (l ? automationArc(l, root) : "") +
    (m || l ? '<circle class="meterDot" cx="28" cy="7" r="1.9" data-meter="' + id + '"/>' : "") +
    "</svg>" +
    (toneLabels[d[3]]
      ? toneChoice(id, d, x)
      : d[3] === "division"
        ? timeChoice(id, actual(d, x))
        : "<b>" + val(d, x) + "</b>") +
    "</div>"
  );
}

export function cardinality(key: string) {
  return polyPort(studioState.poly, key) ? "Voice ×" + studioState.copies : "Shared";
}

export function jack(
  n: ModuleNode,
  side: string,
  k: any,
  v: any,
  label = k === "Pair" ? "Stereo" : k
) {
  const graph = graphForId(n.id),
    id = n.id + "." + k,
    out = side === "outputs",
    src = graph.wires.find((e: any) => e[out ? 0 : 1] === id)?.[0],
    c = src ? wireColor(src) : "";
  const scope = out
    ? cardinality(id)
    : src
      ? cardinality(src)
      : isBoundary(n)
        ? "Reducer input"
        : cardinality(id);
  const details = portHelp(nice(id), out, v, scope, !out && src ? nice(src) : "", k === "Pitch");
  return (
    '<div data-port="' +
    id +
    '" ' +
    (out ? 'tabindex="0"' : "") +
    ' aria-label="' +
    esc(nice(id) + (out ? " output" : " input")) +
    '" ' +
    details +
    ' class="jack ' +
    (polyPort(studioState.poly, src || id) ? "many " : "") +
    (out ? "out" : "") +
    '">' +
    label +
    '<i style="--wire:' +
    c +
    '" class="socket ' +
    (c ? "plug" : "") +
    '"></i></div>'
  );
}

export function panel(n: any) {
  const graph = graphForId(n.id);
  const members = graph.nodes.filter((x: any) => x.bundle === n.bundle);
  if (members[0] !== n) return "";
  const has = (k: string) => members.some((a: any) => k.startsWith(a.id + "."));
  const knobs = members
    .map((a: any) => {
      const k = Object.keys(a.p)[0];
      return k ? knob(a, k) : "";
    })
    .join("");
  const io = members
    .map((a: any) => {
      const d = signature(a, types[a.t]);
      return ["inputs", "outputs"]
        .map((side) =>
          Object.entries<any>(d[side])
            .filter(
              ([k]) =>
                side === "outputs" ||
                !graph.wires.some(([s, t]: any) => t === a.id + "." + k && has(s))
            )
            .map(([k, v]) => jack(a, side, k, v))
            .join("")
        )
        .join("");
    })
    .join("");
  return (
    `<article data-bundle="${n.bundle}" class="module bundle" style="--c:${colors[0]}">` +
    `<div class="title">${icon("Rack")}${esc(n.bundleName)}<div class="grow"></div>` +
    `${btn("expand:" + n.bundle, "Open", "down", "ghost")}</div>` +
    `<div class="bundleBody"><small>${members.length} MODULES</small>` +
    `<div class="params wrap">${knobs}</div><div class="jacks wrap">${io}</div></div></article>`
  );
}

export function dress(n?: ModuleNode) {
  dressPanel(dlg, {
    icon,
    checkpoint,
    color: n ? types[n.t].color : "#99e5c1",
    symbol: n?.t || "layers",
    format: (key: string, x: any) => val(types[n!.t].params[key], x),
    description: n ? types[n.t].description : "",
  });
}

export function openScope(id: string) {
  studioState.scopeId = id;
  const n = node(id),
    v = viewFor(graphForId(id));
  studio(cname(id), scopePanel(n, v, resolve(v), laneCount(v), btn));
  dress(n);
}

export function displayHelp(n: ModuleNode, d: any) {
  if (n.t === "string")
    return help({
      title: "String",
      body: "Drag the gold pluck point or the blue pickup. Physical tuning follows tension and density.",
    });
  if (n.t === "membrane" || n.t === "cavity")
    return help({
      title: "Resonant modes",
      body: "Drag to set excitation position. Bars show the energy in each mode.",
    });
  if (n.t === "additive")
    return help({
      title: "Harmonics",
      body: "Draw the level of each partial. The Partials knob sets how many are heard.",
    });
  if (n.t === "vector") return help({ title: "Vector", body: "Drag to blend the four waveforms." });
  if (n.t === "clouds")
    return help({
      title: "Capture buffer",
      body: "The white line records input, the violet line sets Position, and amber marks show grain starts. Freeze holds the captured audio.",
      gestures: [["Drag waveform", "Scrub the capture"]],
    });
  if (n.t === "sampler")
    return help({
      title: "Sample waveform",
      gestures: [
        ["Drag IN or OUT", "Trim the sample"],
        ["Scroll", "Zoom around the pointer"],
        ["Drag waveform", "Pan the view"],
        ["Double-click", "Show the full sample"],
      ],
    });
  const label: Record<string, any> = {
    envelope: "Stage and level of each active envelope",
    fold: "Transfer curve",
    selector: "Selected input",
    diagram: "Settings preview",
    filter: "Small-signal response · Out",
    sweep: "Sweep position",
    delay: "Repeat timing preview",
    segments: "Shape and active positions",
    orbit: "Shape and cycle position",
    duplex: "Live modulator and carrier · waveform preview when stopped",
    modes: "Resonant modes and energy",
    scan: "Surface and scan path",
    network: "Topology and oscillator phases",
    percussion: "Peak history",
  };
  return help({
    title: d.name,
    body: d.description,
    fields: [["Display", label[d.display.kind] || "Live signal"]],
    gestures: special.includes(n.t) ? [["Click", "Open the editor"]] : [],
  });
}

export function controlShown(n: ModuleNode, k: any) {
  const graph = graphForId(n.id),
    id = n.id + "." + k;
  if (
    graph.mods.some((m: Mapping) => m.dest === id) ||
    graph.lanes.some((l: any) => l.some((a: any) => a.dest === id))
  )
    return true;
  if (n.t === "sampler") {
    if (k === "Root") return !sampleMap(n.sample);
    if (k === "Damper") return n.sample?.bank === "grand";
    if (k === "Blend") return sampleMap(n.sample)?.layers > 1;
    if (k === "Crossfade") return n.p.Mode >= 0.75;
  }
  if (n.t === "delay") return delayKnobShown(n, k);
  if (n.t === "cavity" && k === "Volume") return n.p.Geometry >= 0.5;
  if (n.t === "membrane" && k === "Aspect") return n.p.Shape >= 0.5;
  return true;
}

const bodySources = ["string", "cavity", "membrane", "exciter", "additive", "vector", "formant"];

function comboClass(t: string): string {
  if (t === "osc3") return "comboWide ";
  if (t === "envfilter" || t === "envvca") return "comboMid ";
  return "";
}
function subtitleStrip(n: ModuleNode): string {
  return n.desc
    ? `<button type="button" class="modDesc" data-do="edit:${n.id}" title="${esc(n.desc)} · Click to edit description">${esc(n.desc)}</button>`
    : "";
}

export function moduleCard(n: ModuleNode) {
  const graph = graphForId(n.id),
    v = viewFor(graph);
  if (n.bundle && graph.nodes.find((x: any) => x.bundle === n.bundle)?.closed) return panel(n);
  const expanded = n.t === "mycelium" && graph.nodes.length >= 5,
    d = signature(n, types[n.t]),
    j = (side: string) =>
      Object.entries<any>(d[side])
        .map(([k, pv]) => jack(n, side, k, pv))
        .join("");
  const scope = summary(n, v, studioState.poly, studioState.copies);
  const badge = types[n.t].global
    ? "Global"
    : isBoundary(n)
      ? scope.split(" · ")[0]
      : studioState.poly.has(n.id)
        ? "×" + studioState.copies
        : "Shared";
  const options = btn(
    "edit:" + n.id,
    badge + icon("more"),
    "",
    "scopeTag " + (isBoundary(n) ? "reduce" : studioState.poly.has(n.id) ? "poly" : "single"),
    cname(n.id) + " module options",
    {
      title: cname(n.id),
      tag: "Module options",
      body: "Set voice behavior, duplicate or disconnect this module.",
      fields: [["Voicing", scope.split(" · ").join(", ")]],
    }
  );
  const power = canBypass(n.t)
    ? '<button class="bypass ghost" aria-label="' +
      (n.bypass ? "Enable " : "Bypass ") +
      esc(cname(n.id)) +
      '" aria-pressed="' +
      !!n.bypass +
      '" data-do="bypass:' +
      n.id +
      '" ' +
      help({
        title: n.bypass ? "Bypassed" : "Bypass",
        body: n.bypass
          ? "Click to hear the processed signal again."
          : "Listen to the dry input. Modulation and effect tails keep running.",
      }) +
      ">" +
      icon("power") +
      "</button>"
    : "";
  const mini = btn(
    "mini:" + n.id,
    n.mini ? '<span class="stripName">' + esc(d.name) + "</span>" : "",
    n.mini ? "widen" : "compress",
    "ghost shrink",
    (n.mini ? "Restore " : "Minimize ") + cname(n.id)
  );
  const helpers = { jack, knob, optionsBtn: () => options, miniBtn: () => mini };
  if (n.t === "notes") return renderNotesCard(n, d, helpers, subtitleStrip(n));
  if (n.t === "bus") return renderBusCard(n, d, helpers, subtitleStrip(n));
  if (n.t === "mix") return renderMixCard(n, d, helpers, subtitleStrip(n));
  if (n.t === "compin") return renderCompCard(n, d, helpers, subtitleStrip(n));
  if (n.mini)
    return `<article data-id="${n.id}" data-type="${n.t}" class="module narrow ${n.bypass ? "bypassed" : ""}" style="--c:${d.color}">${mini}<div class="jacks">${j("inputs")}${j("outputs")}</div></article>`;
  const bodyCls = bodySources.includes(n.t) ? "bodySource " : "";
  const fxCls =
    stereoFx[n.t] || (!n.seq && types[n.t].outputs?.Out === "stereo") ? "stereoFx " : "";
  const modCls = `${n.seq ? "sequencer " + n.t + " " : ""}${bodyCls}${n.t === "sampler" ? "sampler " : ""}${comboClass(n.t)}${fxCls}${expanded ? "feature " : ""}${studioState.sel.includes(n.id) ? "selected" : ""}`;
  const rangeControl = n.t === "spectrum" ? spectrumRangeSelect(n.id) : "";
  return (
    `<article data-id="${n.id}" data-type="${n.t}" class="module ${modCls}" style="--c:${d.color}"><div class="title" data-move-module>` +
    icon(n.t) +
    `<span class="modName" data-hint="${esc(d.name)}">${esc(d.name)}</span>` +
    analogHeaderButton(n) +
    power +
    compEjectButton(n) +
    options +
    btn("remove:" + n.id, "", "trash", "ghost removeModule", "Delete " + cname(n.id)) +
    mini +
    "</div>" +
    subtitleStrip(n) +
    (n.t === "sampler" ? sampleTools(n) : "") +
    (n.t === "delay" ? delayTools(n) : "") +
    (n.seq
      ? sequencePanel(n, graph)
      : '<div class="display ' +
        (special.includes(n.t) ? "click" : "") +
        '"><canvas data-display="' +
        n.id +
        '" ' +
        (special.includes(n.t)
          ? 'tabindex="0" role="button" aria-label="Edit ' + esc(d.name) + '" '
          : "") +
        displayHelp(n, d) +
        "></canvas>" +
        rangeControl +
        (expanded
          ? '<div class="networkLabel">32 OSCILLATORS · ' + n.edges.length + " LINKS</div>"
          : "") +
        "</div>") +
    '<div class="params">' +
    Object.keys(n.p)
      .filter((k) => controlShown(n, k))
      .map((k) => knob(n, k))
      .join("") +
    '</div><div class="jacks">' +
    j("inputs") +
    '<div class="grow"></div>' +
    j("outputs") +
    "</div></article>"
  );
}
