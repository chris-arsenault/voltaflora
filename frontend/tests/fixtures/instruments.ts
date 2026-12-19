import type { ModuleNode, Session } from "../../src/engine/model";
import { blankRack } from "../../src/documents/documents";
import { addSend } from "../../src/library/sketch";
import { make, norm, types } from "../../src/modules/modules";
import { rackStudiesA } from "./rackStudiesA";
import { rackStudiesB } from "./rackStudiesB";
import type { RackBuilderApi, RackStudySpec } from "./rackStudiesTypes";

export const rackStudies: RackStudySpec[] = [...rackStudiesA, ...rackStudiesB];

function buildStudy(name: string, c: RackStudySpec): Session {
  const g = blankRack(name);
  g.settings.voices = c.voices ?? 1;
  if (c.unison) {
    Object.assign(g.settings, { unison: c.unison[0], detune: c.unison[1], width: 0.87 });
  }
  const count: Record<string, number> = {};
  function add(
    t: string,
    params: Record<string, number> = {},
    extra: Record<string, unknown> = {}
  ): string {
    const index = (count[t] = (count[t] || 0) + 1);
    const id = index === 1 ? t : t + "_" + String(index).padStart(8, "0");
    const n = Object.assign(make(t, id), extra);
    for (const [k, v] of Object.entries(params)) {
      const spec = types[t].params[k];
      if (!spec || v < spec[0] || v > spec[1]) throw Error(name + " · " + t + "." + k);
      n.p[k] = norm(spec, v);
    }
    g.nodes.push(n);
    return id;
  }
  const wire: RackBuilderApi["wire"] = (s, d) => {
    g.wires.push([s, d]);
  };
  const map: RackBuilderApi["map"] = (src, dest, depth) => {
    g.mods.push({ src, dest, depth, curve: 1 });
  };
  const env: RackBuilderApi["env"] = (values, gateSock) => {
    const [Attack, Decay, Sustain, Release] = values;
    const id = add("env", { Attack, Decay, Sustain, Release, Gain: 1 });
    wire(gateSock, id + ".Gate");
    return id + ".Env";
  };
  const lfo: RackBuilderApi["lfo"] = (Rate, phase = 0) =>
    add("lfo", { Rate, Depth: 1 }, { mode: "Sine", phase }) + ".Out";
  const module: RackBuilderApi["module"] = (
    type,
    params = {},
    inputs = {},
    seq = null,
    extra = {}
  ) => {
    const id = add(type, params, extra);
    if (seq) Object.assign(g.nodes.at(-1)!.seq, seq);
    for (const [socket, src] of Object.entries(inputs)) wire(src, id + "." + socket);
    return id;
  };
  wire(c.rack({ module, wire, map, env, lfo }), "strips.Main");
  for (const [fx, amount, params] of c.fx || []) {
    const section = addSend(g, amount, fx);
    const node = g.nodes.find((n: ModuleNode) => n.section === section && n.t === fx);
    for (const [k, x] of Object.entries(params)) node!.p[k] = norm(types[fx].params[k], x);
  }
  return g;
}

export const instruments = rackStudies.map((c) => ({
  ...c,
  style: c.style || "Rack",
  meta: c.meta || "Hold a note",
  create: () => buildStudy(c.name, c),
}));
