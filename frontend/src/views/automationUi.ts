import type { ModuleNode, Lane } from "../engine/model";
import { count, beat } from "../sequencing/rhythm";
import { q, unit, grids } from "../sequencing/music";
import { defaultPosition } from "../engine/values";
import { clamp, ports, types } from "../modules/modules";
import { safe } from "./studio";
import { instrumentTracks } from "../library/multiInstrument";

function instRackOptionLabel(name: string, index: number, multi: boolean, mode: number): string {
  if (!multi) return "Instrument";
  const prefix = index === 0 && !mode ? "Inst 1 & Mixer · " : "Inst " + (index + 1) + " · ";
  return prefix + name;
}
import { help } from "../components/hints";
import { knobDrag, knobKey } from "../components/valueControl";
import {
  laneValue,
  prepareLane,
  segment,
  addPoint,
  repeatRange,
  copyRange,
  pasteRange,
} from "../sequencing/automation";

let selected = "",
  tool = "draw",
  snap = "1/16",
  clipboard: any,
  range: any,
  previous: any,
  armed = new WeakSet();
export const writing = (l: any) => !!l && armed.has(l);
export const disarm = () => (armed = new WeakSet());
export function ensureLane(rack: any, mode: any, dest: string, total: number) {
  const ls = rack.lanes[mode],
    [id, k] = dest.split("."),
    v = rack.nodes.find((n: ModuleNode) => n.id === id).p[k];
  let l = ls.find((l: Lane) => l.dest === dest);
  if (!l)
    ls.push(
      (l = {
        dest,
        points: [
          [0, v],
          [1, v],
        ],
        shape: "Linear",
        on: true,
        motion: { span: total },
      })
    );
  l.on = true;
  selected = dest;
  return l;
}
export function automationArc(l: Lane, root: any) {
  let min = 1,
    max = 0;
  const r = l.motion?.repeat,
    [lo, hi] = l.motion?.range || [0, 1];
  const base = r && !r.paused ? l.points.filter((p) => p[0] * l.motion.span < r.start) : l.points;
  for (const points of [base, ...(r && !r.paused ? [r.points, ...Object.values(r.variants)] : [])])
    for (const [, y] of points) {
      min = Math.min(min, y);
      max = Math.max(max, y);
    }
  const a = lo + min * (hi - lo),
    b = lo + max * (hi - lo);
  return `<path class="autoArc" d="M${root(a, 26)}A26 26 0 ${b - a > 2 / 3 ? 1 : 0} 1 ${root(Math.max(b, a + 0.003), 26)}" stroke="#74d9ff" stroke-width="2.5" stroke-linecap="round" fill="none" pointer-events="none"/>`;
}
const glyphs: Record<string, any> = {
  draw: "M4 16 16 4l4 4-12 12H4zM13 7l4 4",
  select: "M5 3l14 10-7 1-4 7z",
  erase: "m3 14 11-11 8 8-10 10H9zM7 10l8 8M12 21h10",
  Linear: "M3 18 21 6",
  Smooth: "M2 18C17 18 7 6 22 6",
  Step: "M2 18h10V6h10",
  repeat: "M16 2l4 4-4 4M20 6H7a4 4 0 0 0-4 4v2m5 10-4-4 4-4M4 18h13a4 4 0 0 0 4-4v-2",
  duplicate: "M8 8h13v13H8zM16 5V3H3v13h2",
  detach: "M3 3l18 18M6 12l-2 2a4 4 0 0 0 6 6l2-2m0-12 2-2a4 4 0 0 1 6 6l-2 2",
  power: "M12 2v10M7 5a9 9 0 1 0 10 0",
  write: "M19 12a7 7 0 1 1-14 0 7 7 0 1 1 14 0",
  add: "M4 12h16M12 4v16",
  trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  back: "M10 5l-7 7 7 7M3 12h18",
  target: "M2 12h6l4-8 4 16 3-8h3",
  copy: "M8 8h13v13H8zM16 5V3H3v13h2",
  paste: "M8 5H4v16h16V5h-4M8 3h8v5H8zM8 13h8m-8 4h6",
};
const icon = (k: any) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${glyphs[k]}"/></svg>`;
const btn = (action: any, title: string, on = false, text = "", body = "", disabled = false) =>
  `<button type="button" data-au="${action}" aria-label="${safe(title)}" aria-pressed="${on}" ${help({ title, body })} ${disabled ? "disabled" : ""}>${icon(action.split(":")[0])}${text}</button>`;
const color = (i: number) =>
  ["#85e8b4", "#ffc58b", "#99ccff", "#c6abff", "#f497bc", "#8bdfef"][i % 6];
function preview(l: any, total: number) {
  const path = Array.from({ length: 101 }, (_, i) =>
    [i, 24 - 22 * laneValue(l, i / 100, total)].join(",")
  ).join(" ");
  return `<svg class="auPreview" viewBox="0 0 100 26" preserveAspectRatio="none"><polyline points="${path}" vector-effect="non-scaling-stroke"/></svg>`;
}
export function mountAutomation(api: any, container: any) {
  const { g, mode, autoRack: rack, nice, update, notify, syncLoop: sync, checkpoint, format } = api;
  const lanes = rack.lanes[mode],
    params = ports(rack, "params"),
    keys = Object.keys(params);
  const bar = count(g),
    total = bar * (mode ? 1 : g.bars);
  const context = [api.focus, mode, total, bar].join("/");
  if (context !== previous) {
    range = [0, Math.min(total, mode || total === bar ? beat(g) : bar)];
    previous = context;
  }
  let l = lanes.find((x: any) => x.dest === selected) || lanes[0];
  selected = l?.dest;
  let picking = !l,
    retarget = false,
    drag: any,
    point: any,
    canvas: any,
    ruler: any,
    line: any,
    read: any,
    live,
    hover: any,
    observer: any;
  const $ = (s: any) => container.querySelector(s),
    value = (x: any) => format(params[l.dest], x);
  const step = () => Math.min(grids[snap], total);
  const snapped = (x: number) => clamp(q(Math.round(x / step()) * step()), 0, total);
  const repeat = () => (l?.motion?.repeat && !l.motion.repeat.paused ? l.motion.repeat : null);
  const activePart = () => segment(l, range[0]);
  const label = (k: any) =>
    nice(k)
      .replace(
        /^Mixer · ([ABC])(Vol|Pan)$/u,
        (_: any, bus: any, p: any) => "Return " + bus + " · " + (p === "Vol" ? "Volume" : p)
      )
      .replace(/ Vol$/, " Volume");
  const name = (k: any) => safe(label(k));
  const tracks = instrumentTracks(g);
  const multi = tracks.length > 1;
  const instEntries = tracks.map((tr, i) => [
    i === 0 ? "main" : "inst:" + i,
    instRackOptionLabel(tr.name, i, multi, mode),
  ]);
  const rackList = mode
    ? instEntries
    : [
        ...instEntries,
        ["sum", "Kit bus"],
        ...g.kit.pads.map((p: any, i: number) => [
          String(i),
          String(i + 1).padStart(2, "0") + " · " + p.patch.name,
        ]),
      ];
  const rackSelect = `<select aria-label="Automation rack" data-rack>${rackList.map(([k, v]) => `<option value="${k}" ${String(api.focus ?? "main") === k ? "selected" : ""}>${safe(v)}</option>`).join("")}</select>`;
  function picker() {
    const groups = new Map();
    for (const k of keys) {
      if (lanes.some((a: any) => a.dest === k)) continue;
      const [id, p] = k.split("."),
        n = rack.nodes.find((n: ModuleNode) => n.id === id);
      if (!groups.has(id)) groups.set(id, { title: types[n.t].name, t: n.t, items: [] });
      const group = groups.get(id);
      group.items.push(
        `<button data-target="${k}" aria-label="Automate ${name(k)}" data-match="${safe((group.title + " " + label(k)).toLowerCase())}">${safe(["strips", "summer"].includes(n.t) ? label(k) : p)}</button>`
      );
    }
    return `<div class="auPicker"><div>${l ? btn("back", "Back to curve") : ""}<strong>${retarget ? "Change parameter" : "Choose a parameter"}</strong><input type="search" placeholder="Find a knob or fader" aria-label="Find a parameter"></div><div class="auChoices">${[...groups.entries()].map(([id, a]) => `<div style="--t:${types[a.t].color}"><b>${api.icon(a.t)}${safe(a.title)}${id.includes("_") ? " " + (rack.nodes.findIndex((n: ModuleNode) => n.id === id) + 1) : ""}</b><div>${a.items.join("")}</div></div>`).join("") || "All parameters have lanes."}</div></div>`;
  }
  function render() {
    observer?.disconnect();
    canvas = ruler = line = read = live = null;
    const index = lanes.indexOf(l),
      r = repeat();
    container.style.setProperty("--ink", color(Math.max(0, index)));
    const sidebar = `<aside class="auRail"><div>${rackSelect}${btn("add", "Add automation lane", picking && !retarget)}</div><div class="auList">${lanes.map((a: any, i: number) => `<div class="auLane ${a === l ? "selected" : ""} ${a.on ? "" : "off"}" style="--lane:${color(i)}"><button data-lane-pick="${i}" aria-pressed="${a === l}">${api.icon(rack.nodes.find((n: ModuleNode) => n.id === a.dest.split(".")[0]).t)}<span>${name(a.dest)}</span>${preview(a, total)}<i></i></button>${btn("power:" + i, (a.on ? "Mute " : "Enable ") + label(a.dest), a.on)}${btn("write:" + i, "Arm " + label(a.dest), writing(a), "", "Move this control in the rack during playback to record its curve.")}</div>`).join("") || "<p>Choose a target here or use <b>Automate</b> on a rack control.</p>"}</div><small>${mode ? "Scratchpad · 1 bar" : g.bars + " bar" + (g.bars === 1 ? "" : "s") + " · " + g.meter.join("/")}</small></aside>`;
    container.innerHTML =
      sidebar +
      (picking
        ? picker()
        : `<div class="auWork">
    <div class="auTools">${["draw", "select", "erase"].map((k, i) => btn(k, ["Draw points", "Select and move", "Erase points"][i], tool === k)).join("")}
    <select data-snap aria-label="Snap automation">${Object.keys(grids)
      .map((k) => `<option ${snap === k ? "selected" : ""}>${k}</option>`)
      .join("")}</select>
    <em></em>${["Linear", "Smooth", "Step"].map((k) => btn(k, k + " interpolation", l.shape === k)).join("")}<em></em>
    ${btn("repeat", r ? "Stop repeating" : "Repeat selection", !!r, "Repeat", r ? "Show the original curve again." : "Link copies of the ruler selection through the end of the sequence.")}
    ${btn("duplicate", "Duplicate selection", false, "", "Copy the selected range to the next position. Ctrl+D")}
    ${r ? btn("detach", "Detach selected repeat", false, "", "Edit this occurrence independently.") : ""}
    <div class="grow"></div>${btn("copy", "Copy selection")}${btn("paste", "Paste at selection", false, "", "", !clipboard)}
    </div>
    <div class="auPlot"><canvas data-ruler aria-label="Select automation range"></canvas><canvas data-curve aria-label="Edit ${name(l.dest)} automation"></canvas><i class="auPlayhead"></i><output class="auHover" hidden></output></div>
    <div class="auBottom"><span data-selection ${help({ title: "Time selection", body: "Drag the ruler to select bars. Hold Shift to select grid divisions. Alt-drag in the graph to move the selected points." })}></span><span>Drag ruler to select · Right-drag to bend · Shift-click to remove</span></div></div>
    <aside class="auInspector"><div><button data-au="target" aria-label="Change automation target" title="Change automation target">${name(l.dest)} ↗</button>${btn("trash", "Remove automation lane")}</div>
    <output data-live></output>
    <span class="auDial"><input type="range" data-edit="point" aria-label="Point value" min="0" max="1" step=".001"><i></i></span>
    <small data-point></small>
    ${["Low", "High", "Tension"].map((k, i) => `<label class="auSlider">${k}<b></b><input aria-label="${k}" type="range" data-edit="${i}" min="${i === 2 ? -3 : 0}" max="${i === 2 ? 3 : 1}" step=".001"></label>`).join("")}
    </aside>`);
    if (picking) return;
    canvas = $("[data-curve]");
    ruler = $("[data-ruler]");
    line = $(".auPlayhead");
    read = $("[data-live]");
    hover = $(".auHover");
    observer = new ResizeObserver(paint);
    observer.observe(canvas);
    bindCanvas();
    paint();
    frame();
  }
  function surface(el: any) {
    const w = el.clientWidth,
      h = el.clientHeight,
      dpr = window.devicePixelRatio || 1;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) {
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
    }
    const c = el.getContext("2d");
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    c.font = "11px monospace";
    return { w, h, c };
  }
  function sections() {
    const r = repeat(),
      span = l.motion?.span || total;
    const list: { points: number[][]; start: number; size: number; end: number; i?: number }[] = [
      { points: l.points, start: 0, size: span, end: r ? Math.min(total, r.start) : total },
    ];
    if (r)
      for (let i = 0; i < Math.ceil((total - r.start) / r.size); i++) {
        const start = r.start + i * r.size;
        list.push({
          points: r.variants[i] || r.points,
          start,
          size: r.size,
          end: Math.min(start + r.size, total),
          i,
        });
      }
    return list;
  }
  function handles() {
    const all = [];
    for (const s of sections())
      for (const p of s.points) {
        const time = s.start + s.size * p[0];
        if (time <= s.end && time <= total && s.end > s.start) all.push({ p, s, time });
      }
    return all;
  }
  const width = () => canvas.clientWidth - 24,
    height = () => canvas.clientHeight - 28;
  const X = (t: number) => 12 + (t / total) * width(),
    Y = (y: any) => 14 + (1 - y) * height();
  function paint() {
    if (!canvas || !canvas.isConnected) return;
    const { w, h, c } = surface(canvas),
      top = surface(ruler),
      d = top.c;
    const ink = color(lanes.indexOf(l)),
      r = repeat(),
      [low, high] = l.motion?.range || [0, 1];
    const x0 = X(range[0]),
      dx = X(range[1]) - x0;
    d.fillStyle = ink + "28";
    d.fillRect(x0, 0, dx, top.h);
    d.fillStyle = ink;
    d.fillRect(x0, top.h - 3, dx, 3);
    c.fillStyle = ink + "09";
    c.fillRect(x0, 0, dx, h);
    const division = Math.min(step(), beat(g));
    function grid(t: any, stroke: any) {
      c.fillStyle = stroke;
      c.fillRect(Math.round(X(t)), 0, 1, h);
    }
    if ((width() * division) / total > 6)
      for (let i = 0; i < total; i += division) grid(i, "#242a2d");
    for (let i = 0; i < total; i += beat(g)) {
      if (!(i % bar) || (width() * beat(g)) / total > 8) grid(i, i % bar ? "#323a3d" : "#4a5357");
      if (!(i % bar) || (width() * beat(g)) / total > 45) {
        d.fillStyle = i % bar ? "#819294" : "#e2ebea";
        d.fillText(i % bar ? "· " + (1 + (i % bar) / beat(g)) : String(1 + i / bar), X(i) + 4, 18);
      }
    }
    for (let i = 0; i <= 4; i++) {
      const y = Y(i / 4);
      c.fillStyle = "#394245";
      c.fillRect(12, y, width(), 1);
      c.fillStyle = "#94a4a7";
      c.fillText(value(low + ((high - low) * i) / 4), 18, y - 4);
    }
    if (r)
      for (const s of sections())
        if (s.i != null) {
          const x = X(s.start),
            size = X(s.end) - x;
          c.fillStyle = s.i % 2 ? "#ffffff05" : "#0000000a";
          c.fillRect(x, 0, size, h);
          c.fillStyle = r.variants[s.i] ? "#ffc483" : ink;
          c.fillRect(x, 0, size - 2, 2);
          if (size > 68) c.fillText(r.variants[s.i] ? "Free" : "↻ " + (s.i + 1), x + size - 46, 17);
        }
    const fill = c.createLinearGradient(0, 0, 0, h);
    fill.addColorStop(0, ink + "42");
    fill.addColorStop(1, ink + "05");
    const pw = width(),
      ph = height();
    const stepPx = Math.max(2, Math.ceil(pw / 400));
    c.beginPath();
    for (let x = 0; x <= pw; x += stepPx) {
      const t = x / pw;
      const v = (laneValue(l, t, total) - low) / (high - low);
      const py = 14 + (1 - v) * ph;
      if (x === 0) c.moveTo(12, py);
      else c.lineTo(x + 12, py);
    }
    if (pw % stepPx !== 0) {
      const v = (laneValue(l, 1, total) - low) / (high - low);
      c.lineTo(pw + 12, 14 + (1 - v) * ph);
    }
    c.strokeStyle = l.on ? ink : "#839597";
    c.lineWidth = 2;
    c.stroke();
    c.lineTo(w - 12, h);
    c.lineTo(12, h);
    c.closePath();
    c.fillStyle = fill;
    c.fill();
    const all = handles();
    if (!point || !all.some((a) => a.p === point.p)) {
      // At a seam prefer the start of the selected copy over the prior endpoint.
      point =
        all.find((a) => a.s.start === range[0] && a.p[0] === 0) ||
        all.find((a) => a.time >= range[0] && a.time < range[1]) ||
        all.find((a) => a.time >= range[0]) ||
        all[0];
    }
    for (const a of all) {
      const hot = a.p === point?.p;
      c.beginPath();
      c.arc(X(a.time), Y(a.p[1]), hot ? 5.7 : 4, 0, Math.PI * 2);
      c.fillStyle = hot ? "#ffda91" : "#151b1c";
      c.fill();
      c.strokeStyle = hot ? "#fff1cc" : ink;
      c.stroke();
    }
    const p = point?.p;
    const current = p?.[1] ?? 0;
    const knob = $("[data-edit=point]");
    knob.value = current;
    knob.disabled = !p;
    knob.parentNode.style.setProperty("--angle", current * 270 + "deg");
    $("[data-point]").textContent = p
      ? "Point · " + value(low + current * (high - low))
      : "No point selected";
    for (const [i, x] of [low, high, Math.log2(p?.[2] || 1)].entries()) {
      const input = $('[data-edit="' + i + '"]');
      input.value = x;
      input.disabled = i === 2 && (!p || !p[0] || l.shape !== "Linear");
      input.previousElementSibling.textContent = i === 2 ? +(2 ** x).toFixed(2) + "×" : value(x);
    }
    const pos = (t: number) =>
      1 +
      Math.floor(t / bar) +
      "." +
      (1 + Math.floor((t % bar) / beat(g))) +
      "." +
      Math.round((t % beat(g)) * unit);
    $("[data-selection]").textContent = pos(range[0]) + "  –  " + pos(range[1]);
    const thumb = $(".auLane.selected .auPreview");
    if (thumb) thumb.outerHTML = preview(l, total);
  }
  function frame() {
    if (!canvas) return;
    const x = clamp(api.playPosition()),
      v = l.on ? laneValue(l, x, total) : 0;
    line.style.left = X(x * total) + "px";
    line.hidden = !api.isPlaying();
    read.textContent = l.on ? value(v) : "Muted";
    container.querySelectorAll(".auLane i").forEach((el: any, i: any) => {
      const a = lanes[i];
      el.style.width = (a.on ? 100 * laneValue(a, x, total) : 0) + "%";
    });
  }
  function hit(e: any) {
    const rect = canvas.getBoundingClientRect(),
      x = e.clientX - rect.left,
      y = e.clientY - rect.top;
    const time = total * clamp((x - 12) / width()),
      v = clamp(1 - (y - 14) / height());
    let best = 12,
      near;
    for (const a of handles()) {
      const distance = Math.hypot(X(a.time) - x, Y(a.p[1]) - y);
      if (distance <= best) {
        best = distance;
        near = a;
      }
    }
    return { x, y, time, v, near };
  }
  function erase(a: any) {
    if (!a || a.p[0] === 0 || a.p[0] === 1)
      return notify("Endpoints stay in place. Drag vertically to change their value.");
    const ps = a.s.points;
    checkpoint();
    ps.splice(ps.indexOf(a.p), 1);
    point = null;
    sync();
    paint();
  }
  function bindCanvas() {
    canvas.oncontextmenu = (e: any) => e.preventDefault();
    canvas.onpointerdown = (e: any) => {
      if (drag || ![0, 2].includes(e.button)) return;
      e.preventDefault();
      const h = hit(e);
      if (e.button === 0 && (e.shiftKey || tool === "erase")) {
        if (h.near) erase(h.near);
        return;
      }
      if (!h.near && tool === "select" && !e.button && !e.altKey) return;
      checkpoint();
      prepareLane(l, total);
      const t = Math.min(total - 1e-8, h.time),
        s = segment(l, t);
      point = h.near;
      if (point && point.s.i == null) point.s.size = l.motion.span;
      if (e.button === 2) {
        if (!point || point.p[0] === 0)
          point = {
            p: s.points.find((p: any) => p[0] > (t - s.start) / s.size) || s.points.at(-1),
            s,
          };
        l.shape = "Linear";
      } else if (!point && e.altKey) point = { p: s.points[0], s };
      else if (!point) {
        const tx = clamp(snapped(h.time), s.start, s.start + s.size);
        point = { p: addPoint(s.points, (tx - s.start) / s.size, h.v), s };
      }
      drag = {
        bend: e.button === 2,
        origin: h.y,
        curve: point.p[2] || 1,
        alt: e.altKey,
        initial: h,
      };
      if (e.altKey && !e.button) {
        const seen = new Set();
        drag.group = handles()
          .filter((a) => {
            if (a.time < range[0] || a.time > range[1] || seen.has(a.p)) return false;
            seen.add(a.p);
            return true;
          })
          .map((a) => ({ ...a, y: a.p[1], x: a.p[0] }));
        // Only move free interior points, keeping endpoints and neighbors ordered.
        drag.before = -Infinity;
        drag.after = Infinity;
        for (const { p, s, x } of drag.group) {
          const i = s.points.indexOf(p);
          if (!x || x === 1) continue;
          if (!seen.has(s.points[i - 1]) || !s.points[i - 1][0])
            drag.before = Math.max(drag.before, (s.points[i - 1][0] - x) * s.size + 1 / unit);
          if (!seen.has(s.points[i + 1]) || s.points[i + 1][0] === 1)
            drag.after = Math.min(drag.after, (s.points[i + 1][0] - x) * s.size - 1 / unit);
        }
      }
      canvas.setPointerCapture(e.pointerId);
      paint();
      sync();
    };
    canvas.onpointermove = (e: any) => {
      const h = hit(e),
        [lo, hi] = l.motion?.range || [0, 1];
      canvas.style.cursor = h.near ? "grab" : "crosshair";
      hover.hidden = false;
      hover.style.left = clamp(h.x + 12, 0, canvas.clientWidth - 102) + "px";
      hover.style.top = Math.max(h.y, 32) + "px";
      hover.textContent = value(lo + h.v * (hi - lo));
      if (!drag) return;
      const { p, s } = point;
      if (drag.group) {
        const delta = clamp(
          snapped(h.time) - snapped(drag.initial.time),
          Math.min(0, drag.before),
          Math.max(0, drag.after)
        );
        for (const a of drag.group) {
          a.p[1] = clamp(a.y + (drag.origin - h.y) / height());
          if (a.x && a.x !== 1) a.p[0] = a.x + delta / a.s.size;
        }
      } else if (drag.bend) {
        p[2] = clamp(drag.curve * 2 ** ((h.y - drag.origin) / 38), 0.125, 8);
        hover.textContent = "Bend " + p[2].toFixed(2) + "×";
      } else {
        const i = s.points.indexOf(p),
          x = (snapped(h.time) - s.start) / s.size;
        if (i > 0 && i < s.points.length - 1 && x > s.points[i - 1][0] && x < s.points[i + 1][0])
          p[0] = x;
        p[1] = h.v;
      }
      sync();
      paint();
    };
    canvas.onpointerleave = () => (hover.hidden = true);
    canvas.onpointerup = canvas.onpointercancel = () => {
      const bend = drag?.bend;
      drag = null;
      hover.hidden = true;
      if (bend) render();
    };
    const time = (e: any) =>
      clamp((e.clientX - ruler.getBoundingClientRect().left - 12) / width()) * total;
    let start: any;
    ruler.onpointerdown = (e: any) => {
      if (e.button) return;
      start = time(e);
      ruler.setPointerCapture(e.pointerId);
      ruler.onpointermove(e);
    };
    ruler.onpointermove = (e: any) => {
      if (start == null) return;
      const t = time(e),
        a = Math.min(t, start),
        b = Math.max(t, start);
      const size = mode || e.shiftKey || total === bar ? step() : bar;
      range = [
        q(Math.floor(a / size) * size),
        Math.min(total, q((Math.floor(b / size) + 1) * size)),
      ];
      if (range[0] >= total) range = [Math.max(0, total - size), total];
      point = null;
      paint();
    };
    ruler.onpointerup = ruler.onpointercancel = (e: any) => {
      if (start == null) return;
      const click = (Math.abs(start - time(e)) * width()) / total < 3;
      start = null;
      if (click && !mode) api.seek(range[0] / total);
    };
  }
  function act(k: any, i?: any) {
    if (k === "back" || k === "add" || k === "target") {
      picking = k !== "back";
      retarget = k === "target";
      render();
      $("input[type=search]")?.focus();
      return;
    }
    if (!l) return;
    if (k === "power")
      return update(() => {
        const a = lanes[i];
        a.on = !a.on;
        if (!a.on) armed.delete(a);
      });
    if (k === "write") {
      const a = lanes[i];
      if (writing(a)) armed.delete(a);
      else {
        if (!a.on) checkpoint();
        armed.add(a);
        a.on = true;
        notify("Armed · move " + label(a.dest) + " in the rack during playback");
      }
      sync();
      render();
      return;
    }
    if (["draw", "select", "erase"].includes(k)) {
      tool = k;
      render();
      return;
    }
    if (k === "trash") return update(() => lanes.splice(lanes.indexOf(l), 1));
    if (["Linear", "Smooth", "Step"].includes(k)) return update(() => (l.shape = k));
    const [a, b] = range;
    if (k === "repeat") {
      if (!repeat() && a === 0 && b === total)
        return notify("Select a shorter range. Shift-drag on the ruler for beats.");
      return update(() => repeatRange(l, total, a, b));
    }
    if (k === "copy") {
      clipboard = copyRange(structuredClone(l), total, a, b);
      render();
      return notify("Curve copied");
    }
    if (k === "detach" && repeat()) {
      if (a < repeat().start) return notify("Select a linked copy on the ruler.");
      return update(() => {
        const s = activePart();
        repeat().variants[s.i!] = structuredClone(s.points);
      });
    }
    if (k === "duplicate" || k === "paste") {
      const copy = k === "paste" ? clipboard : copyRange(structuredClone(l), total, a, b);
      if (!copy) return;
      const dest =
        k === "paste" ? a : repeat() && a >= repeat().start ? activePart().start + copy.size : b;
      if (dest >= total)
        return notify(
          "No space after the selection. Extend the sequence or choose an earlier range."
        );
      update(() => {
        if (!pasteRange(l, total, dest, copy))
          throw Error("Select a range that fits before the next boundary.");
        range = [dest, Math.min(total, dest + copy.size)];
      });
    }
  }
  container.onclick = (e: any) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.target) {
      const key = b.dataset.target;
      return update(() => {
        if (retarget) {
          l.dest = key;
          selected = key;
        } else ensureLane(rack, mode, key, total);
      });
    }
    if (b.dataset.lanePick !== undefined) {
      l = lanes[+b.dataset.lanePick];
      selected = l.dest;
      picking = false;
      point = null;
      render();
      return;
    }
    if (b.dataset.au) act(...(b.dataset.au.split(":") as [string, string]));
  };
  container.onchange = (e: any) => {
    if (e.target.matches("[data-snap]")) {
      snap = e.target.value;
      paint();
    }
    if (e.target.matches("[data-rack]")) api.switchRack(e.target.value);
  };
  container.onpointerdown = (e: any) => {
    const dial = (e.target as Element).closest?.(".auDial") as HTMLElement | null;
    if (dial && !e.button) {
      const input = dial.querySelector<HTMLInputElement>("[data-edit=point]");
      if (!input || input.disabled) return;
      checkpoint();
      e.preventDefault();
      e.stopPropagation();
      input.focus({ preventScroll: true });
      dial.setPointerCapture(e.pointerId);
      const drag = knobDrag(e, +input.value);
      dial.onpointermove = (ev: PointerEvent) => {
        if (!dial.hasPointerCapture(ev.pointerId)) return;
        input.value = String(drag.move(ev));
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      dial.onlostpointercapture = () => (dial.onpointermove = null);
      return;
    }
    const input = e.target;
    if (e.button || !input.matches("[data-edit]")) return;
    checkpoint();
  };
  container.ondblclick = (e: MouseEvent) => {
    const input = (e.target as Element)
      .closest?.(".auDial")
      ?.querySelector<HTMLInputElement>("[data-edit=point]");
    if (!input || input.disabled) return;
    const [low, high] = l.motion?.range || [0, 1];
    checkpoint();
    input.value = String(clamp((defaultPosition(params[l.dest]) - low) / (high - low)));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  container.onkeydown = (e: any) => {
    if (e.target.matches("[data-edit]") && !e.repeat && /^(Arrow|Home|End|Page)/.test(e.key))
      checkpoint();
    if (e.target.matches("[data-edit=point]")) {
      const next = knobKey(e, +e.target.value);
      if (next !== null) {
        e.preventDefault();
        e.target.value = next;
        e.target.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    if (e.target.matches("input[type=range],select") && (e.metaKey || e.ctrlKey) && key(e))
      e.preventDefault();
  };
  container.oninput = (e: any) => {
    const input = e.target;
    if (input.type === "search") {
      const query = input.value.trim().toLowerCase();
      for (const btn of container.querySelectorAll("[data-match]"))
        btn.hidden = !btn.dataset.match.includes(query);
      for (const div of container.querySelectorAll(".auChoices>div"))
        div.hidden = !div.querySelector("button:not([hidden])");
      return;
    }
    const k = input.dataset.edit;
    if (k == null) return;
    const m = prepareLane(l, total),
      v = +input.value;
    if (k === "point") point.p[1] = v;
    else if (k === "2") point.p[2] = 2 ** v;
    else {
      const bounds = (m.range ??= [0, 1]);
      bounds[k] = k === "0" ? Math.min(bounds[1] - 0.001, v) : Math.max(bounds[0] + 0.001, v);
    }
    paint();
    sync();
  };
  function key(e: any) {
    if (!l || picking || drag) return false;
    if (e.ctrlKey || e.metaKey) {
      const action = ({ d: "duplicate", v: "paste", c: "copy" } as Record<string, string>)[
        e.key.toLowerCase()
      ];
      if (action) {
        if (!e.repeat) act(action);
        return true;
      }
    }
    if (["Backspace", "Delete"].includes(e.key)) {
      if (!e.repeat) erase(point);
      return true;
    }
    return false;
  }
  render();
  return { frame, key, disconnect: () => observer?.disconnect(), busy: () => !!drag };
}
