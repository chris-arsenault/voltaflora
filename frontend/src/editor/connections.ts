import { active, wireColor, nice, view } from "./selection";
import { studioState } from "./state";
import { displayMeter } from "../components/cableDisplay";
import { pad, $, esc, all } from "./dom";
import { signalType } from "../views/views";
import { cardinality } from "./moduleCard";
import { ports } from "../modules/modules";
import { nearestJack, fanOut, ribbons, cablePath } from "./cables";
import { help } from "../components/hints";
import { polyPort } from "../engine/voices";
import { traceSource } from "./trace";

export function watchCable(container: any, index: number) {
  const [key] = active().wires[index];
  const tap = {
    key,
    id: ++studioState.watchId,
    focus: active() === studioState.g ? null : studioState.focusPad,
  };
  const display = displayMeter(container, wireColor(key));
  studioState.cableWatch = { tap, display };
  studioState.work?.port.postMessage({ tap });
  refreshCable(null);
  return () => {
    if (studioState.cableWatch?.tap !== tap) return;
    studioState.cableWatch = null;
    studioState.work?.port.postMessage({ tap: null });
  };
}

export function refreshCable(data: any) {
  if (!studioState.cableWatch) return;
  const { tap, display } = studioState.cableWatch;
  if (data && data.id !== tap.id) return;
  if (studioState.mode && tap.focus !== null) return display(null, "Drums bypassed in scratchpad");
  if (!studioState.run) return display(null, "Playback paused");
  display(data, "Listening…");
}

export function cableInfo(s: any, t: any, type: string) {
  const fields = [
    ["From", nice(s)],
    ["To", nice(t)],
  ];
  if (active() !== studioState.g)
    fields.unshift([
      "Rack",
      studioState.focusPad === "sum"
        ? "Kit bus"
        : "Pad " + pad(Number(studioState.focusPad) + 1) + " · " + active().name,
    ]);
  return { title: signalType[type], tag: cardinality(s), fields };
}

export function cables(point?: any) {
  const svg = $("#wires"),
    rack = $("#rack");
  if (!svg) return;
  studioState.cableMenu?.hidePopover();
  const box = rack.getBoundingClientRect(),
    outs = ports(view(), "outputs");
  svg.setAttribute("width", box.width);
  svg.setAttribute("height", box.height);
  const sockets = new Map(
    [...rack.querySelectorAll("[data-port]")].map((el) => [el.dataset.port, el])
  );
  const snap = point ? nearestJack(rack, point)?.closest<HTMLElement>(".jack.compatible") : null;
  rack.querySelector(".snapped")?.classList.remove("snapped");
  snap?.classList.add("snapped");
  rack.classList.toggle("patching", !!studioState.chosen);
  const paths = [],
    hits = [],
    fan = fanOut(active().wires, sockets);
  const bundles = ribbons(active().wires);
  for (const [i, [s, t]] of (studioState.wire ? active().wires : []).entries()) {
    const start = sockets.get(s),
      end = sockets.get(t);
    if (!start || !end) continue;
    if (s === "kit.Pair" && t === "strips.Main" && end.closest(".passThrough")) continue;
    const bundle = bundles.get(i);
    const grouped =
      bundle &&
      bundle.key !== studioState.openRibbon &&
      bundle.indices.every((j: any) => active().wires[j].every((k: any) => sockets.has(k)));
    const order = fan.get(end);
    const d = cablePath(start, end, box, i, null, grouped ? { stripe: order?.i ?? 0 } : order);
    const ribbon = grouped ? `data-ribbon="${bundle.indices.join(",")}"` : "";
    const info = grouped
      ? help({
          title: "Note ribbon",
          tag: bundle.indices.length + " signals",
          body: nice(s).split(" · ")[0] + " → " + nice(t).split(" · ")[0],
          fields: bundle.indices.map((j: any) => [active().wires[j][0].split(".")[1], "–"]),
          gestures: [
            ["Click", "Separate cables until Esc or the next edit"],
            ["Right-click", "Choose a signal to edit"],
          ],
        })
      : help({
          ...cableInfo(s, t, outs[s]),
          gestures: [
            ["Drag", "Move the nearer end"],
            ["Right-click", "Insert or map a module"],
          ],
        });
    const label = esc("Cable from " + nice(s) + " to " + nice(t));
    // Wide targets sit below all visible strokes so a parallel cord cannot
    // steal the pointer from the actual line under it.
    hits.push(`<path class="cableHit" ${ribbon} data-edge="${i}" d="${d}"/>`);
    paths.push(`<g ${ribbon} class="wire ${grouped ? "ribbon" : ""} ${polyPort(studioState.poly, s) ? "multi" : "single"}" data-edge="${i}" tabindex="0" role="button" aria-label="${label}" aria-haspopup="dialog" style="--c:${wireColor(s)}" ${info}>
    <path class="jacket" d="${d}"/><path class="cord" d="${d}"/><path class="flow" d="${d}"/>
   </g>`);
  }
  if (point && sockets.has(studioState.chosen)) {
    rack.style.setProperty("--trace", wireColor(studioState.chosen));
    const d = cablePath(sockets.get(studioState.chosen), snap, box, active().wires.length, point);
    paths.push(`<path class="loose" stroke="${wireColor(studioState.chosen)}" d="${d}"/>`);
  }
  svg.innerHTML = hits.join("") + paths.join("");
}

export function highlightCable(index: number | null) {
  traceSource(null);
  for (const el of all(".wire.related")) el.classList.remove("related");
  if (index == null) return;
  const [s, t] = active().wires[index],
    rack = $("#rack");
  rack.classList.add("tracing");
  rack.style.setProperty("--trace", wireColor(s));
  for (const key of [s, t])
    rack.querySelector('[data-port="' + key + '"]')?.classList.add("traced");
  const selected = rack.querySelector('.wire[data-edge="' + index + '"]');
  selected?.classList.add("traced");
  if (selected?.dataset.ribbon) {
    for (const i of selected.dataset.ribbon.split(",")) {
      rack.querySelector('.wire[data-edge="' + i + '"]')?.classList.add("related");
      for (const key of active().wires[i])
        rack.querySelector('[data-port="' + key + '"]')?.classList.add("traced");
    }
  }
}
