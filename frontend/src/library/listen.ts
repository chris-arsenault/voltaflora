import type { ModuleNode, Patch } from "../engine/model";
import { Ensemble } from "../engine/ensemble";
import { blankRack } from "../documents/documents";
import { replaceInstrument } from "./instrumentRack";
import { previewBanks } from "../samples/sampleBanks";
let context: AudioContext | undefined,
  source: AudioBufferSourceNode | null = null,
  serial = 0;
export function stopPreview() {
  serial++;
  if (source) {
    source.onended = null;
    source.stop();
    source.disconnect();
    source = null;
  }
}
// A separate, disposable instrument. Neither its events nor its transport
// are published to the live worklet or included in project history.
function createAuditionBase(patch: Patch) {
  const isPure =
    Array.isArray(patch?.nodes) && patch.nodes.some((n: ModuleNode) => n.t === "instout");
  if (!isPure) return Object.assign(blankRack(), structuredClone(patch));
  const g = blankRack(patch.name || "Audition");
  replaceInstrument(g, 0, patch);
  return g;
}

export function auditionGraph(patch: any, style = "Keys") {
  const g = createAuditionBase(patch);
  g.bars = 2;
  g.bpm = style === "Sequence" ? 132 : 112;
  g.clip = true;
  g.volume = 0.72;
  g.notes = [[], []];
  g.drums = blankRack().drums;
  delete g.patterns;
  delete g.kit;
  delete g.loop;
  const note = (t: any, p: any, l: any, v = 0.82) => g.notes[0].push([t, p, l, v]);
  if (style === "Rack") {
    note(0, 48, 30, 0.9);
  } else if (style === "Hit") note(0, 36, 6, 0.92);
  else if (style === "Sequence") note(0, 48, 21);
  else if (style === "Arp") for (const p of [48, 55, 60, 63]) note(0, p, 21);
  else if (["Pads", "Evolving", "Textures"].includes(style)) {
    for (const [i, p] of [48, 55, 63].entries()) note(i * 0.48, p, 15 - i * 0.48, 0.74);
  } else {
    const root = style === "Bass" ? 42 : 60;
    note(0, root, 2, 0.68);
    note(2.5, root + 7, 1.6, 0.93);
    note(4.5, root + 3, 1.5, 0.76);
    note(6.5, root + 12, 4, 0.86);
  }
  return g;
}
export async function listen(make: any, started: any, ended: any) {
  stopPreview();
  const token = serial;
  context ??= new AudioContext();
  await context.resume();
  const { patch, style } = make(),
    g = auditionGraph(patch, style);
  const release = await previewBanks(g);
  try {
    if (token !== serial) return;
    const sr = 32000,
      seconds =
        style === "Rack"
          ? 4.4
          : style === "Hit"
            ? 1.65
            : ["Sequence", "Arp", "Evolving", "Pads", "Textures"].includes(style)
              ? 2.8
              : 1.95;
    const buffer = context.createBuffer(2, Math.round(seconds * sr), sr),
      l = buffer.getChannelData(0),
      r = buffer.getChannelData(1);
    const e = new Ensemble(sr);
    e.set(g);
    e.running = true;
    let peak = 0;
    for (let i = 0; i < l.length; i += 8192) {
      if (token !== serial) return;
      e.render(l.subarray(i, i + 8192), r.subarray(i, i + 8192));
      await new Promise((done) => setTimeout(done, 0));
    }
    for (let i = 0; i < l.length; i++) peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
    if (!(peak > 1e-5)) throw Error("No audio from this rack with the preview notes.");
    for (let i = 0; i < l.length; i++) {
      const k = Math.min(2, 0.42 / peak) * Math.min(1, (l.length - i) / 3000, i / 40);
      l[i] *= k;
      r[i] *= k;
    }
    if (token !== serial) return;
    source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => {
      source?.disconnect();
      source = null;
      ended();
    };
    source.start();
    started();
  } finally {
    release();
  }
}
