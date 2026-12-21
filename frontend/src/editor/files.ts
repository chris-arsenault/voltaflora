import { modal, dlg, btn, esc, toast, pad } from "./dom";
import { picker } from "../components/catalog";
import { nameAllocator, sessionNames, type NameAllocator } from "../modules/moduleNames";
import { types } from "../modules/modules";
import { lockDefaults } from "../documents/validation";
import { active, consoleRack, selectInstrument, selectRack, folded } from "./selection";
import { instrumentAt } from "../library/multiInstrument";
import { formatVoiceLabel } from "../library/polyphony";
import type { EffectTarget } from "../library/effectRack";
import { studioState } from "./state";
import { loadBanks } from "../samples/sampleBanks";
import { preloadWasmKernel } from "../audio/wasmLoader";
import { Ensemble } from "../engine/ensemble";
import { seconds } from "../sequencing/rhythm";
import { duration } from "../sequencing/music";
import { nameOf, labels } from "../documents/documents";
import { isExpression } from "../engine/expression";
import type { ModuleNode, Mapping, Patch, Session } from "../engine/model";
import { checkpoint } from "./history";
import { resetView } from "./studioController";
import { openPiano } from "../views/desk";
import { draw } from "./draw";

export function library() {
  modal("Add module", '<div class="moduleBrowser"></div>');
  picker(
    dlg,
    types,
    active().groups,
    btn,
    esc,
    studioState.addTo !== "main" || studioState.focusPad === "sum"
      ? "Effects"
      : studioState.focusPad === null
        ? "Sound sources"
        : "Samples & drums"
  );
}

export function download(data: any, name: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

let exportingAudio = false;

export async function renderAudio(format: "wav" | "mp3") {
  if (exportingAudio) return toast("Audio export already in progress");
  exportingAudio = true;
  try {
    const g = structuredClone(studioState.g);
    const { mode, activeInstrument } = studioState;
    const sr = 44100;
    const bars = g.loop ? g.loop[1] - g.loop[0] : duration(g);
    const frames = Math.round(seconds(g) * sr * (mode ? 1 : bars));
    if (frames > sr * 300) return toast("Render up to five minutes at once");

    toast(`Exporting ${format.toUpperCase()}…`);
    await Promise.all([preloadWasmKernel(), loadBanks(g, studioState.work)]);
    const engine = new Ensemble(sr);
    engine.mode = mode;
    engine.scratchInstrument = activeInstrument;
    engine.set(g);
    engine.running = true;
    const name = nameOf(g, "project");
    if (format === "mp3") {
      const { renderMp3 } = await import("./renderMp3");
      download(await renderMp3(engine, frames), name + ".mp3", "audio/mpeg");
    } else {
      download(renderWav(engine, frames), name + ".wav", "audio/wav");
    }
    toast(`${format.toUpperCase()} export complete`);
  } catch (error) {
    toast(error instanceof Error ? error.message : "Audio export failed");
  } finally {
    exportingAudio = false;
  }
}

function renderWav(e: Ensemble, n: number) {
  const { sr } = e;
  const l = new Float32Array(n),
    r = new Float32Array(n);
  e.render(l, r);
  const b = new ArrayBuffer(44 + 4 * n),
    v = new DataView(b);
  for (const [i, s] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const)
    for (let j = 0; j < s.length; j++) v.setUint8(i + j, s.charCodeAt(j));
  for (const [i, x] of [
    [4, 36 + 4 * n],
    [16, 16],
    [24, sr],
    [28, sr * 4],
    [40, n * 4],
  ])
    v.setUint32(i, x, true);
  for (const [i, x] of [
    [20, 1],
    [22, 2],
    [32, 4],
    [34, 16],
  ])
    v.setUint16(i, x, true);
  for (let i = 0; i < n; i++) {
    v.setInt16(44 + i * 4, l[i] * 32767, true);
    v.setInt16(46 + i * 4, r[i] * 32767, true);
  }
  return b;
}

/**
 * Names for modules about to join `graph`. Mixer modules share a namespace
 * with every instrument, so theirs must be free across the whole session.
 */
export function newNames(graph: Patch, section?: string): NameAllocator {
  const taken = [...graph.nodes, ...consoleRack().nodes].map((n) => n.id);
  return nameAllocator(section ? [...taken, ...sessionNames(studioState.g)] : taken);
}

export function subset(ids: any, graph = active()) {
  const has = (k: string) => isExpression(k) || ids.includes(k.split(".")[0]);
  return {
    nodes: graph.nodes.filter((n: ModuleNode) => ids.includes(n.id)),
    wires: graph.wires.filter(([a, b]: any) => has(a) && has(b)),
    mods: graph.mods
      .filter((m: Mapping) => has(m.src) && has(m.dest))
      .map((m: any) => (m.via && !has(m.via) ? { ...m, via: "" } : m)),
  };
}

function lockInserted(graph: Patch, nodes: ModuleNode[]): void {
  if (graph.lockInit) for (const n of nodes) lockDefaults(graph, n);
}

export function insert(v: any, section?: string, graph = active()) {
  const obj = structuredClone(v),
    names: Record<string, any> = {},
    allocate = newNames(graph, section),
    bundle = nameAllocator(graph.nodes.map((n) => n.bundle))("group");
  for (const n of obj.nodes) {
    const k = n.id;
    n.id = names[k] = allocate(n.t);
    if (section) n.section = section;
    else if (section === "") delete n.section;
    if (v.name) {
      n.bundle = bundle;
      n.bundleName = v.name;
      n.closed = true;
    } else {
      delete n.bundle;
      delete n.closed;
      delete n.bundleName;
    }
  }
  for (const n of obj.nodes) {
    if (n.comp && names[n.comp]) n.comp = names[n.comp];
  }
  const remap = (k: string) =>
    isExpression(k) ? k : names[k.split(".")[0]] + "." + k.split(".")[1];
  graph.nodes.push(...obj.nodes);
  lockInserted(graph, obj.nodes);
  graph.wires.push(...obj.wires.map((e: any) => e.map(remap)));
  graph.mods.push(
    ...obj.mods.map((m: Mapping) => ({
      ...m,
      src: remap(m.src),
      dest: remap(m.dest),
      via: m.via ? remap(m.via) : "",
    }))
  );
}

interface LoadedDocumentResult {
  g: Session;
  alternate: Patch | null;
  bank: string;
  padIndex?: number | null;
  instrumentIndex?: number | null;
  fxTarget?: EffectTarget | null;
}

function commitFxRackLoad(next: LoadedDocumentResult): void {
  const { fxTarget } = next;
  studioState.g = next.g;
  dlg.close();
  if (fxTarget?.kind === "kitBus") {
    selectRack("sum");
  } else {
    if (fxTarget?.kind === "send") {
      folded.delete("sends");
      folded.delete(fxTarget.bus);
    }
    studioState.tab = "Rack";
    draw();
  }
  toast("Effect loaded · " + nameOf(studioState.g, "fx", fxTarget ?? null));
}

function commitEarlyRackLoad(next: LoadedDocumentResult, kind: string): boolean {
  const { padIndex, instrumentIndex } = next;
  if (kind === "fx") {
    commitFxRackLoad(next);
    return true;
  }
  if (kind === "patch" && typeof padIndex === "number" && Number.isInteger(padIndex)) {
    studioState.g = next.g;
    const patch = studioState.g.kit.pads[padIndex].patch;
    dlg.close();
    selectRack(padIndex);
    toast("Pad " + pad(padIndex + 1) + " loaded · " + patch.name);
    return true;
  }
  if (
    kind === "patch" &&
    typeof instrumentIndex === "number" &&
    Number.isInteger(instrumentIndex)
  ) {
    studioState.g = next.g;
    studioState.activeInstrument = instrumentIndex;
    dlg.close();
    selectInstrument(instrumentIndex, true);
    const loaded = instrumentAt(studioState.g, instrumentIndex);
    toast(
      labels[kind] +
        " loaded · " +
        loaded.name +
        " · " +
        formatVoiceLabel(loaded.settings.voices, loaded.settings.unison)
    );
    return true;
  }
  if (kind === "kit") {
    studioState.g = next.g;
    dlg.close();
    selectRack(0);
    return true;
  }
  return false;
}

function resetTransportForLoadedProject(): void {
  studioState.mode = 0;
  studioState.run = studioState.prevRun = false;
  studioState.scratch = false;
  studioState.elapsed = studioState.g.loop?.[0] ?? 0;
  studioState.phase = 0;
}

function syncFocusBeforeCommit(kind: string, instrumentIndex?: number | null): void {
  if (kind === "project") studioState.activeInstrument = 0;
  if (
    kind === "notes" &&
    typeof instrumentIndex === "number" &&
    Number.isInteger(instrumentIndex)
  ) {
    studioState.activeInstrument = instrumentIndex;
  }
  if (kind === "project" || kind === "patch") {
    studioState.focusPad = null;
    folded.clear();
  }
}

function syncTabsAndWorkletAfterCommit(kind: string): void {
  if (kind !== "patch") {
    openPiano(true, kind === "drums" ? "Drums" : "Roll");
    if (kind !== "project") studioState.tab = "Composer";
    if (kind === "sketch" || kind === "project") resetTransportForLoadedProject();
  }
  if (kind === "project") studioState.tab = "Rack";
  draw();
  if (studioState.work && (kind === "project" || kind === "sketch")) {
    studioState.work.port.postMessage({
      mode: studioState.mode,
      run: studioState.run,
      reset: true,
    });
  }
}

export function loadDocument(next: LoadedDocumentResult, kind: string) {
  const { instrumentIndex } = next;
  checkpoint();
  if (kind === "project") studioState.patchOriginals = [];
  if (kind === "patch" && next.padIndex == null)
    delete studioState.patchOriginals[instrumentIndex ?? 0];
  if (commitEarlyRackLoad(next, kind)) return;
  syncFocusBeforeCommit(kind, instrumentIndex);
  ({ g: studioState.g, alternate: studioState.alternate, bank: studioState.bank } = next);
  dlg.close();
  resetView();
  syncTabsAndWorkletAfterCommit(kind);
  const loadedTarget =
    kind === "notes" && typeof instrumentIndex === "number" && Number.isInteger(instrumentIndex)
      ? instrumentAt(studioState.g, instrumentIndex)
      : studioState.g;
  toast(labels[kind] + " loaded · " + nameOf(loadedTarget, kind));
}
