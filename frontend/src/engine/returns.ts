import { make } from "../modules/modules";
import { Engine } from "./engine";
import { compile } from "./plan";
export const effects = ["delay", "filter", "fold", "vca", "mix", "scope"];
// Legacy insert rows are shorthand for a graph, compiled by the rack compiler.
// Two mono instances keep filter and delay histories independent.
function chain(nodes: any, sr: number, old: any) {
  const host = old?.host || new Engine(sr);
  const graph: any = {
    nodes: [make("busin")],
    wires: [],
    notes: [[], []],
    lanes: [[], []],
    mods: [],
  };
  let wire = "busin.Out";
  for (const [i, n] of nodes.entries()) {
    if (!effects.includes(n.t)) throw Error("Unknown bus effect");
    const id = n.t + "_" + (n.uid || i);
    graph.nodes.push({ ...n, id });
    graph.wires.push([wire, id + (n.t === "mix" ? ".A" : ".In")]);
    wire = id + (n.t === "scope" ? ".Thru" : ".Out");
  }
  compile(host, graph);
  const out = host.signals[wire];
  const run = (x: any) => {
    host.busIn = x;
    for (let i = 0; i < host.ops.length; i++) host.ops[i]();
    return out.v;
  };
  run.host = host;
  return run;
}
const pass = (x: any) => x;
export function stereo(nodes: any[] = [], sr: number, previous: any) {
  const signature = nodes.map((n, i) => n.t + "_" + (n.uid || i)).join(",");
  if (previous?.signature === signature) {
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      for (const k in n.p)
        for (const run of previous) run.host.setKnob(n.t + "_" + (n.uid || i), k, n.p[k]);
    }
    return previous;
  }
  const pair = nodes.length
    ? [chain(nodes, sr, previous?.[0]), chain(nodes, sr, previous?.[1])]
    : [pass, pass];
  return Object.assign(pair, { signature });
}
