import type { ModuleNode } from "../engine/model";
import { connectedDomain, ports } from "../modules/modules";
import { activeDisplay, cursors, isNearViewport } from "./samplePanel";
import { studioState } from "./state";
import {
  active,
  graphForId,
  resolveEdge,
  targetGraph,
  viewFor,
  node,
  val,
  param,
} from "./selection";
import { heldInstrumentIndex, isHeldPrefix } from "../engine/laneSignals";
import { pitchLabel } from "../components/visualPanels";
import { renderModuleCanvas, type LivePanelFeed } from "../components/panelCanvas";
import { all, main, $, dlg } from "./dom";
import { paintSequences } from "../views/sequencingUi";
import { clockText } from "./transport";
import { paintDetail } from "./studioController";
import { polyPort } from "../engine/voices";
import { curveView } from "../views/views";
import { drawRange, motion } from "../components/modRings";
import { refreshDepths } from "./modulation";
import { faderPosition } from "../engine/values";
import { deskFrame } from "../views/desk";
import { clipPos } from "./deskController";

export function plot(el: any) {
  const w = el.clientWidth,
    h = el.clientHeight;
  if (el.width !== w * 2 || el.height !== h * 2) {
    el.width = w * 2;
    el.height = h * 2;
  }
  const c = el.getContext("2d");
  c.setTransform(2, 0, 0, 2, 0, 0);
  c.clearRect(0, 0, w, h);
  function line(f: any, col: any, width = 1.5, fill = false) {
    c.beginPath();
    for (let i = 0; i <= w; i++) c.lineTo(i, h * f(i / w));
    c.strokeStyle = col;
    c.lineWidth = width;
    c.stroke();
    if (fill) {
      c.lineTo(w, h);
      c.lineTo(0, h);
      const a = c.createLinearGradient(0, 0, 0, h);
      a.addColorStop(0, col + "50");
      a.addColorStop(1, col + "02");
      c.fillStyle = a;
      c.fill();
    }
  }
  function grid(dx = w / 12, dy = h / 4) {
    c.fillStyle = "#ffffff0d";
    for (let x = 0; x < w; x += dx) c.fillRect(x, 0, 1, h);
    for (let y = 0; y < h; y += dy) c.fillRect(0, y, w, 1);
  }
  function dot(x: any, y: any, r: any, col: any) {
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fillStyle = col;
    c.fill();
  }
  return { c, w, h, line, grid, dot };
}

export function panelDisplay(el: any, n: ModuleNode, large = false) {
  const live = activeDisplay()
    ? ((studioState.display.panels?.[n.id] as LivePanelFeed | undefined) ?? null)
    : null;
  let selected = -1;
  if (large) {
    selected = n.t === "mseg" ? studioState.point : studioState.selected;
  }
  renderModuleCanvas(el, n, {
    running: studioState.run,
    bpm: studioState.g.bpm,
    clip: Boolean(studioState.mode || active() !== studioState.g || studioState.g.clip),
    phase: studioState.phase,
    live,
    effective: studioState.effective,
    signals: studioState.signals,
    traces: studioState.traces,
    phases: studioState.phases,
    banksLoading: studioState.banksLoading,
    cursors: n.t === "sampler" ? cursors(n.id) : undefined,
    selected,
    large,
    sampleRate: studioState.ctx?.sampleRate,
    inputDomain: n.t === "delay" ? connectedDomain(graphForId(n.id), n.id + ".In") : undefined,
  });
  if (n.t === "sampler") {
    const keys = live?.keys ?? [];
    const kb = el.closest("article")?.querySelector(".sampleKeys");
    if (kb) {
      for (const key of kb.children) {
        key.classList.toggle(
          "held",
          keys.some(([x]) => x === +key.dataset.key)
        );
      }
    }
  }
}

export function paint(visibleOnly = false) {
  for (const el of all("[data-display]")) {
    if (visibleOnly && !isNearViewport(el)) continue;
    const n = node(el.dataset.display!);
    if (n) panelDisplay(el, n);
  }
}

export function animate(now: any) {
  requestAnimationFrame(animate);
  if (now - studioState.last < 22) return;
  studioState.last = now;
  const running = activeDisplay();
  if (studioState.tab === "Rack")
    paintSequences(
      main,
      running ? studioState.signals : null,
      running ? studioState.display.panels : null
    );
  if ($("#clock")) $("#clock").textContent = clockText();
  if (
    studioState.tab === "Rack" &&
    (running ||
      studioState.hadDisplay ||
      studioState.auditions.length ||
      Object.keys(studioState.liveHeads).length ||
      studioState.hadHeads)
  )
    paint(true);
  studioState.hadDisplay = running;
  studioState.hadHeads = Object.keys(studioState.liveHeads).length > 0;
  const pads = studioState.mode || !studioState.run ? [] : studioState.display.pads || [];
  for (const el of all('.signalGroup .jack:not([data-port^="note."])')) {
    const [src, k] = el.dataset.port.split(".");
    const pad = src.startsWith("pad") ? pads[+src.slice(3) - 1] : null;
    const heldTrigger = isHeldPrefix(src)
      ? studioState.display.heldTriggers?.[heldInstrumentIndex(src)]
      : studioState.display.leadTrigger;
    const on =
      k === "Trigger"
        ? pad
          ? pad.flash
          : heldTrigger
        : studioState.signals[src + ".Gate"] && studioState.signals[el.dataset.port];
    el.classList.toggle("firing", !!(running && on));
  }
  for (const el of all(".padLine"))
    el.classList.toggle("playing", !!pads[+el.dataset.lane - 1]?.flash);
  if (dlg.open && $("#detail")) paintDetail();
  for (const el of all("[data-value]")) {
    const k = el.dataset.value,
      v = studioState.signals["note." + k] ?? 0;
    const value =
      k === "Pitch"
        ? pitchLabel(v)
        : k === "Velocity"
          ? Math.round(v * 127)
          : k === "Trigger"
            ? +!!studioState.display.trigger
            : ["Pressure", "Timbre", "Bend", "Accent"].includes(k)
              ? +v.toFixed(2)
              : +!!v;
    el.textContent = running ? value : "–";
    el.parentNode.classList.toggle(
      "firing",
      !!(running && value && k !== "Pitch" && k !== "Velocity")
    );
    if (k === "Trigger" && running)
      el.parentNode.dataset.monitor = studioState.display.triggers + " note starts";
    else if (running) el.parentNode.dataset.monitor = "V" + (studioState.display.voice + 1);
    else delete el.parentNode.dataset.monitor;
  }
  if (dlg.open && dlg.classList.contains("routing")) {
    const rGraph = targetGraph();
    const os = ports(viewFor(rGraph), "outputs");
    all("[data-polyread]").forEach((el) => {
      const k = el.dataset.polyread;
      el.textContent = !running
        ? "Paused"
        : (polyPort(studioState.poly, k) ? studioState.perVoice : [studioState.effective])
            .map((x) => val(param(k), x[k] ?? studioState.effective[k] ?? 0))
            .join(" · ");
    });
    all("[data-response]").forEach((el) => {
      const m = rGraph.mods[+el.dataset.response];
      curveView(el, m, os[m.src], running ? (studioState.signals[m.src] ?? 0) : null);
    });
  }
  for (const el of all("[data-meter]")) {
    const k = el.dataset.meter;
    el.style.display = running ? "block" : "none";
    el.setAttribute(
      "transform",
      "rotate(" + ((studioState.effective[k] ?? 0) * 270 - 135) + " 28 28)"
    );
  }
  for (const arc of all(".depthArc")) {
    const raw = +arc.dataset.depth,
      resolved = resolveEdge(raw),
      m = resolved.graph.mods[resolved.index];
    const live = running && !!m;
    arc.classList.toggle("live", live);
    if (!live) continue;
    const [id, key] = m.dest.split(".");
    studioState.restoreArcs = true;
    const origin = studioState.display.baselines?.[m.dest] ?? node(id).p[key];
    drawRange(arc, origin, m.depth, arc.dataset.type, m.polarity);
    motion(arc, origin, studioState.modActivity[raw] ?? 0);
  }
  if (!running && studioState.restoreArcs) {
    refreshDepths();
    studioState.restoreArcs = false;
  }
  for (const el of all(".cursor")) {
    el.hidden = !studioState.mode || !studioState.run;
    el.style.left = "calc(46px + (100% - 46px) * " + studioState.phase + ")";
  }
  for (const el of all("[data-signal]")) {
    const peak = running ? studioState.meters[el.dataset.signal] || 0 : 0;
    el.firstElementChild.style.height = 100 * (1 - faderPosition(peak)) + "%";
    el.classList.toggle("hot", peak >= 1);
  }
  for (const el of all("[data-follow]")) {
    el.hidden = !running;
    el.style.bottom = 100 * (studioState.effective[el.dataset.follow] ?? 0) + "%";
  }
  if ($("#speakerPeak"))
    $("#speakerPeak").value =
      studioState.focusPad === null || !studioState.localMix
        ? studioState.display.peak || 0
        : running
          ? studioState.display.rackPeak || 0
          : 0;
  if (studioState.tab === "Composer")
    deskFrame(
      studioState.mode ? 0 : clipPos(),
      studioState.run && !studioState.mode,
      studioState.elapsed + studioState.phase,
      pads,
      studioState.display.voices
    );
  for (const el of all("[data-peak]")) el.value = studioState.peaks[+el.dataset.peak] || 0;
}
