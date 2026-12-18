import type { ModuleNode } from "../engine/model";
import { make, types, norm } from "../modules/modules";
import { blankRack } from "../documents/documents";
import { addSend } from "./sketch";
import { rackStudies } from "./rackStudies";

// Recipes produce ordinary editable module graphs, including their own clocks.
// Durations below are milliseconds, frequency in Hz, detune in cents.
function build(name: string, c: any) {
  const g = blankRack(name);
  g.settings.voices = c.voices ?? 1;
  if (c.unison)
    Object.assign(g.settings, { unison: c.unison[0], detune: c.unison[1], width: 0.87 });
  const count: Record<string, any> = {};
  function add(t: any, params: Record<string, any> = {}, extra: Record<string, any> = {}) {
    const index = (count[t] = (count[t] || 0) + 1);
    const id = index === 1 ? t : t + "_" + String(index).padStart(8, "0");
    const n = Object.assign(make(t, id), extra);
    for (const [k, v] of Object.entries<number>(params)) {
      const spec = types[t].params[k];
      if (!spec || v < spec[0] || v > spec[1]) throw Error(name + " · " + t + "." + k);
      n.p[k] = norm(spec, v);
    }
    g.nodes.push(n);
    return id;
  }
  const wire = (s: any, d: any) => g.wires.push([s, d]);
  const map = (src: any, dest: string, depth: number) =>
    g.mods.push({ src, dest, depth, curve: 1 });
  const env = (values: any, gate: any) => {
    const [Attack, Decay, Sustain, Release] = values;
    const id = add("env", { Attack, Decay, Sustain, Release, Gain: 1 });
    wire(gate, id + ".Gate");
    return id + ".Env";
  };
  const lfo = (Rate: any, phase = 0) =>
    add("lfo", { Rate, Depth: 1 }, { mode: "Sine", phase }) + ".Out";
  const module = (
    type: string,
    params: Record<string, any> = {},
    inputs: Record<string, any> = {},
    seq: any,
    extra: any
  ) => {
    const id = add(type, params, extra);
    if (seq) Object.assign(g.nodes.at(-1)!.seq, seq);
    for (const [socket, src] of Object.entries<any>(inputs)) wire(src, id + "." + socket);
    return id;
  };
  wire(c.rack({ module, wire, map, env, lfo }), "strips.Main");
  for (const [fx, amount, params] of c.fx || []) {
    const section = addSend(g, amount, fx);
    const node = g.nodes.find((n: ModuleNode) => n.section === section && n.t === fx);
    for (const [k, x] of Object.entries<number>(params)) node!.p[k] = norm(types[fx].params[k], x);
  }
  return g;
}

export const instruments = rackStudies.map((c) => ({
  ...c,
  style: c.style || "Rack",
  meta: c.meta || "Hold a note",
  create: () => build(c.name, c),
}));
