import { main, $ } from "./dom";
import { studioState } from "./state";
import { routeOverlay } from "../components/modRings";
import { active, graphForId, modOffsetFor, resolveEdge, wireColor } from "./selection";
import { isExpression } from "../engine/expression";
import { highlightCable } from "./connections";
import { traceSource } from "./trace";

function overlayGraphFor(el: HTMLElement) {
  const arc = el.closest<HTMLElement>("[data-depth]")?.dataset.depth;
  if (arc != null) return resolveEdge(+arc).graph;
  const key =
    el.closest<HTMLElement>("[data-knob]")?.dataset.knob ||
    el.closest<HTMLElement>(".jack.out")?.dataset.port ||
    "";
  return !key || isExpression(key) ? active() : graphForId(key);
}

export function installInspector() {
  for (const event of ["pointerover", "pointerout", "focusin", "focusout"])
    main.addEventListener(event, (e: any) => {
      if (studioState.cableMenu || studioState.drag) return;
      const current = (e.target as HTMLElement).closest<HTMLElement>(
        ".depthArc,[data-knob],.jack.out"
      );
      const next = e.relatedTarget?.closest?.(".depthArc,[data-knob],.jack.out");
      if (current && current !== next) {
        const g = overlayGraphFor(current);
        routeOverlay(
          $("#rack"),
          g.mods,
          event === "pointerover" || event === "focusin" ? current : null,
          wireColor,
          modOffsetFor(g)
        );
      }
      const cord = (e.target as HTMLElement).closest<HTMLElement>("[data-edge]");
      if (cord) {
        if (cord.dataset.edge !== e.relatedTarget?.closest?.("[data-edge]")?.dataset.edge)
          highlightCable(
            event === "pointerover" || event === "focusin" ? +cord.dataset.edge! : null
          );
        return;
      }
      const port = (e.target as HTMLElement).closest<HTMLElement>("#rack .jack.out");
      if (!port || port.contains(e.relatedTarget)) return;
      traceSource(event === "pointerover" || event === "focusin" ? port : null);
    });
}
