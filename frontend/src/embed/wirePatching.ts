import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { cablePath, drape } from "../editor/cables";
import type { Session } from "../engine/model";
import { candidatePatchValid } from "./livePaint";
import { resolveWireColor } from "./policy";
import type { ModuleCardHandlers, VisibleCardContext } from "./types";

export interface ChosenPortState {
  port: string;
  isOutput: boolean;
}

export const NO_CHOICE: ChosenPortState = { port: "", isOutput: true };

export function tryConnectPair(
  session: Session,
  editablePorts: ReadonlySet<string>,
  sourcePort: string,
  destPort: string
): Session | null {
  if (!editablePorts.has(sourcePort) || !editablePorts.has(destPort)) return null;
  const nextWires = session.wires
    .filter(([, dst]) => dst !== destPort)
    .concat([[sourcePort, destPort]]);
  if (!candidatePatchValid(session, nextWires)) return null;
  return { ...session, wires: nextWires };
}

export function tryDisconnectInput(
  session: Session,
  editablePorts: ReadonlySet<string>,
  destPort: string
): { nextSession: Session; removedSource: string } | null {
  if (!editablePorts.has(destPort)) return null;
  const existing = session.wires.find(([, dst]) => dst === destPort);
  if (!existing || !editablePorts.has(existing[0])) return null;
  const remaining = session.wires.filter(([, dst]) => dst !== destPort);
  if (!candidatePatchValid(session, remaining)) return null;
  return { nextSession: { ...session, wires: remaining }, removedSource: existing[0] };
}

function resolveUnarmedPortClick(
  session: Session,
  editablePorts: ReadonlySet<string>,
  portId: string,
  isOutput: boolean
): { nextSession: Session | null; nextChosen: ChosenPortState } {
  if (isOutput) return { nextSession: null, nextChosen: { port: portId, isOutput: true } };
  const unplugged = tryDisconnectInput(session, editablePorts, portId);
  if (unplugged) return { nextSession: unplugged.nextSession, nextChosen: NO_CHOICE };
  const occupied = session.wires.some(([, dst]) => dst === portId);
  return {
    nextSession: null,
    nextChosen: occupied ? NO_CHOICE : { port: portId, isOutput: false },
  };
}

export function resolvePortClick(
  session: Session,
  editablePorts: ReadonlySet<string>,
  chosen: ChosenPortState,
  portId: string,
  isOutput: boolean
): { nextSession: Session | null; nextChosen: ChosenPortState } {
  if (!editablePorts.has(portId)) return { nextSession: null, nextChosen: chosen };
  if (chosen.port === portId) return { nextSession: null, nextChosen: NO_CHOICE };
  if (!chosen.port) return resolveUnarmedPortClick(session, editablePorts, portId, isOutput);

  if (chosen.isOutput !== isOutput) {
    const src = isOutput ? portId : chosen.port;
    const dst = isOutput ? chosen.port : portId;
    return {
      nextSession: tryConnectPair(session, editablePorts, src, dst),
      nextChosen: NO_CHOICE,
    };
  }

  if (!isOutput) {
    const unplugged = tryDisconnectInput(session, editablePorts, portId);
    if (unplugged) return { nextSession: unplugged.nextSession, nextChosen: NO_CHOICE };
  }
  return { nextSession: null, nextChosen: { port: portId, isOutput } };
}

interface ActiveWireDrag {
  pointerId: number;
  startX: number;
  startY: number;
  startPort: string;
  startIsOutput: boolean;
  anchorPort: string;
  anchorIsOutput: boolean;
  moved: boolean;
  line: SVGPathElement | null;
}

function findJackByPort(rackEl: HTMLElement, portId: string): HTMLElement | null {
  for (const el of rackEl.querySelectorAll<HTMLElement>("[data-port]")) {
    if (el.dataset.port === portId) return el;
  }
  return null;
}

function findCompatibleJackNear(
  rackEl: HTMLElement,
  clientX: number,
  clientY: number
): HTMLElement | null {
  const direct = document
    .elementFromPoint(clientX, clientY)
    ?.closest<HTMLElement>(".vf-jack.compatible");
  if (direct && rackEl.contains(direct)) return direct;

  let nearest: HTMLElement | null = null;
  let bestDist = 24;
  for (const jack of rackEl.querySelectorAll<HTMLElement>(".vf-jack.compatible")) {
    const sock = jack.querySelector(".vf-socket") ?? jack;
    const r = sock.getBoundingClientRect();
    const d = Math.hypot(r.left + r.width / 2 - clientX, r.top + r.height / 2 - clientY);
    if (d < bestDist) {
      bestDist = d;
      nearest = jack;
    }
  }
  return nearest;
}

function socketCenter(jackEl: HTMLElement, box: DOMRect): [number, number] {
  const sock = jackEl.querySelector(".vf-socket") ?? jackEl;
  const r = sock.getBoundingClientRect();
  return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2];
}

function buildLooseCablePath(
  anchorEl: HTMLElement,
  anchorIsOutput: boolean,
  snap: HTMLElement | null,
  box: DOMRect,
  edgeIdx: number,
  clientX: number,
  clientY: number
): string {
  if (!snap) {
    return drape(socketCenter(anchorEl, box), [clientX - box.left, clientY - box.top], 36);
  }
  return anchorIsOutput
    ? cablePath(anchorEl, snap, box, edgeIdx)
    : cablePath(snap, anchorEl, box, edgeIdx);
}

function updateLooseWirePreview(
  rackEl: HTMLElement,
  svgEl: SVGSVGElement,
  drag: ActiveWireDrag,
  clientX: number,
  clientY: number,
  ctx: VisibleCardContext
): void {
  rackEl.querySelector(".vf-jack.snapped")?.classList.remove("snapped");
  const snap = findCompatibleJackNear(rackEl, clientX, clientY);
  snap?.classList.add("snapped");

  const anchorEl = findJackByPort(rackEl, drag.anchorPort);
  if (!anchorEl) return;

  if (!drag.line) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("class", "vf-wire-loose");
    svgEl.append(line);
    drag.line = line;
  }
  const colorPort = drag.anchorIsOutput ? drag.anchorPort : snap?.dataset.port || drag.anchorPort;
  drag.line.setAttribute("stroke", resolveWireColor(ctx.session, colorPort));
  const d = buildLooseCablePath(
    anchorEl,
    drag.anchorIsOutput,
    snap,
    rackEl.getBoundingClientRect(),
    ctx.session.wires.length,
    clientX,
    clientY
  );
  drag.line.setAttribute("d", d);
}

function activateDragMotion(drag: ActiveWireDrag, handlers: ModuleCardHandlers): void {
  drag.moved = true;
  if (drag.startIsOutput) {
    drag.anchorPort = drag.startPort;
    drag.anchorIsOutput = true;
    handlers.onArmPort(drag.startPort, true);
    return;
  }
  const liftedSource = handlers.onDisconnectInput(drag.startPort, true);
  if (liftedSource) {
    drag.anchorPort = liftedSource;
    drag.anchorIsOutput = true;
    return;
  }
  drag.anchorPort = drag.startPort;
  drag.anchorIsOutput = false;
  handlers.onArmPort(drag.startPort, false);
}

function finishDragDrop(
  rackEl: HTMLElement,
  active: ActiveWireDrag,
  e: PointerEvent,
  handlers: ModuleCardHandlers
): void {
  if (!active.moved) return;
  const snap = e.type === "pointerup" ? findCompatibleJackNear(rackEl, e.clientX, e.clientY) : null;
  const targetPort = snap?.dataset.port;
  if (targetPort && active.anchorPort) {
    const src = active.anchorIsOutput ? active.anchorPort : targetPort;
    const dst = active.anchorIsOutput ? targetPort : active.anchorPort;
    handlers.onConnectPorts(src, dst);
  } else {
    handlers.onCancelPortChoice();
  }
}

function createDragSession(e: PointerEvent, jack: HTMLElement): ActiveWireDrag | null {
  const port = jack.dataset.port ?? "";
  if (!port) return null;
  const isOut = jack.dataset.side === "out";
  return {
    pointerId: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    startPort: port,
    startIsOutput: isOut,
    anchorPort: port,
    anchorIsOutput: isOut,
    moved: false,
    line: null,
  };
}

function installWireDragListeners(
  boardEl: HTMLElement,
  rackEl: HTMLElement,
  svgEl: SVGSVGElement,
  latestRef: RefObject<{ ctx: VisibleCardContext; handlers: ModuleCardHandlers }>
): () => void {
  let drag: ActiveWireDrag | null = null;
  let suppressClick = false;

  const clearDrag = () => {
    rackEl.querySelector(".vf-jack.snapped")?.classList.remove("snapped");
    drag?.line?.remove();
    drag = null;
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
      suppressClick = true;
      activateDragMotion(drag, latestRef.current.handlers);
    }
    updateLooseWirePreview(rackEl, svgEl, drag, e.clientX, e.clientY, latestRef.current.ctx);
  };

  const onPointerEnd = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const active = drag;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerEnd);
    window.removeEventListener("pointercancel", onPointerEnd);
    clearDrag();
    finishDragDrop(rackEl, active, e, latestRef.current.handlers);
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    const jack = target?.closest<HTMLElement>(".vf-jack.is-editable");
    if (!jack || !rackEl.contains(jack)) {
      if (latestRef.current.ctx.chosenPort && !target?.closest(".vf-jack")) {
        latestRef.current.handlers.onCancelPortChoice();
      }
      return;
    }
    const nextDrag = createDragSession(e, jack);
    if (!nextDrag) return;
    suppressClick = false;
    drag = nextDrag;
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerEnd);
    window.addEventListener("pointercancel", onPointerEnd);
  };

  const onClickCapture = (e: MouseEvent) => {
    if (!suppressClick) return;
    suppressClick = false;
    e.stopPropagation();
    e.preventDefault();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && latestRef.current.ctx.chosenPort) {
      latestRef.current.handlers.onCancelPortChoice();
    }
  };

  boardEl.addEventListener("pointerdown", onPointerDown);
  rackEl.addEventListener("click", onClickCapture, true);
  boardEl.addEventListener("keydown", onKeyDown);
  return () => {
    boardEl.removeEventListener("pointerdown", onPointerDown);
    rackEl.removeEventListener("click", onClickCapture, true);
    boardEl.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerEnd);
    window.removeEventListener("pointercancel", onPointerEnd);
    clearDrag();
  };
}

export function useRackWireDrag(
  boardRef: RefObject<HTMLDivElement | null>,
  rackRef: RefObject<HTMLDivElement | null>,
  svgRef: RefObject<SVGSVGElement | null>,
  ctx: VisibleCardContext,
  handlers: ModuleCardHandlers
): void {
  const latestRef = useRef({ ctx, handlers });
  useLayoutEffect(() => {
    latestRef.current = { ctx, handlers };
  }, [ctx, handlers]);

  useEffect(() => {
    if (!boardRef.current || !rackRef.current || !svgRef.current) return undefined;
    return installWireDragListeners(boardRef.current, rackRef.current, svgRef.current, latestRef);
  }, [boardRef, rackRef, svgRef]);
}
