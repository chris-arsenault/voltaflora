import { emptyTelemetry, type WorkletRackSession } from "../audio/workletSession";
import { renderModuleCanvas } from "../components/panelCanvas";
import { pitchLabel } from "../components/visualPanels";
import type { Session, Wire } from "../engine/model";
import { faderPosition } from "../engine/values";
import { resolve, signature } from "../engine/voices";
import { connectedDomain, types, validate } from "../modules/modules";
import { paintInspectCanvases } from "./inspectPaint";
import { buildEditablePortSet } from "./policy";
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
  banksLoading: boolean,
  sampleRate: number | undefined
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
    sampleRate,
    inputDomain: connectedDomain(session, id + ".In"),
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
    paintSingleModuleCanvas(
      canvas,
      session,
      tel,
      isRunning,
      isLive,
      banksLoading,
      runtime?.sampleRate
    );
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

function collectRenderedOutputs(blueprint: ExerciseBlueprint): string[] {
  const list = blueprint.notePorts.map((sig) => `note.${sig}`);
  const visibleSet = new Set(blueprint.visibleIds);
  for (const n of blueprint.session.nodes) {
    if (!visibleSet.has(n.id) || !types[n.t]) continue;
    const sig = signature(n, types[n.t]);
    for (const k of Object.keys(sig.outputs)) list.push(`${n.id}.${k}`);
  }
  return list;
}

function collectRenderedInputs(blueprint: ExerciseBlueprint): string[] {
  const list: string[] = [];
  const visibleSet = new Set(blueprint.visibleIds);
  for (const n of blueprint.session.nodes) {
    if (!visibleSet.has(n.id) || !types[n.t]) continue;
    const sig = signature(n, types[n.t]);
    for (const k of Object.keys(sig.inputs)) list.push(`${n.id}.${k}`);
  }
  list.push(blueprint.terminalPort);
  return list;
}

export function computeCompatiblePorts(
  blueprint: ExerciseBlueprint,
  session: Session,
  chosenPort: string,
  chosenIsOutput: boolean,
  editablePorts: ReadonlySet<string>
): Set<string> {
  const compatible = new Set<string>();
  if (!chosenPort || !editablePorts.has(chosenPort)) return compatible;

  const candidates = chosenIsOutput
    ? collectRenderedInputs(blueprint)
    : collectRenderedOutputs(blueprint);

  for (const targetPort of candidates) {
    if (!editablePorts.has(targetPort)) continue;
    const src = chosenIsOutput ? chosenPort : targetPort;
    const dst = chosenIsOutput ? targetPort : chosenPort;
    const nextWires: Wire[] = session.wires.filter(([, d]) => d !== dst).concat([[src, dst]]);
    if (candidatePatchValid(session, nextWires)) {
      compatible.add(targetPort);
    }
  }
  return compatible;
}

export function computeCompatibleInputs(
  blueprint: ExerciseBlueprint,
  session: Session,
  sourcePort: string,
  policy: RackExercisePolicy | undefined
): Set<string> {
  const editable = buildEditablePortSet(blueprint, session.wires, policy);
  return computeCompatiblePorts(blueprint, session, sourcePort, true, editable);
}
