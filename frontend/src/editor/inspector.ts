import { resolveEdge, viewFor, wireColor, nice, cname } from "./selection";
import { studioState } from "./state";
import { ports, clamp } from "../modules/modules";
import { choose, insertOnCable } from "./patchActions";
import { $, toast } from "./dom";
import { drawHint } from "../components/hints";
import { cableInfo, watchCable, highlightCable } from "./connections";
import { branches, targets as modulationTargets, withBranch } from "./cableMap";
import { newNames } from "./files";
import type { Mapping, ModuleNode } from "../engine/model";
import { mods } from "./routes";
import { update } from "./history";
import { lockDefaults } from "../documents/validation";
import { insertMenu } from "./patchEdit";

export function inspectCable(rawIndex: number, e: any) {
  const { graph, index, offset } = resolveEdge(rawIndex),
    graphView = viewFor(graph),
    edge = graph.wires[index];
  if (!edge || studioState.drag) return;
  const [s, t] = edge,
    type = ports(graphView, "outputs")[s];
  studioState.cableMenu?.hidePopover();
  if (studioState.chosen) choose("");
  const anchor =
    $('.wire[data-edge="' + rawIndex + '"]') ||
    (e.target as HTMLElement).closest<HTMLElement>(".jack") ||
    $('[data-port="' + t + '"]');
  const menu = document.createElement("div");
  menu.id = "cableMenu";
  menu.popover = "auto";
  menu.setAttribute("role", "dialog");
  menu.setAttribute("aria-label", "Cable modulation and routing");
  menu.style.setProperty("--tint", wireColor(s));
  drawHint(menu, cableInfo(s, t, type));
  const release = watchCable(menu, rawIndex);
  const mapping = document.createElement("div");
  mapping.className = "cableMap";
  const section = graph.nodes.find((n: ModuleNode) => n.id === t.split(".")[0])?.section;
  const allocate = newNames(graph, section);
  const options = branches(graphView, s, t, allocate);
  menu.append(mapping);
  const close = () => menu.hidePopover();
  const button = (parent: any, label: string, fn: any, cls = "") => {
    const b = document.createElement("button");
    b.textContent = label;
    b.className = cls;
    b.onclick = () => {
      close();
      if (graph.wires.includes(edge)) fn();
    };
    parent.append(b);
    return b;
  };
  if (anchor?.dataset.ribbon) {
    const picker = document.createElement("div");
    picker.className = "strandPick";
    menu.insertBefore(picker, menu.firstChild);
    for (const rawJ of anchor.dataset.ribbon.split(",").map(Number)) {
      const localJ = rawJ - offset;
      const key = graph.wires[localJ][0];
      const option = button(
        picker,
        key.split(".")[1],
        () => inspectCable(rawJ, e),
        rawIndex === rawJ ? "active" : "ghost"
      );
      option.style.color = wireColor(key);
    }
  }
  function controls(which = 0) {
    mapping.replaceChildren();
    const branch = options[which];
    const title = document.createElement("strong");
    title.textContent = "Modulation";
    mapping.append(title);
    if (!branch) {
      const p = document.createElement("p");
      p.textContent =
        type === "buffer"
          ? "Patch Frame into Spectrum, then extract a bin to modulate a control."
          : "Excitation carries a voice array. Map a scalar signal from the source rack.";
      mapping.append(p);
      return;
    }
    if (branch.upstream) {
      const label = document.createElement("span");
      label.textContent = "Before Voice Exciter · " + nice(branch.source);
      mapping.append(label);
    }
    if (branch.label) {
      const decoder = document.createElement("select");
      decoder.ariaLabel = "Modulation signal";
      options.forEach((o, i) =>
        decoder.add(new Option((o.node ? "Add " : "Use ") + o.label, String(i)))
      );
      decoder.value = String(which);
      decoder.onchange = () => {
        controls(+decoder.value);
        mapping.querySelector("select")!.focus({ preventScroll: true });
        position();
      };
      mapping.append(decoder);
    }
    const source = branch.source;
    const routes = graph.mods.filter((m: Mapping) => m.src === source || m.via === source);
    const existing = new Set(
      routes.filter((m: Mapping) => m.src === source).map((m: Mapping) => m.dest)
    );
    if (routes.length) {
      const list = document.createElement("div");
      list.className = "cableRoutes";
      for (const m of routes)
        button(
          list,
          nice(m.dest) +
            "  ·  " +
            (m.src === source ? Math.round(100 * m.depth) + "%" : "via depth"),
          () => mods(m.dest),
          "ghost"
        );
      mapping.append(list);
    }
    const dest = document.createElement("select");
    dest.ariaLabel = "Modulation destination";
    for (const group of modulationTargets(withBranch(graphView, s, branch), source, t)) {
      if (group.id === branch.node?.id) continue;
      const el = document.createElement("optgroup");
      el.label = cname(group.id);
      for (const key of group.keys) if (!existing.has(key)) el.append(new Option(nice(key), key));
      if (el.children.length) dest.append(el);
    }
    if (!dest.options.length) {
      const message = document.createElement("p");
      message.textContent = "No additional compatible parameters in this rack.";
      mapping.append(message);
      return;
    }
    mapping.append(dest);
    const amount = document.createElement("label");
    amount.innerHTML =
      'Depth <input type="range" aria-label="Modulation depth" min="-100" max="100" value="20"><output>+20%</output>';
    const slider = amount.querySelector("input")!;
    slider.oninput = () =>
      (amount.querySelector("output")!.value = (+slider.value > 0 ? "+" : "") + slider.value + "%");
    mapping.append(amount);
    button(
      mapping,
      "Map & edit curve",
      () => {
        const key = dest.value;
        if (
          update(() => {
            if (branch.node) {
              graph.nodes.push(branch.node);
              lockDefaults(graph, branch.node);
              graph.wires.push([branch.feed ?? s, branch.input]);
            }
            graph.mods.push({ src: source, dest: key, depth: +slider.value / 100, curve: 1 });
          })
        )
          mods(key);
      },
      "primary"
    );
  }
  controls();
  const available = insertMenu(graphView, index, allocate);
  for (const choice of Object.values<Record<string, unknown>>(available)) choice.graph = graph;
  const insertButton = button(
    menu,
    "Insert module…",
    () => insertOnCable(rawIndex, available),
    "insertCable"
  );
  if (!Object.keys(available).length) {
    insertButton.disabled = true;
    insertButton.textContent = "No compatible modules";
  }
  const actions = document.createElement("div");
  actions.className = "cableActions";
  menu.append(actions);
  button(actions, "Branch", () => {
    choose(s);
    toast("Select another input or knob. Esc cancels.");
  });
  button(
    actions,
    "Disconnect",
    () => update(() => graph.wires.splice(graph.wires.indexOf(edge), 1)),
    "cut"
  );
  menu.onbeforetoggle = (event) => {
    if (event.newState !== "closed") return;
    release();
    studioState.cableMenu = null;
    highlightCable(null);
    queueMicrotask(() => menu.remove());
  };
  menu.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      anchor?.focus({ preventScroll: true });
    }
    if (event.code !== "Space" || (event.target as HTMLElement).matches("button"))
      event.stopPropagation();
  });
  menu.onpointerdown =
    menu.onclick =
    menu.oninput =
    menu.onchange =
      (event) => event.stopPropagation();
  document.body.append(menu);
  studioState.cableMenu = menu;
  highlightCable(rawIndex);
  menu.showPopover();
  const r = anchor.getBoundingClientRect();
  const x = e.clientX || r.left + r.width / 2,
    y = e.clientY || r.top + r.height / 2;
  function position() {
    menu.style.left = clamp(x + 10, 8, Math.max(8, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = clamp(y - 22, 8, Math.max(8, innerHeight - menu.offsetHeight - 8)) + "px";
  }
  position();
  menu.querySelector<HTMLElement>("select,button")?.focus({ preventScroll: true });
}
