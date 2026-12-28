import { clamp } from "../engine/values";
import { knobDrag, knobKey } from "./valueControl";

const emit = (el: any, type: string) => el.dispatchEvent(new Event(type, { bubbles: true }));
const paths: Record<string, any> = {
  "1": "M3 19L21 5",
  "2": "M3 19Q18 19 21 5",
  "3": "M3 19C18 19 20 19 21 5",
  "0.5": "M3 19Q4 6 21 5",
  drawn: "M3 19L7 8L13 13L21 4",
  Sine: "M2 12Q7 -4 12 12T22 12",
  Saw: "M3 19L12 5V19L21 5",
  Triangle: "M2 17L7 5L17 19L22 7",
  Square: "M2 18V6H12V18H22",
  native: "M3 12H21M12 5V19",
  positive: "M4 12H20M12 4V20",
  bipolar: "M2 12H9M14 12H22M18 8V16",
};
function segments(el: any) {
  const label = el.closest("label"),
    key = el.dataset.field || el.dataset.setting;
  if (!label || !key || el.options.length < 2 || el.options.length > 8) return;
  const title = label.firstChild.textContent.trim();
  const box = document.createElement("div");
  box.className = "switchBank";
  const caption = document.createElement("span");
  caption.textContent = title;
  box.append(caption);
  const group = document.createElement("div");
  group.role = "group";
  group.setAttribute("aria-label", title);
  for (const opt of el.options) {
    const b = document.createElement("button");
    b.type = "button";
    b.title = opt.text;
    b.setAttribute("aria-label", opt.text);
    b.setAttribute("aria-pressed", opt.selected);
    const id = key === "curve" ? opt.value : opt.text;
    if (paths[id] && ["curve", "node.carrier", "node.modWave", "node.mode"].includes(key))
      b.innerHTML = `<svg viewBox="0 0 24 24"><path d="${paths[id]}"/></svg>`;
    else b.textContent = opt.text;
    b.onclick = () => {
      el.value = opt.value;
      for (const sibling of group.children)
        sibling.setAttribute("aria-pressed", String(sibling === b));
      emit(el, "change");
    };
    group.append(b);
  }
  label.replaceWith(box);
  el.hidden = true;
  box.append(group, el);
}
/** Number fields record their own undo step when they change. */
function resetDial(el: HTMLInputElement, checkpoint: (() => void) | null) {
  const reset = clamp(+el.dataset.default!, +el.min, +el.max);
  if (+el.value === reset) return;
  checkpoint?.();
  el.value = String(reset);
  emit(el, "input");
  emit(el, "change");
}
function dial(el: any, { format, checkpoint }: any) {
  const label = el.closest("label"),
    name = label.firstChild.textContent.trim();
  const real = el.type === "number",
    lo = +el.min,
    hi = +el.max;
  const param = el.dataset.setting?.split(".")[0] === "param" && el.dataset.setting.slice(6);
  if (param || el.id === "baseline") {
    el.step = "0.000001";
    el.value = el.defaultValue;
  }
  const caption = document.createElement("span");
  caption.textContent = name;
  const face = document.createElement("span");
  face.className = "dialFace";
  face.innerHTML =
    '<svg viewBox="0 0 56 56"><g transform="rotate(135 28 28)"><circle cx="28" cy="28" r="23" pathLength="100" stroke-dasharray="75 100"/><circle cx="28" cy="28" r="23" pathLength="100"/></g></svg><i></i>';
  const out = document.createElement("output");
  label.className = "panelDial";
  label.replaceChildren(caption, face, real ? el : out);
  if (!real) {
    face.append(el);
    el.onkeydown = (e: any) => {
      const next = knobKey(e, +el.value, { min: lo, max: hi, quantum: +el.step });
      if (next === null) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) checkpoint();
      el.value = next;
      emit(el, "input");
      paint();
    };
  }
  el.setAttribute("aria-label", name);
  const arc = face.querySelector("circle:last-child");
  function paint() {
    const x = Math.max(0, Math.min(1, (+el.value - lo) / (hi - lo)));
    arc!.setAttribute("stroke-dasharray", 75 * x + " 100");
    face.style.setProperty("--angle", -135 + 270 * x + "deg");
    out.textContent = param || el.id === "baseline" ? format(param, +el.value) : el.value;
    if (!real) el.setAttribute("aria-valuetext", out.textContent);
  }
  paint();
  el.addEventListener("input", paint);
  face.ondblclick = () => resetDial(el, real ? null : checkpoint);
  face.onpointerdown = (e) => {
    if (e.button) return;
    e.preventDefault();
    e.stopPropagation();
    el.focus({ preventScroll: true });
    face.setPointerCapture(e.pointerId);
    const drag = knobDrag(e, +el.value, { min: lo, max: hi });
    let changed = false;
    face.onpointermove = (ev) => {
      if (!face.hasPointerCapture(ev.pointerId)) return;
      const v = drag.move(ev);
      const next = real ? Math.round(v) : Math.round(v / (+el.step || 1)) * (+el.step || 1);
      if (+el.value === next) return;
      if (!changed && !real) checkpoint();
      changed = true;
      el.value = +next.toFixed(6);
      emit(el, "input");
      paint();
    };
    face.onlostpointercapture = () => {
      face.onpointermove = null;
      if (changed) emit(el, "change");
    };
  };
}
export function dressPanel(box: any, opts: any) {
  const { icon, color, symbol, description } = opts;
  const routing = box.classList.contains("routing");
  box.classList.add("instrumentDesk");
  box.style.setProperty("--accent", color);
  const title = box.querySelector("h2");
  title.insertAdjacentHTML("afterbegin", icon(symbol));
  if (description && !box.querySelector(".scopeDescription"))
    title.dataset.help = JSON.stringify({ title: title.textContent, body: description });
  if (routing) {
    const lane = box.querySelector(".modEdit");
    const base = box.querySelector("#baseline");
    if (base && lane) {
      lane.querySelector(".modLimits").prepend(base.closest("label"));
      box.querySelector("#val").hidden = true;
    }
    if (!lane) return;
    if (box.querySelectorAll(".modList>button").length <= 3)
      box.querySelector(".modSplit").classList.add("fewRoutes");
    const path = lane.querySelector(".modPath");
    path.insertAdjacentHTML("afterbegin", icon("routing"));
    lane.querySelector(".modShape strong").insertAdjacentHTML("afterbegin", icon("Modulation"));
    const depth = lane.querySelector("[data-field=depth]");
    const paint = () => {
      depth.style.setProperty("--a", Math.min(50, 50 + depth.value / 2) + "%");
      depth.style.setProperty("--b", Math.max(50, 50 + depth.value / 2) + "%");
    };
    paint();
    depth.addEventListener("input", paint);
    depth.ondblclick = () => {
      depth.value = 0;
      emit(depth, "input");
    };
    lane.querySelectorAll("select[data-field=curve],select[data-field=polarity]").forEach(segments);
    lane.querySelectorAll(".modLimits input").forEach((el: any) => dial(el, opts));
    return;
  }
  box.querySelectorAll("select[data-setting]").forEach(segments);
  for (const el of box.querySelectorAll(
    'input[type=range][data-setting],input[data-setting="scope.cents"]'
  ))
    dial(el, opts);
  for (const grid of box.querySelectorAll(".formGrid")) {
    const dials = grid.querySelectorAll(".panelDial");
    if (!dials.length) continue;
    const strip = document.createElement("div");
    strip.className = "panelDials";
    grid.after(strip);
    strip.append(...dials);
  }
}
