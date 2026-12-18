import { padPatch } from "../library/kit";
import { banks } from "../samples/sampleBanks";
import { sounds, importSample } from "../modules/percussion";
import { modal, dlg, btn, esc, pad, toast, all } from "./dom";
import { browser } from "../components/soundBrowser";
import type { ModuleNode } from "../engine/model";
import { keyboard, makeMap } from "../views/mappingUi";
import { active, activeWorkletFocus, clampActiveInstrument, cname, node } from "./selection";
import { instrumentCount } from "../library/multiInstrument";
import { studioState } from "./state";
import { confirmLoad } from "../components/loadConfirm";
import { update, checkpoint } from "./history";
import { ensureAudio } from "./playback";
import { pointAt, windowOf, trim } from "../samples/waveform";
import { clamp } from "../modules/modules";
import { setKnob } from "./patchActions";
import { paint } from "./animation";

export function sampleLibrary(n: any) {
  const items: any[] = [];
  function add(
    sample: any,
    name: string,
    group: any,
    tags: any,
    desc: any,
    meta?: any,
    melodic: any = false
  ) {
    items.push({
      sample,
      id: sample.bank ?? sample,
      name,
      group,
      tags,
      desc,
      meta,
      preview:
        sample === 7
          ? null
          : () => {
              const patch = padPatch(),
                s = patch.nodes.find((x) => x.t === "sampler")!;
              s.sample = sample;
              s.p.Mode = melodic ? 0.5 : 0;
              if (melodic) s.p.Release = 0.16;
              return { patch, style: melodic ? "Keys" : "Hit" };
            },
    });
  }
  for (const [bank, b] of Object.entries<any>(banks)) {
    if (b.group === "Release") continue;
    const melodic = b.group === "Keys",
      tag = melodic
        ? bank === "grand"
          ? "Acoustic"
          : "Electric"
        : /hat/i.test(b.name)
          ? "Hi-hats"
          : /ride|crash|cymbal/i.test(b.name)
            ? "Cymbals"
            : /kick|drum|snare|tom|stick|rim|bongo|conga|timpani/i.test(b.name)
              ? "Drums"
              : /wood|claves/i.test(b.name)
                ? "Wood"
                : "Metal & shakers";
    add(
      { bank, version: 1, name: b.name },
      b.name,
      b.group,
      [tag],
      (melodic ? "Melodic" : "One shot") + " · " + b.zones.length + " samples",
      b.layers + " velocity layer" + (b.layers === 1 ? "" : "s"),
      melodic
    );
  }
  sounds.forEach((s, i) =>
    add(i, "Synth · " + s, "Synthesized", [], i === 7 ? "Trigger only" : "One shot")
  );
  modal("Sample library", '<div class="sampleLibrary"></div>');
  browser(dlg.querySelector(".sampleLibrary"), {
    items,
    title: "samples",
    scope: "samples",
    onPick: (item: any) => replaceSample(n, item.sample, item.sample.name ?? sounds[item.sample]),
  });
}

export function sampleTools(n: ModuleNode) {
  const selected = n.sample ?? 0;
  const name = selected.name ?? sounds[selected];
  return `<div class="sampleTools">${btn("browseSample:" + n.id, "<span>" + esc(name) + "</span>", "layers", "sampleBrowse soft", "Browse samples")}${btn("wavFile:" + n.id, "", "folder", "soft", "Load audio files or drop onto sampler")}${btn("mapSample:" + n.id, "", "keys", "ghost", "Sample map and credits")}</div>${keyboard(n)}<div class="waveTools"><span></span>${btn("zoomOut:" + n.id, "−", "", "ghost", "Zoom out")}<output>1×</output>${btn("zoomIn:" + n.id, "+", "", "ghost", "Zoom in")}${btn("fit:" + n.id, "Fit", "", "ghost", "Show full sample")}</div>`;
}

function sampleDestinationLabel(index: unknown): string {
  if (index === "sum") return "Kit bus";
  if (Number.isInteger(index)) return "Drum pad " + pad(Number(index) + 1);
  return instrumentCount(studioState.g) > 1
    ? "Instrument " + (clampActiveInstrument() + 1)
    : "Main instrument";
}

export function replaceSample(n: ModuleNode, sample: any, name: string) {
  const target = active(),
    index = studioState.focusPad;
  const where = sampleDestinationLabel(index);
  const current = typeof n.sample === "object" ? n.sample.name : sounds[n.sample ?? 0];
  confirmLoad({
    kind: "sample",
    name,
    destination: where + " / " + target.name + " / " + cname(n.id),
    replaces: current,
    accent: index === null ? "main" : "drum",
    description:
      (Number.isInteger(index) ? "Renames this pad after the sample. " : "") +
      (sample?.bank && banks[sample.bank].group === "Keys"
        ? "Uses gated playback. Keeps existing cables."
        : "Keeps the sampler settings and patch connections."),
    apply: () =>
      update(() => {
        if (dlg.querySelector(".sampleLibrary")) dlg.close();
        n.sample = sample;
        if (sample?.zones) n.p.Mode = 0.5;
        if (sample?.bank) {
          const melodic = banks[sample.bank].group === "Keys";
          n.p.Mode = melodic ? 0.5 : 0;
          if (melodic) n.p.Release = 0.16;
        }
        if (Number.isInteger(index))
          target.label = target.name = name.replace(/\.[^.]+$/, "").slice(0, 48);
      }),
  });
}

export async function loadFiles(n: ModuleNode, files: any, zone?: any) {
  const list = [...files];
  if (zone == null && list.length === 1) return loadSample(n, list[0]);
  if (!list.length) return;
  try {
    await ensureAudio();
    const samples = [];
    for (const file of list) samples.push(await importSample(file, studioState.ctx));
    const map = makeMap(samples, zone, n.sample);
    if (node(n.id) !== n) return;
    dlg.close();
    replaceSample(n, map, map.name);
  } catch (e: any) {
    toast(e.message);
  }
}

export async function loadSample(n: ModuleNode, file: any) {
  if (!file) return;
  try {
    await ensureAudio();
    const sample = await importSample(file, studioState.ctx);
    if (node(n.id) !== n) return;
    if (!dlg.open) replaceSample(n, sample, file.name);
  } catch (e: any) {
    toast("Sample import failed · " + e.message);
  }
}

export function isNearViewport(el: Element): boolean {
  const container = document.querySelector("main");
  if (!container) return true;
  const view = container.getBoundingClientRect();
  if (view.height <= 0 || view.width <= 0) return true;
  const box = el.getBoundingClientRect();
  if (box.height <= 0 && box.width <= 0) return false;
  return box.bottom >= view.top - 200 && box.top <= view.bottom + 200;
}

export function requestDisplay() {
  if (!studioState.work) return;
  const visibleElements =
    studioState.tab === "Rack"
      ? all("[data-display],[data-seq]").filter(
          (el) => isNearViewport(el) || el.dataset.display === studioState.detail
        )
      : [];
  const desired = {
    ids: Array.from(visibleElements, (el) => el.dataset.display || el.dataset.seq).sort(),
    probe: null,
  };
  const key = JSON.stringify(desired);
  if (key === studioState.requestKey) return;
  studioState.requestKey = key;
  studioState.work.port.postMessage({ display: desired });
}

export function activeDisplay() {
  return (
    studioState.display.live &&
    studioState.display.mode === studioState.mode &&
    studioState.liveFocus === activeWorkletFocus() &&
    (studioState.run || studioState.display.preview)
  );
}

export function cursors(id: string) {
  const focus = activeWorkletFocus();
  const heads = studioState.liveFocus === focus ? [...(studioState.liveHeads[id] || [])] : [];
  for (const a of studioState.auditions)
    if (a.i === focus) {
      const frame = Math.floor(
        ((studioState.ctx!.currentTime - a.start) * studioState.ctx!.sampleRate) / a.block
      );
      heads.push(...(a.positions[frame]?.[id] || []));
    }
  return heads;
}

export function wavePoint(el: any, n: any, e: any) {
  const b = el.getBoundingClientRect();
  return pointAt(n, e.clientX - b.x, e.clientY - b.y, b.width, b.height);
}

export function waveMove(d: any, e: any) {
  const v = windowOf(d.n),
    b = d.el.getBoundingClientRect();
  const x = (e.clientX - b.left) / b.width;
  if (d.action === "pan") v.left = clamp(d.left + (d.x - x) * v.span, 0, 1 - v.span);
  else if (d.action === "overview") v.left = clamp(x - v.span / 2, 0, 1 - v.span);
  else {
    const value = trim(d.n, d.action, d.start + (x - d.x) * v.span);
    if (value === d.n.p[d.action]) return;
    if (!d.changed) {
      checkpoint();
      d.changed = true;
    }
    setKnob(d.n.id + "." + d.action, value);
    return;
  }
  paint();
}
