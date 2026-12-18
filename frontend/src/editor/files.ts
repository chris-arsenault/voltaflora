import { modal, dlg, btn, esc, toast, pad } from "./dom";
import { picker } from "../components/catalog";
import { types } from "../modules/modules";
import { active, selectRack, folded } from "./selection";
import { studioState } from "./state";
import { loadBanks } from "../samples/sampleBanks";
import { Ensemble } from "../engine/ensemble";
import { seconds } from "../sequencing/rhythm";
import { duration } from "../sequencing/music";
import { nameOf, labels } from "../documents/documents";
import { fencedDocument } from "../documents/recipe";
import { isExpression } from "../engine/expression";
import type { ModuleNode, Mapping } from "../engine/model";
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

export function subset(ids: any) {
  const has = (k: string) => isExpression(k) || ids.includes(k.split(".")[0]);
  return {
    nodes: active().nodes.filter((n: ModuleNode) => ids.includes(n.id)),
    wires: active().wires.filter(([a, b]: any) => has(a) && has(b)),
    mods: active()
      .mods.filter((m: Mapping) => has(m.src) && has(m.dest))
      .map((m: any) => (m.via && !has(m.via) ? { ...m, via: "" } : m)),
  };
}

export function insert(v: any, section?: string) {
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
  active().nodes.push(...obj.nodes);
  active().wires.push(...obj.wires.map((e: any) => e.map(remap)));
  active().mods.push(
    ...obj.mods.map((m: Mapping) => ({
      ...m,
      src: remap(m.src),
      dest: remap(m.dest),
      via: m.via ? remap(m.via) : "",
    }))
  );
}

export function loadDocument(next: any, kind: string) {
  const { padIndex } = next;
  checkpoint();
  if (kind === "patch" && Number.isInteger(padIndex)) {
    const patch = next.g.kit.pads[padIndex].patch;
    studioState.g.kit.pads[padIndex].patch = patch;
    dlg.close();
    selectRack(padIndex);
    toast("Pad " + pad(padIndex + 1) + " loaded · " + patch.name);
    return;
  }
  if (kind === "project" || kind === "patch") studioState.focusPad = null;
  if (kind === "kit") {
    studioState.g = next.g;
    dlg.close();
    selectRack(0);
    return;
  }
  ({ g: studioState.g, alternate: studioState.alternate, bank: studioState.bank } = next);
  dlg.close();
  resetView();
  if (kind === "project" || kind === "patch") folded.clear();
  if (kind !== "patch") {
    openPiano(true, kind === "drums" ? "Drums" : "Roll");
    if (kind !== "project") studioState.tab = "Composer";
    if (kind === "sketch" || kind === "project") {
      studioState.mode = 0;
      studioState.run = studioState.prevRun = false;
      studioState.scratch = false;
      studioState.elapsed = studioState.g.loop?.[0] ?? 0;
      studioState.phase = 0;
    }
  }
  if (kind === "project") studioState.tab = "Rack";
  draw();
  if (studioState.work && (kind === "project" || kind === "sketch"))
    studioState.work.port.postMessage({
      mode: studioState.mode,
      run: studioState.run,
      reset: true,
    });
  toast(labels[kind] + " loaded · " + nameOf(studioState.g, kind));
}

export function fileDesk(
  mode: any,
  kind = studioState.tab === "Composer"
    ? "sketch"
    : studioState.focusPad === "sum"
      ? "kit"
      : "patch",
  padIndex = active() !== studioState.g && Number.isInteger(studioState.focusPad)
    ? studioState.focusPad
    : null,
  patchOnly = false
) {
  files(
    {
      g: studioState.g,
      padIndex,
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
