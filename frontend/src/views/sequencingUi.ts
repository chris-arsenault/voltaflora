import type { ModuleNode } from "../engine/model";
import {
  times,
  directions,
  modes,
  kinds,
  orders,
  steals,
  ranges,
  lanes,
  lengths,
} from "../sequencing/sequencing";
import { help } from "../components/hints";
import { knobDrag } from "../components/valueControl";
import { clamp, roots } from "../engine/values";

const selection = new Map();
const names: Record<string, any> = {
  pitch: "Pitch",
  a: "CV A",
  b: "CV B",
  gate: "Gate",
  velocity: "Velocity",
  chance: "Chance",
  ratchet: "Ratchets",
  accent: "Accent",
  slide: "Slide",
  curve: "Transition",
  cv: "CV",
  mask: "Rhythm",
};
const gates = ["Rest", "Play", "Tie", "Skip"],
  symbols = ["·", "●", "━", "»"],
  curves = ["Hold", "Linear", "Smooth"];
const list = (n: any, fn: any) => Array.from({ length: n }, (_, i) => fn(i)).join("");
const nums = (lo: any, hi: any) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
const lane = (n: ModuleNode) =>
  lanes[n.t]?.split(" ").includes(selection.get(n.id))
    ? selection.get(n.id)
    : lanes[n.t]?.split(" ")[0];
const note = (x: number) => roots[(x + 120) % 12] + (Math.floor(x / 12) - 1);
const label = (n: ModuleNode, k: any, v: any) =>
  k === "pitch"
    ? n.seq.relative
      ? (v > 0 ? "+" : "") + v
      : note(v + 60)
    : k === "curve"
      ? curves[v]
      : k === "gate"
        ? gates[v]
        : +v.toFixed(2);
const cycle = (k: any, v: number) =>
  k === "gate" ? [2, 0, 3, 1][v] : (v + 1) % (ranges[k][1] + 1);
const discrete = (k: any) => ["gate", "mask", "curve", "slide"].includes(k);
const cells = (q: any) => (q.size ? q.size * q.size : q.length);
const at = (q: any, i: number) => (q.size ? Math.floor(i / q.size) * 8 + (i % q.size) : i);
function cell(n: ModuleNode, k: any, i: number) {
  const q = n.seq,
    v = q[k][at(q, i)],
    [lo, hi] = ranges[k];
  const top = (100 * (hi - Math.max(0, v))) / (hi - lo),
    height = Math.max(2, (100 * Math.abs(v)) / (hi - lo));
  const grid = q.size,
    caption = label(n, k, v);
  const state = grid && k !== "gate" ? ["off", "", "tie", "skip"][q.gate[at(q, i)]] : "";
  const mark =
    k === "gate"
      ? symbols[v]
      : k === "curve"
        ? ["⌐", "╱", "∿"][v]
        : discrete(k)
          ? v
            ? "●"
            : "·"
          : grid || q.length <= 16
            ? caption
            : "";
  return `<button class="sqCell ${state} ${discrete(k) ? "bit b" + v : ""}" data-index="${i}" aria-label="${names[k]} ${i + 1} · ${caption}" style="--top:${top}%;--height:${height}%" data-hint="${names[k]} ${i + 1} · ${caption}"><span>${mark}</span></button>`;
}
function editor(n: ModuleNode) {
  const q = n.seq,
    k = lane(n),
    grid = q.size,
    count = cells(q);
  const row = (key: string, cls: any) =>
    `<div class="sqRow ${cls}" data-draw="${key}" style="--cols:${grid || count}">${list(count, (i: any) => cell(n, key, i))}</div>`;
  return grid
    ? row(k, "matrix")
    : (q.pitch && q.gate && k !== "pitch" ? row("pitch", "bars compact") : "") +
        row(k, "bars") +
        (q.gate ? row("gate", "gates") : "");
}
const tools = {
  left: ["Rotate left", "M15 5l-7 7 7 7"],
  right: ["Rotate right", "M9 5l7 7-7 7"],
  mirror: ["Reverse lane", "M12 3v18M8 6L2 16h6ZM16 6l6 10h-6Z"],
  invert: ["Invert lane", "M6 3v18m-4-4 4 4 4-4M18 21V3m-4 4 4-4 4 4"],
  random: ["Randomize lane", "M3 3h18v18H3zM7 7h1m4 5h1m4 5h1M7 17h1M17 7h1"],
};
export function sequencePanel(n: ModuleNode, track: any) {
  const q = n.seq,
    k = lane(n);
  const select = (
    key: string,
    title: string,
    options: any,
    value = q[key],
    format = (x: any) => x
  ) =>
    `<select aria-label="${title}" data-hint="${title}" data-option="${key}">${options.map((x: any) => `<option value="${x}" ${value === x ? "selected" : ""}>${format(x)}</option>`).join("")}</select>`;
  const toggle = (key: string, name: string, body: any) =>
    `<button data-toggle="${key}" aria-pressed="${q[key]}" ${help({ title: name, body })}>${name}</button>`;
  const external = (key: string) => track.wires.some(([, b]: any) => b === n.id + "." + key);
  const rate = (key: string, jack: any) =>
    external(jack)
      ? '<strong data-hint="External clock connected">EXT</strong>'
      : select(key, "Clock division", Object.keys(times));
  let top = "",
    body = "",
    bottom = "";
  if (q.rate) {
    if (q.size) top += "X";
    top += rate("rate", q.size ? "XClock" : "Clock");
    if (q.direction) top += select("direction", "Direction", directions);
    if (q.size)
      top +=
        " Y" +
        rate("yRate", "YClock") +
        select("yDirection", "Y direction", directions) +
        select("size", "Grid size", [4, 8], q.size, (x) => x + "×" + x);
    if (q.length)
      top += select("length", "Length", nums(1, lengths[n.t]), q.length, (x) => x + " steps");
    if (q.mode) top += select("mode", "Run gate behavior", modes);
    bottom +=
      toggle("swing", "Swing", "Follow the project groove on internal clocks.") +
      toggle("loop", "Loop reset", "Restart when the project or scratch loop wraps.");
  }
  if (q.relative !== undefined)
    bottom += toggle(
      "relative",
      q.relative ? "Relative" : "Absolute",
      "Relative steps follow Root or Base. Absolute steps use C4 as zero. Transpose affects both."
    );
  if (q.order)
    top +=
      select("order", "Note order", orders) +
      toggle("latch", "Latch", "Retain the last chord until new notes arrive.") +
      toggle("retrigger", "Restart", "Restart when the first key of a new chord is pressed.");
  if (k) {
    const available = lanes[n.t].split(" ").filter((x) => q.size || x !== "gate");
    if (available.length > 1) bottom += select("lane", "Edit lane", available, k, (x) => names[x]);
    if (n.t === "cvseq")
      bottom += toggle(
        "bipolar",
        q.bipolar ? "± CV" : "+ CV",
        "Choose bipolar or positive output."
      );
    if (n.t !== "arp")
      bottom +=
        '<div class="grow"></div>' +
        Object.entries(tools)
          .map(
            ([key, [name, d]]) =>
              `<button data-transform="${key}" data-hint="${name}" aria-label="${name}"><svg viewBox="0 0 24 24"><path d="${d}"/></svg></button>`
          )
          .join("");
    body = `<div class="sqEdit">${editor(n)}</div>`;
  }
  if (q.ratio) {
    const ratios = [
      ...nums(2, 32)
        .reverse()
        .map((x) => -x),
      ...nums(1, 32),
    ];
    body =
      '<div class="sqDiv">' +
      list(
        8,
        (i: number) =>
          `<label><b data-light="${i}">P${i + 1}</b>${select("ratio." + i, "P" + (i + 1) + " ratio", ratios, q.ratio[i], (x) => (x < 0 ? "÷" + -x : "×" + x))}<input aria-label="P${i + 1} phase offset" type="range" min="0" max="0.99" step=".01" value="${q.offset[i]}" data-option="offset.${i}"><small>${Math.round(100 * q.offset[i])}%</small></label>`
      ) +
      "</div>";
  }
  if (q.kind) {
    top += select("kind", "Socket type", kinds) + select("count", "Channels", nums(2, 8));
    bottom += toggle(
      "reverse",
      q.reverse ? "1 → N" : "N → 1",
      "Switch between one input and many outputs, or many inputs and one output."
    );
    body =
      '<div class="sqSlots">' +
      list(q.count, (i: number) => '<b data-index="' + i + '">' + (i + 1) + "</b>") +
      "</div>";
  }
  if (q.steal) {
    top += "Steal " + select("steal", "Voice priority", steals);
    body =
      '<div class="sqSlots">' +
      list(
        Math.max(track.settings.voices, track.chord?.length || 1),
        (i: number) => '<b data-slot="' + i + '">' + (i + 1) + "</b>"
      ) +
      "</div>";
  }
  if (n.t === "busclock") body = '<div class="sqPhase"><b></b><i></i></div>';
  const guide = q.size
    ? "Drag up or down on a cell. Use the Gate lane for rests, ties and skips."
    : q.gate
      ? "Draw across the bars. Cycle the bottom row through play, rest, tie and skip."
      : q.curve
        ? "Draw across the bars. Click a transition to cycle through hold, linear and smooth."
        : "";
  return `<div class="sq" data-seq="${n.id}"><div class="sqTools">${top}<output ${guide ? help({ title: "Step editor", body: guide }) : ""}>—</output></div>${body}<div class="sqTools">${bottom}</div></div>`;
}
function transform(n: ModuleNode, op: any) {
  const q = n.seq,
    k = lane(n),
    [lo, hi] = ranges[k],
    values = Array.from({ length: cells(q) }, (_, i) => q[k][at(q, i)]);
  if (op === "left") values.push(values.shift());
  if (op === "right") values.unshift(values.pop());
  if (op === "mirror") values.reverse();
  for (let i = 0; i < values.length; i++) {
    let v = values[i];
    if (op === "invert") v = hi + lo - v;
    if (op === "random") v = lo + Math.random() * (hi - lo);
    q[k][at(q, i)] = discrete(k) || k === "pitch" || k === "ratchet" ? Math.round(v) : v;
  }
}
export function bindSequences(main: any, node: any, update: any, checkpoint: any, sync: any) {
  for (const el of main.querySelectorAll("[data-seq]")) {
    const n = node(el.dataset.seq),
      q = n.seq;
    el.oninput = (e: any) => {
      e.stopPropagation();
      if (e.target.type === "range")
        e.target.nextElementSibling.textContent = Math.round(e.target.value * 100) + "%";
    };
    el.onchange = (e: any) => {
      e.stopPropagation();
      const target = e.target,
        [key, i] = target.dataset.option.split("."),
        value = target.value;
      if (key === "lane") {
        selection.set(n.id, value);
        el.querySelector(".sqEdit").innerHTML = editor(n);
        return;
      }
      update(() => {
        if (i != null) q[key][i] = +value;
        else q[key] = typeof q[key] === "number" ? +value : value;
      });
    };
    el.onclick = (e: any) => {
      const b = e.target.closest("button");
      if (!b) return;
      if (e.detail === 0 && b.dataset.index != null) {
        const k = b.parentNode.dataset.draw,
          i = at(q, +b.dataset.index);
        update(() => (q[k][i] = discrete(k) ? cycle(k, q[k][i]) : ranges[k][2]));
      }
      const { toggle, transform: op } = b.dataset;
      if (toggle || op)
        update(() => {
          if (op) transform(n, op);
          else q[toggle] = !q[toggle];
        });
    };
    el.onkeydown = (e: any) => {
      if (!["ArrowUp", "ArrowDown"].includes(e.key) || e.target.dataset.index == null) return;
      e.preventDefault();
      e.stopPropagation();
      const k = e.target.parentNode.dataset.draw,
        i = at(q, +e.target.dataset.index),
        [lo, hi] = ranges[k];
      const delta = discrete(k) || k === "pitch" || k === "ratchet" ? 1 : 0.05;
      checkpoint();
      q[k][i] = clamp(q[k][i] + (e.key === "ArrowUp" ? delta : -delta), lo, hi);
      const row = e.target.parentNode,
        j = +e.target.dataset.index;
      e.target.outerHTML = cell(n, k, j);
      row.children[j].focus({ preventScroll: true });
      sync();
    };
    el.onpointerdown = (e: any) => {
      const row = e.target.closest("[data-draw]");
      if (!row || !e.target.closest("[data-index]") || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const k = row.dataset.draw,
        [lo, hi] = ranges[k],
        box = row.getBoundingClientRect(),
        grid = q.size;
      const start = +e.target.closest("[data-index]").dataset.index,
        initial = q[k][at(q, start)];
      const write = cycle(k, initial);
      const drag = knobDrag(e, initial, { min: lo, max: hi });
      let last = -1,
        prev = initial,
        changed = false;
      row.setPointerCapture(e.pointerId);
      const set = (i: any, v: any) => {
        if (k === "pitch" || k === "ratchet") v = Math.round(v);
        v = clamp(v, lo, hi);
        if (q[k][at(q, i)] === v) return;
        if (!changed) checkpoint();
        changed = true;
        q[k][at(q, i)] = v;
        row.children[i].outerHTML = cell(n, k, i);
        el.querySelector("output").textContent = label(n, k, v);
      };
      const move = (ev: any) => {
        const i = grid
          ? start
          : clamp(Math.floor(((ev.clientX - box.left) * q.length) / box.width), 0, q.length - 1);
        const v = discrete(k)
          ? write
          : grid
            ? drag.move(ev)
            : hi - ((ev.clientY - box.top) * (hi - lo)) / box.height;
        if (last >= 0 && i !== last)
          for (let j = last + Math.sign(i - last); j !== i; j += Math.sign(i - last))
            set(j, prev + ((v - prev) * (j - last)) / (i - last));
        set(i, v);
        prev = v;
        last = i;
      };
      el.dataset.editing = "1";
      move(e);
      row.onpointermove = move;
      row.onlostpointercapture = () => {
        delete el.dataset.editing;
        row.onpointermove = row.onlostpointercapture = null;
        if (changed) sync();
      };
    };
  }
}
export function paintSequences(main: any, signals: any, panels: any) {
  for (const el of main.querySelectorAll("[data-seq]")) {
    const id = el.dataset.seq + ".",
      v = (k: any) => signals?.[id + k],
      index = v("Index"),
      { slots, lights } = panels?.[el.dataset.seq] || {};
    if (!el.dataset.editing)
      el.querySelector("output").textContent =
        index != null
          ? "#" + (index + 1)
          : v("Position") != null
            ? "#" + (v("Position") + 1)
            : slots
              ? slots.filter((v: number) => v >= 0).length + " on"
              : "—";
    for (const b of el.querySelectorAll("[data-index]")) {
      const i = +b.dataset.index;
      b.classList.toggle("now", index === i);
      if (v("X") != null) {
        const size = Math.sqrt(b.parentElement.childElementCount);
        b.classList.toggle("axis", i % size === v("X") || Math.floor(i / size) === v("Y"));
      }
    }
    for (const b of el.querySelectorAll("[data-slot]")) {
      const x = slots?.[+b.dataset.slot];
      b.classList.toggle("now", x >= 0);
      b.textContent = x >= 0 ? note(Math.round(x)) : +b.dataset.slot + 1;
    }
    for (const b of el.querySelectorAll("[data-light]"))
      b.classList.toggle("now", !!lights?.[+b.dataset.light]);
    const bar = el.querySelector(".sqPhase");
    if (bar) {
      bar.firstChild.style.width = (v("Phase") || 0) * 100 + "%";
      bar.lastChild.style.width = (v("Ramp") || 0) * 100 + "%";
    }
  }
}
