import type { Session, ModuleNode, Mapping, Lane } from "../engine/model";
// Only DSP data crosses the UI/worklet boundary. Node order belongs to the editor.
function instrument(t: any) {
  const {
    layers,
    patterns,
    groups,
    loops,
    locks,
    lockInit,
    label,
    name,
    gen,
    distribution,
    comparison,
    compareBank,
    padBank,
    sketchName,
    projectName,
    notesName,
    drumsName,
    ...a
  } = t;
  a.nodes = t.nodes
    .map(
      ({ bundle, bundleName, closed, names, section, mini, text, wide, desc, comp, ...n }: any) => n
    )
    .sort((a: any, b: any) => a.id.localeCompare(b.id));
  return a;
}
const same = (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b);
import { focusInstrumentIndex, type RackConnection, type Focus, type Control } from "./protocol";
function targetPatch(root: Session | undefined, focus: Focus) {
  if (!root) return undefined;
  const instIdx = focusInstrumentIndex(focus);
  if (instIdx !== null) return instIdx === 0 ? root : root.layers?.[instIdx - 1];
  if (focus === "sum") return root.kit?.bus;
  return typeof focus === "number" ? root.kit?.pads[focus]?.patch : undefined;
}
export class Publisher {
  private work?: RackConnection;
  private last?: Session;
  private programs: SessionPrograms = {};

  /** Compiles whatever `audio` changed and returns only the new programs. */
  private compile(work: RackConnection, audio: Session): SessionPrograms {
    const prior = this.work === work ? this.programs : {};
    this.programs = compileSession(audio, work.context.sampleRate, prior);
    return Object.fromEntries(
      Object.entries(this.programs).filter(([place, program]) => prior[place] !== program)
    );
  }

  send(work: RackConnection, g: Session) {
    const audio: Session = JSON.parse(
      JSON.stringify({ ...instrument(g), layers: g.layers.map(instrument) })
    );
    for (const layer of audio.layers) {
      layer.bars = audio.bars;
      layer.notes = [layer.notes?.[0] ?? [], audio.notes?.[1] ?? []];
    }
    project(audio);
    const programs = this.compile(work, audio);
    const prior = this.last;
    this.last = audio;
    if (
      this.work !== work ||
      !prior ||
      prior.track !== audio.track ||
      !same(
        prior.layers.map((t) => t.track),
        audio.layers.map((t: any) => t.track)
      )
    ) {
      this.work = work;
      work.port.postMessage({ g: audio, programs });
      return;
    }
    const changes: import("./protocol").Change[] = [];
    const old = [prior, ...prior.layers];
    [audio, ...audio.layers].forEach((t, i) => {
      const prev = old[i];
      for (const k of new Set([...Object.keys(t), ...Object.keys(prev)])) {
        if (k === "layers" || same(t[k], prev[k])) continue;
        if (
          k === "nodes" &&
          same(
            t.nodes.map((n: ModuleNode) => [n.id, n.channels]),
            prev.nodes.map((n: ModuleNode) => [n.id, n.channels])
          )
        ) {
          t.nodes.forEach((n: ModuleNode, j: any) => {
            const before = prev.nodes[j];
            for (const key of new Set([...Object.keys(before), ...Object.keys(n)])) {
              if (same(n[key], before[key])) continue;
              if (key === "p") {
                for (const p in n.p)
                  if (n.p[p] !== before.p[p]) changes.push([i, "control", n.id, p, n.p[p]]);
              } else changes.push([i, "node", j, key, n[key]]);
            }
          });
        } else if (k === "mods" && same(t.mods.map(noDepth), prev.mods.map(noDepth))) {
          t.mods.forEach((m: Mapping, j: any) => {
            if (m.depth !== prev.mods[j].depth) changes.push([i, "depth", j, m.depth]);
          });
        } else changes.push([i, "field", k, t[k]]);
      }
    });
    if (changes.length) work.port.postMessage({ changes, programs });
  }
  controls(work: RackConnection, changes: Control[]) {
    if (!this.last || !changes.length) return;
    for (const [index, , id, key, value] of changes) {
      const track = index ? this.last.layers[index - 1] : this.last;
      const node = track.nodes.find((n) => n.id === id);
      if (node) node.p[key] = value;
    }
    work.port.postMessage({ changes });
  }
  knob(
    work: RackConnection | undefined,
    id: string,
    k: string,
    value: number,
    focus: Focus = null
  ) {
    if (!work) return;
    const patch = targetPatch(this.last, focus);
    const n = patch?.nodes.find((n: ModuleNode) => n.id === id);
    if (n) n.p[k] = value;
    work.port.postMessage({ knob: focus === null ? [id, k, value] : [id, k, value, focus] });
  }
}
function noDepth({ depth, ...rest }: any) {
  return rest;
}
export function signature(t: any) {
  return JSON.stringify([
    t.nodes
      .map(
        ({
          p,
          curve,
          bypass,
          analog,
          text,
          wide,
          desc,
          comp,
          names,
          bundle,
          bundleName,
          closed,
          ...n
        }: any) => n
      )
      .sort((a: any, b: any) => a.id.localeCompare(b.id)),
    t.wires,
    t.mods.map(noDepth),
    t.settings,
    t.chord,
    t.generator,
    t.generators,
    t.lanes.map((ls: any) => ls.filter((l: any) => l.on).map((l: Lane) => l.dest)),
  ]);
}
import { project, setPartKnob } from "../engine/ensemble";
import { compileSession, type SessionPrograms } from "../engine/programs";
import { isAnalogFilter } from "../modules/analog";
import { invalidateRestCheck } from "../engine/padSleep";

export function apply(
  engine: import("../engine/ensemble").Ensemble,
  changes: import("./protocol").Change[],
  programs?: SessionPrograms
) {
  const g = engine.g;
  let refresh = false;
  for (const [i, op, k, v, x] of changes) {
    const track = i ? g.layers[i - 1] : g,
      part = engine.parts[i];
    if (op === "control") {
      setPartKnob(part, k, v, x);
    } else if (op === "depth") {
      track.mods[k].depth = v;
      part.bound.mods[k].depth = v;
      part.dsp.runtime.setModDepth(k, v);
      invalidateRestCheck(part);
    } else if (op === "node") {
      const targetNode = track.nodes[k];
      targetNode[v] = x;
      if (v === "curve" || v === "bypass" || v === "analog") {
        const bound = part.bound.nodes.find((n: ModuleNode) => n.id === targetNode.id);
        if (bound) bound[v] = x;
        if (v === "bypass") {
          part.dsp.runtime.setBypass(targetNode.id, Boolean(x));
        } else if (v === "analog") {
          part.dsp.runtime.setAnalog(targetNode.id, x, isAnalogFilter(targetNode.t));
        } else if (v === "curve" && Array.isArray(x)) {
          part.dsp.runtime.updateLiveTable(targetNode.id, "curve", x);
        }
        invalidateRestCheck(part);
      } else {
        refresh = true;
      }
    } else {
      track[k] = v;
      if (k === "volume" || ["level", "pan", "duck", "send", "sendB", "muted", "solo"].includes(k))
        continue;
      if (k === "lanes" && part.laneKey === laneKey(track)) {
        updateLanes(part, track);
        continue;
      }
      if (k === "notes") {
        engine.reschedule(part);
        if (i === 0) {
          g.layers.forEach((layer, idx) => {
            layer.notes = [layer.notes?.[0] ?? [], g.notes[1] ?? []];
            engine.reschedule(engine.parts[idx + 1]);
          });
        }
        continue;
      }
      refresh = true;
    }
  }
  if (refresh) engine.set(g, programs);
}
export const laneKey = (t: any) =>
  JSON.stringify(t.lanes.map((ls: any) => ls.filter((l: any) => l.on).map((l: Lane) => l.dest)));
export function updateLanes(p: any, t: any) {
  for (let i = 0; i < 2; i++)
    for (const l of p.bound.lanes[i])
      if (l.on) {
        const next = t.lanes[i].find((a: any) => a.on && a.dest === l.dest);
        Object.assign(l, next, { motion: next.motion });
      }
  p.dsp?.invalidateLanes();
}
