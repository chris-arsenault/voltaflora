import { $ } from "./dom";
import { wireColor, nice, node, active } from "./selection";
import { signature } from "../engine/voices";
import { types } from "../modules/modules";

export function traceSource(port: any) {
  const rack = $("#rack");
  if (!rack) return;
  for (const el of rack.querySelectorAll(".traced,.downstream"))
    el.classList.remove("traced", "downstream");
  rack.classList.toggle("tracing", !!port);
  if (!port) return;
  const key = port.dataset.port;
  rack.style.setProperty("--trace", wireColor(key));
  const labels: any[] = [],
    queue = [key],
    seen = new Set();
  port.classList.add("traced");
  function mark(dest: string, depth: boolean, via = false) {
    if (!depth) labels.push(nice(dest) + (via ? " (depth)" : ""));
    const el = rack.querySelector('[data-port="' + dest + '"],[data-knob="' + dest + '"]');
    const id = dest.split(".")[0],
      n = node(id);
    const parent =
      el?.closest("article") ||
      rack.querySelector('[data-id="' + id + '"]') ||
      rack.querySelector('[data-bundle="' + n.bundle + '"]');
    parent?.classList.add("downstream");
    el?.classList.add(depth ? "downstream" : "traced");
    for (const out of Object.keys(signature(n, types[n.t]).outputs)) {
      if (
        n.t === "strips" &&
        !out.startsWith(dest.split(".")[1].replace(/(Vol|Pan|Send[A-C])$/, ""))
      )
        continue;
      queue.push(id + "." + out);
    }
  }
  while (queue.length) {
    const src = queue.shift();
    if (seen.has(src)) continue;
    seen.add(src);
    const depth = src !== key;
    active().wires.forEach(([s, t]: any, i: any) => {
      if (s !== src) return;
      rack
        .querySelector('.wire[data-edge="' + i + '"]')
        ?.classList.add(depth ? "downstream" : "traced");
      mark(t, depth);
    });
    for (const m of active().mods)
      if (m.src === src || m.via === src) mark(m.dest, depth, m.via === src);
  }
  port.dataset.targets =
    labels.length > 4
      ? [...labels.slice(0, 3), "+" + (labels.length - 3) + " more"].join("\n")
      : labels.join("\n");
}
