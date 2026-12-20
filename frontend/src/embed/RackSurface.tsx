import { useEffect, useLayoutEffect, useRef } from "react";
import { cablePath, fanOut } from "../editor/cables";
import type { ModuleNode } from "../engine/model";
import { polyPort } from "../engine/voices";
import { RackModuleCard, RackSocket } from "./RackModuleCard";
import { syncScopedAccentVariables } from "./livePaint";
import { resolveWireColor } from "./policy";
import type { ExerciseBlueprint, ModuleCardHandlers, VisibleCardContext } from "./types";
import { useRackWireDrag } from "./wirePatching";

function renderRackCablesSvg(
  rackEl: HTMLElement,
  svgEl: SVGSVGElement,
  ctx: VisibleCardContext
): void {
  const box = rackEl.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return;
  svgEl.setAttribute("width", String(Math.round(box.width)));
  svgEl.setAttribute("height", String(Math.round(box.height)));

  const loose = svgEl.querySelector(".vf-wire-loose");
  const sockets = new Map<string | undefined, Element>();
  for (const el of rackEl.querySelectorAll<HTMLElement>("[data-port]")) {
    sockets.set(el.dataset.port, el);
  }
  const fan = fanOut(ctx.session.wires, sockets);
  const parts: string[] = [];

  ctx.session.wires.forEach(([src, dst], idx) => {
    const start = sockets.get(src);
    const end = sockets.get(dst);
    if (!start || !end) return;
    const d = cablePath(start, end, box, idx, null, fan.get(end));
    const col = resolveWireColor(ctx.session, src);
    const multi = polyPort(ctx.poly, src) ? "multi" : "single";
    parts.push(
      `<g class="vf-wire ${multi}" style="--c:${col}" data-wire-edge="${idx}">` +
        `<path class="vf-wire-jacket" d="${d}"/>` +
        `<path class="vf-wire-cord" d="${d}"/>` +
        `</g>`
    );
  });
  svgEl.innerHTML = parts.join("");
  if (loose) svgEl.append(loose);
}

function NoteInputBar({
  notePorts,
  ctx,
  onPortSelect,
}: {
  notePorts: readonly string[];
  ctx: VisibleCardContext;
  onPortSelect: (portId: string, isOutput: boolean) => void;
}) {
  if (notePorts.length === 0) return null;
  return (
    <div className="vf-note-bar" data-zone="notes">
      <span className="vf-note-title">Note Input</span>
      <div className="vf-note-ports">
        {notePorts.map((sig) => {
          const portId = `note.${sig}`;
          const col = resolveWireColor(ctx.session, portId);
          const connected = ctx.session.wires.some(([src]) => src === portId);
          return (
            <div key={portId} className="vf-note-source" data-accent={col}>
              <RackSocket
                portId={portId}
                label={sig}
                isOutput={true}
                isPoly={true}
                wireColor={connected ? col : ""}
                editable={ctx.editablePorts.has(portId)}
                chosenPort={ctx.chosenPort}
                chosenIsOutput={ctx.chosenIsOutput}
                compatiblePorts={ctx.compatiblePorts}
                socketFirst={true}
                onSelect={onPortSelect}
              />
              <b className="vf-note-val" data-note-readout={sig}>
                –
              </b>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TerminalCard({
  blueprint,
  ctx,
  onPortSelect,
}: {
  blueprint: ExerciseBlueprint;
  ctx: VisibleCardContext;
  onPortSelect: (portId: string, isOutput: boolean) => void;
}) {
  const terminalWire = ctx.session.wires.find(([, dst]) => dst === blueprint.terminalPort);
  const terminalColor = terminalWire ? resolveWireColor(ctx.session, terminalWire[0]) : "";
  return (
    <article
      data-id={blueprint.terminalNodeId}
      data-accent="#93edc1"
      className="vf-card vf-terminal"
    >
      <header className="vf-card-head">
        <span className="vf-mod-name">{blueprint.terminalLabel}</span>
      </header>
      <div className="vf-terminal-meter" aria-label="Output peak level">
        <div className="vf-peak-bar">
          <i data-terminal-peak="true" />
        </div>
      </div>
      <div className="vf-jacks">
        <RackSocket
          portId={blueprint.terminalPort}
          label="In"
          isOutput={false}
          isPoly={false}
          wireColor={terminalColor}
          editable={ctx.editablePorts.has(blueprint.terminalPort)}
          chosenPort={ctx.chosenPort}
          chosenIsOutput={ctx.chosenIsOutput}
          compatiblePorts={ctx.compatiblePorts}
          onSelect={onPortSelect}
        />
      </div>
    </article>
  );
}

export interface RackSurfaceProps {
  blueprint: ExerciseBlueprint;
  visibleNodes: readonly ModuleNode[];
  ctx: VisibleCardContext;
  handlers: ModuleCardHandlers;
  revision: number;
}

export function RackSurface({
  blueprint,
  visibleNodes,
  ctx,
  handlers,
  revision,
}: RackSurfaceProps) {
  const boardRef = useRef<HTMLDivElement>(null);
  const rackRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useRackWireDrag(boardRef, rackRef, svgRef, ctx, handlers);

  useLayoutEffect(() => {
    const rackEl = rackRef.current;
    const svgEl = svgRef.current;
    if (!rackEl || !svgEl) return;
    syncScopedAccentVariables(rackEl);
    renderRackCablesSvg(rackEl, svgEl, ctx);
  }, [ctx, visibleNodes, revision]);

  useEffect(() => {
    const rackEl = rackRef.current;
    const svgEl = svgRef.current;
    const boardEl = boardRef.current;
    if (!rackEl || !svgEl || typeof ResizeObserver === "undefined") return undefined;
    const redraw = () => renderRackCablesSvg(rackEl, svgEl, ctx);
    const observer = new ResizeObserver(redraw);
    observer.observe(rackEl);
    if (boardEl) observer.observe(boardEl);
    return () => observer.disconnect();
  }, [ctx]);

  return (
    <div ref={boardRef} className="vf-board">
      <div ref={rackRef} className="vf-rack" data-testid="vf-rack">
        <NoteInputBar
          notePorts={blueprint.notePorts}
          ctx={ctx}
          onPortSelect={handlers.onPortSelect}
        />
        <div className="vf-modules">
          {visibleNodes.map((n) => (
            <RackModuleCard key={n.id} node={n} ctx={ctx} handlers={handlers} />
          ))}
          <TerminalCard blueprint={blueprint} ctx={ctx} onPortSelect={handlers.onPortSelect} />
        </div>
        <svg ref={svgRef} className="vf-wires" aria-hidden="true" />
      </div>
    </div>
  );
}
