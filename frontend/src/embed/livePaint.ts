import { emptyTelemetry, type WorkletRackSession } from "../audio/workletSession";
import { renderModuleCanvas } from "../components/panelCanvas";
import { pitchLabel } from "../components/visualPanels";
import type { Session, Wire } from "../engine/model";
import { faderPosition } from "../engine/values";
import { resolve } from "../engine/voices";
import { ports, validate } from "../modules/modules";
import { paintInspectCanvases } from "./inspectPaint";
import { isPortEditable } from "./policy";
import type { ExerciseBlueprint, RackExercisePolicy } from "./types";

export function syncScopedAccentVariables(rootEl: HTMLElement): void {
  for (const card of rootEl.querySelectorAll<HTMLElement>("[data-accent]")) {
    const col = card.dataset.accent;
    if (col) card.style.setProperty("--c", col);
  }
  for (const el of rootEl.querySelectorAll<HTMLElement>("[data-wire]")) {
    const col = el.dataset.wire;
    if (col) {
      el.style.setProperty("--wire", col);
      el.style.setProperty("stroke", col);
    }
  }
}

function formatNoteSignalReadout(signalKey: string, v: number, leadTrigger: boolean): string {
  if (signalKey === "Pitch") return v > 0 ? pitchLabel(v) : "–";
  if (signalKey === "Velocity") return String(Math.round(v * 127));
  if (signalKey === "Trigger") return leadTrigger ? "1" : "0";
  return v > 0 ? "1" : "0";
}

function updateNoteReadouts(
  rootEl: HTMLElement,
  isLive: boolean,
  signals: Record<string, number>,
  leadTrigger: boolean
): void {
  for (const el of rootEl.querySelectorAll<HTMLElement>("[data-note-readout]")) {
    const key = el.dataset.noteReadout ?? "";
    el.textContent = isLive
      ? formatNoteSignalReadout(key, signals[`note.${key}`] ?? 0, leadTrigger)
      : "–";
  }
}

function updateModDots(
  rootEl: HTMLElement,
  isLive: boolean,
  effective: Record<string, number>
): void {
  for (const dot of rootEl.querySelectorAll<SVGCircleElement>("circle[data-meter]")) {
    const key = dot.dataset.meter ?? "";
    dot.classList.toggle("is-live", isLive);
    if (isLive) {
      const deg = (effective[key] ?? 0) * 270 - 135;
      dot.setAttribute("transform", `rotate(${deg.toFixed(1)} 28 28)`);
    }
  }
}

function updateTerminalPeak(rootEl: HTMLElement, isLive: boolean, rawPeak: number): void {
  const peakMask = rootEl.querySelector<HTMLElement>("[data-terminal-peak]");
  if (!peakMask) return;
  const peak = isLive ? rawPeak : 0;
  const pct = 100 * (1 - faderPosition(peak));
  peakMask.style.setProperty("height", `${pct.toFixed(1)}%`);
}

function paintSingleModuleCanvas(
  canvas: HTMLCanvasElement,
  session: Session,
  tel: ReturnType<typeof emptyTelemetry>,
  isRunning: boolean,
  isLive: boolean,
  banksLoading: boolean
): void {
  const id = canvas.dataset.display ?? "";
  const node = session.nodes.find((n) => n.id === id);
  if (!node) return;
  renderModuleCanvas(canvas, node, {
    running: isRunning,
    bpm: session.bpm,
    clip: Boolean(session.clip),
    phase: tel.phase,
    live: isLive ? (tel.display.panels?.[id] ?? null) : null,
    effective: tel.effective,
    signals: tel.signals,
    traces: tel.traces,
    phases: tel.phases,
    banksLoading,
  });
}

export function paintEmbeddedRackFrame(
  rootEl: HTMLElement,
  session: Session,
  runtime: WorkletRackSession | null
): void {
  const tel = runtime ? runtime.telemetry : emptyTelemetry();
  const isRunning = Boolean(runtime?.running);
  const isLive = Boolean(isRunning && tel.display.live);
  const banksLoading = Boolean(runtime?.banksLoading);

  for (const canvas of rootEl.querySelectorAll<HTMLCanvasElement>("canvas[data-display]")) {
    paintSingleModuleCanvas(canvas, session, tel, isRunning, isLive, banksLoading);
  }
  paintInspectCanvases(rootEl, session, runtime);
  updateNoteReadouts(rootEl, isLive, tel.signals, Boolean(tel.display.leadTrigger));
  updateModDots(rootEl, isLive, tel.effective);
  updateTerminalPeak(rootEl, isLive, tel.display.peak ?? 0);
}

export function candidatePatchValid(session: Session, nextWires: Wire[]): boolean {
  const candidate = { ...session, wires: nextWires };
  try {
    resolve(candidate);
    validate(candidate);
    return true;
  } catch {
    return false;
  }
}

export function computeCompatibleInputs(
  blueprint: ExerciseBlueprint,
  session: Session,
  sourcePort: string,
  policy: RackExercisePolicy | undefined
): Set<string> {
  const compatible = new Set<string>();
  if (!sourcePort || !isPortEditable(policy, sourcePort)) return compatible;
  const outTypes = ports(session, "outputs");
  const inTypes = ports(session, "inputs");
  const srcDomain = outTypes[sourcePort];
  if (!srcDomain) return compatible;

  const allowedNodes = new Set([...blueprint.visibleIds, blueprint.terminalNodeId]);
  for (const [destPort, accepted] of Object.entries(inTypes)) {
    const [destNodeId] = destPort.split(".");
    if (!allowedNodes.has(destNodeId)) continue;
    if (!isPortEditable(policy, destPort)) continue;
    if (!accepted?.includes(srcDomain)) continue;
    const nextWires: Wire[] = session.wires
      .filter(([, dst]) => dst !== destPort)
      .concat([[sourcePort, destPort]]);
    if (candidatePatchValid(session, nextWires)) {
      compatible.add(destPort);
    }
  }
  return compatible;
}
