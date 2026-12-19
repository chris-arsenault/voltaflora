import { modal, dlg, btn, esc, toast, pad } from "./dom";
import { picker } from "../components/catalog";
import { types } from "../modules/modules";
import { active, clampActiveInstrument, selectInstrument, selectRack, folded } from "./selection";
import { instrumentAt } from "../library/multiInstrument";
import { defaultEffectTarget, type EffectTarget } from "../library/effectRack";
import { studioState } from "./state";
import { loadBanks } from "../samples/sampleBanks";
import { Ensemble } from "../engine/ensemble";
import { seconds } from "../sequencing/rhythm";
import { duration } from "../sequencing/music";
import { nameOf, labels } from "../documents/documents";
import { fencedDocument } from "../documents/recipe";
import { isExpression } from "../engine/expression";
import type { ModuleNode, Mapping, Patch, Session } from "../engine/model";
import { checkpoint } from "./history";
import { resetView } from "./studioController";
import { openPiano } from "../views/desk";
import { draw } from "./draw";
import { files } from "../views/fileDesk";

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

async function loadExample(kind: "patch" | "project") {
  const response = await fetch("/example." + kind + ".md");
  if (!response.ok) throw Error("Could not load example " + kind + ".");
  return fencedDocument(await response.text());
}

export async function renderWav() {
  try {
    await loadBanks(studioState.g, studioState.work);
  } catch (e: any) {
    toast(e.message);
    return;
  }
  const sr = 44100,
    e = new Ensemble(sr);
  e.mode = studioState.mode;
  e.set(studioState.g);
  e.running = true;
  const n = Math.round(
    seconds(studioState.g) *
      sr *
      (studioState.mode
        ? 1
        : studioState.g.loop
          ? studioState.g.loop[1] - studioState.g.loop[0]
          : duration(studioState.g))
  );
  if (n > sr * 300) return toast("Render up to five minutes at once");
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
  download(b, nameOf(studioState.g, "project") + ".wav", "audio/wav");
}

export const uid = (t: any) => t + "_" + crypto.randomUUID().slice(0, 8);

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

export function insert(v: any, section?: string, graph = active()) {
  const obj = structuredClone(v),
    names: Record<string, any> = {},
    bundle = uid("group");
  for (const n of obj.nodes) {
    const k = n.id;
    n.id = names[k] = uid(n.t);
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
  const remap = (k: string) =>
    isExpression(k) ? k : names[k.split(".")[0]] + "." + k.split(".")[1];
  graph.nodes.push(...obj.nodes);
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
    const patch = next.g.kit.pads[padIndex].patch;
    studioState.g.kit.pads[padIndex].patch = patch;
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
    toast(labels[kind] + " loaded · " + instrumentAt(studioState.g, instrumentIndex).name);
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

export function fileDesk(
  mode: any,
  kind = studioState.tab === "Composer"
    ? "sketch"
    : studioState.focusPad === "sum"
      ? "kit"
      : "patch",
  padIndex = studioState.focusPad !== null && Number.isInteger(studioState.focusPad)
    ? studioState.focusPad
    : null,
  patchOnly = false,
  fxTarget: EffectTarget | null = null
) {
  files(
    {
      g: studioState.g,
      padIndex,
      instrumentIndex: clampActiveInstrument(),
      fxTarget: fxTarget ?? defaultEffectTarget(studioState.g, studioState.focusPad),
      patchOnly,
      alternate: studioState.alternate,
      bank: studioState.bank,
      dialog: dlg,
      modal,
      download,
      example: loadExample,
      commit: loadDocument,
      renamed: (message: string) => {
        draw();
        toast(message);
      },
      wav: renderWav,
    },
    mode,
    kind
  );
}
