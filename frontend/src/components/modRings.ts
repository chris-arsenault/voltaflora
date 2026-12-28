import type { Mapping } from "../engine/model";
import { clamp } from "../engine/values";
import { domains } from "../engine/bindings";
import { help } from "./hints";

export const percent = (x: number) => (x > 0 ? "+" : "") + Math.round(x * 100) + "%";
function point(v: number, r: number) {
  const angle = (v * 1.5 - 0.75) * Math.PI;
  return [28 + Math.sin(angle) * r, 28 - Math.cos(angle) * r];
}
export function arcSpan(base: any, depth: number, type: string, polarity?: any) {
  const bipolar =
    polarity === "bipolar" ||
    (polarity !== "positive" && (type === "pitch" || domains[type].range[0] < 0));
  const end = clamp(base + depth);
  const start = clamp(base - (bipolar ? depth : 0));
  return [start, end];
}
export function drawRange(group: any, base: any, depth: number, type: string, polarity: any) {
  const r = +group.dataset.radius,
    [start, end] = arcSpan(base, depth, type, polarity);
  const path =
    "M" +
    point(start, r) +
    " A" +
    r +
    " " +
    r +
    " 0 " +
    (Math.abs(end - start) > 2 / 3 ? 1 : 0) +
    " " +
    (end > start ? 1 : 0) +
    " " +
    point(end, r);
  for (const el of group.querySelectorAll("path")) el.setAttribute("d", path);
  group.querySelector(".depthEnd").setAttribute("transform", "translate(" + point(end, r) + ")");
  group.setAttribute("aria-valuenow", Math.round(depth * 100));
  group.setAttribute("aria-valuetext", percent(depth));
}
export function ringMarkup(
  routes: any,
  key: string,
  outputs: any,
  color: (key: string) => string,
  nice: any,
  esc: any,
  offset = 0
) {
  const indices: any[] = [];
  routes.forEach((m: Mapping, i: any) => {
    if (m.dest === key) indices.push(i);
  });
  if (!indices.length) return "";
  const spacing = Math.min(4, 8 / Math.max(1, indices.length - 1));
  return indices
    .map((index, i) => {
      const m = routes[index],
        src = nice(m.src),
        r = 25 + i * spacing;
      const label = src + " modulation depth on " + nice(key);
      const info = help({
        title: src,
        tag: percent(m.depth),
        fields: [["Modulates", nice(key)], ...(m.via ? [["Depth via", nice(m.via)]] : [])],
        gestures: [
          ["Drag up or right", "Raise the depth"],
          ["Shift + drag", "Fine adjustment"],
          ["Right-click", "Edit mapping"],
        ],
      });
      return `<g class="depthArc" role="slider" tabindex="0" aria-label="${esc(label)}" aria-valuemin="-100" aria-valuemax="100" data-depth="${index + offset}" data-radius="${r}" data-type="${outputs[m.src]}" style="--route:${color(m.src)}" ${info}>
   <path class="depthRange"/><path class="depthHit" stroke-width="${indices.length === 1 ? 8 : spacing}"/>
   <g class="depthEnd"><circle r="2.3"/><circle class="endHit" r="${indices.length === 1 ? 4.5 : 2.2}"/></g>
   <path class="depthLive"/><circle class="depthDot" r="1.8"/></g>`;
    })
    .join("");
}
/** Depth is signed, but moves at the same rate as the knob it surrounds. */
export const DEPTH_RANGE = { min: -1, max: 1, span: 1 };

export function motion(group: any, base: any, delta: any) {
  const r = +group.dataset.radius,
    to = clamp(base + delta);
  const path =
    "M" +
    point(base, r) +
    " A" +
    r +
    " " +
    r +
    " 0 " +
    (Math.abs(to - base) > 2 / 3 ? 1 : 0) +
    " " +
    (to > base ? 1 : 0) +
    " " +
    point(to, r);
  group.querySelector(".depthLive").setAttribute("d", path);
  group.querySelector(".depthDot").setAttribute("transform", "translate(" + point(to, r) + ")");
}

// A transient, non-interactive layer. All geometry is relative to the
// rack so the overlay follows scrolling without altering the layout.
export function routeOverlay(
  rack: any,
  routes: any,
  focus: any,
  color: (key: string) => string,
  offset = 0
) {
  if (!rack) return;
  rack.querySelector(".modLinks")?.remove();
  for (const el of rack.querySelectorAll(".modTarget,.modSource,.modFocus"))
    el.classList.remove("modTarget", "modSource", "modFocus");
  rack.classList.remove("mapping");
  if (!focus || rack.matches(".patching,.movingEnd,.moduleDrag")) return;
  const src = focus.closest(".jack.out")?.dataset.port;
  const dest = focus.closest("[data-knob]")?.dataset.knob;
  const arc = focus.closest("[data-depth]")?.dataset.depth;
  if (!src && !dest) return;
  const box = rack.getBoundingClientRect(),
    paths = [];
  for (const [i, m] of routes.entries()) {
    const depthIdx = i + offset;
    if (arc != null && depthIdx !== +arc) continue;
    if (dest ? m.dest !== dest : m.src !== src && m.via !== src) continue;
    const control = rack.querySelector('[data-knob="' + m.dest + '"]');
    const target = control || rack.querySelector('[data-id="' + m.dest.split(".")[0] + '"]');
    if (!target) continue;
    const b = (control?.querySelector("svg,.cap") || target).getBoundingClientRect();
    const u = b.left - box.x + b.width / 2,
      v = b.bottom - box.y - 2;
    target.classList.add("modTarget");
    control?.querySelector('[data-depth="' + depthIdx + '"]')?.classList.add("modFocus");
    for (const key of [m.src, m.via]) {
      if (!key || (src && src !== key)) continue;
      const source = rack.querySelector('[data-port="' + key + '"]');
      if (!source) continue;
      source.classList.add("modSource");
      const a = source.querySelector("i").getBoundingClientRect();
      const x = a.left - box.x + a.width / 2,
        y = a.top - box.y + a.height / 2;
      const slack = Math.min(86, 24 + Math.abs(x - u) * 0.15);
      const d = `M${x} ${y} C${x} ${y + slack} ${u} ${v + slack} ${u} ${v}`;
      paths.push(
        `<g style="--route:${color(key)}"><path class="modUnder" d="${d}"/><path class="modLine" d="${d}" stroke-dasharray="${key === m.via ? "1 5" : "5 4"}"/><circle cx="${u}" cy="${v}" r="3"/></g>`
      );
    }
  }
  if (!paths.length) return;
  rack.classList.add("mapping");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("modLinks");
  svg.setAttribute("width", box.width);
  svg.setAttribute("height", box.height);
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = paths.join("");
  rack.append(svg);
}
