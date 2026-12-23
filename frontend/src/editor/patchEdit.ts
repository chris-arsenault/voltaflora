import type { NameAllocator } from "../modules/moduleNames";
import type { Patch, ModuleNode } from "../engine/model";
// Edits are planned on a candidate graph. Nothing is removed during a drag.
import { types, ports, make, validate } from "../modules/modules";
import { owner, signature } from "../engine/voices";
import { categories } from "../components/catalog";

export function moveEnd(g: Patch, index: number, side: number, port: string) {
  const edge = g.wires[index];
  if (!edge || edge[side] === port) return null;
  const moved: [string, string] = [...edge];
  moved[side] = port;
  const wires = g.wires.map((w, i) => (i === index ? moved : w));
  validate({ ...g, wires });
  return wires;
}

// Only actual signal paths are candidates. A matching reset or sync socket
// doesn't make an oscillator a through processor.
const paths: Record<string, any> = {
  scope: ["In", "Thru"],
  mix: ["A", "Out"],
  env: ["Gate", "Env"],
  quant: ["CV", "Pitch"],
  edge: ["In", "Rise"],
  eventmap: ["In", "Event"],
  p2cv: ["In", "Out"],
  freq: ["In", "Hz"],
  hzpitch: ["Hz", "Pitch"],
  cmp: ["In", "Gate"],
  bernoulli: ["In", "A"],
  slope: ["Trig", "Out"],
  turing: ["Clock", "CV"],
  chordread: ["Notes", "Pitch"],
  band: ["Bins", "Level"],
  out: ["In", "Pair"],
  bus: ["L1In1", "L1Out"],
};
function endpoints(n: ModuleNode, accepted: string[] = []) {
  const d = signature(n, types[n.t]);
  const stereoDelay = n.t === "delay" && accepted.includes("stereo");
  const path = stereoDelay ? ["In", "Pair"] : (paths[n.t] ?? ["In", "Out"]);
  return d.inputs[path[0]] && d.outputs[path[1]] ? path : null;
}
export function insertion(g: Patch, index: number, n: ModuleNode) {
  const edge = g.wires[index],
    path = edge && endpoints(n, ports(g, "inputs")[edge[1]]);
  if (!edge || !path || edge.some((k) => owner(k) === n.id)) return;
  const [src, dest] = edge,
    [input, output] = path;
  const fresh = !g.nodes.includes(n);
  if (fresh && g.nodes.length >= 128) return;
  const source = g.nodes.find((x) => x.id === owner(src)),
    target = g.nodes.find((x) => x.id === owner(dest));
  const section = target?.section ?? source?.section;
  if (fresh && section) n.section = section;
  const nodes = fresh ? g.nodes.slice() : g.nodes;
  if (fresh)
    nodes.splice(
      target && !["strips", "summer", "sendout", "instout"].includes(target.t)
        ? nodes.indexOf(target)
        : nodes.length,
      0,
      n
    );
  const wires = g.wires.slice();
  wires.splice(index, 1, [src, n.id + "." + input], [n.id + "." + output, dest]);
  const candidate = { ...g, nodes, wires };
  try {
    validate(candidate);
  } catch {
    return;
  }
  return {
    nodes,
    wires,
    fresh,
    n,
    input,
    output,
    type: ports(candidate, "outputs")[n.id + "." + output],
  };
}
export function insertMenu(g: any, index: number, newName: NameAllocator) {
  const options: Record<string, any> = {};
  for (const t of Object.values(categories).join(" ").split(" ")) {
    const n = make(t, newName(t)),
      choice = insertion(g, index, n);
    if (choice) options[t] = choice;
  }
  return options;
}
