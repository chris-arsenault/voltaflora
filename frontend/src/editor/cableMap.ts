import type { NameAllocator } from "../modules/moduleNames";
import type { ModuleNode } from "../engine/model";
import { domains } from "../engine/bindings";
import { types, make, ports } from "../modules/modules";
import { owner, resolve } from "../engine/voices";

// Structured cables keep their original destination. A decoder taps the
// source in parallel and supplies a typed scalar for the new modulation.
const adapters: Record<string, string[]> = {
  stereo: ["split", "In"],
  notes: ["chordread", "Notes"],
  spectrum: ["band", "Bins"],
  event: ["unpack", "In"],
};
export function branches(graph: any, src: any, dest: string, newName: NameAllocator): any[] {
  const type = ports(graph, "outputs")[src];
  if (!domains[type].structured) return [{ source: src }];
  // An array of excitation lanes is produced from one explicit voice
  // input. Offer that scalar source, with its original voicing intact.
  if (type === "excitation") {
    const feed = graph.wires.find(([, key]: any) => key === owner(src) + ".In");
    return feed ? [{ source: feed[0], upstream: true }] : [];
  }
  // A frame cable already ends at an analyzer. Tap its bins.
  if (
    type === "buffer" &&
    graph.nodes.some((n: ModuleNode) => n.id === owner(dest) && n.t === "spectrum")
  ) {
    const bins = owner(dest) + ".Bins";
    return branches(graph, bins, dest, newName).map((b) => ({ ...b, feed: bins }));
  }
  const adapter = adapters[type];
  if (!adapter) return [];
  const [t, input] = adapter;
  const prior = graph.wires.find(
    ([a, b]: any) =>
      a === src && graph.nodes.some((n: ModuleNode) => n.t === t && b === n.id + "." + input)
  );
  const id = prior ? owner(prior[1]) : newName(t);
  const node = prior ? null : make(t, id);
  const section =
    graph.nodes.find((n: ModuleNode) => n.id === owner(src))?.section ||
    graph.nodes.find((n: ModuleNode) => n.id === owner(dest))?.section;
  if (node && section) node.section = section;
  return Object.keys(types[t].outputs).map((k) => ({
    source: id + "." + k,
    node,
    input: id + "." + input,
    label: types[t].name + " · " + k,
  }));
}
export function withBranch(graph: any, src: any, branch: any) {
  if (!branch.node) return graph;
  return {
    ...graph,
    nodes: [...graph.nodes, branch.node],
    wires: [...graph.wires, [branch.feed ?? src, branch.input]],
  };
}
export function targets(graph: any, source: any, dest: string) {
  const groups = new Map();
  for (const key of Object.keys(ports(graph, "params"))) {
    const id = owner(key);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(key);
  }
  const result = [];
  for (const [id, keys] of groups) {
    const available = keys.filter((key: string) => {
      try {
        resolve({ ...graph, mods: [...graph.mods, { src: source, dest: key }] });
        return true;
      } catch {
        return false;
      }
    });
    if (available.length) result.push({ id, keys: available });
  }
  const section = graph.nodes.find((n: ModuleNode) => n.id === owner(dest))?.section;
  const rank = (group: any) =>
    group.id === owner(dest)
      ? 2
      : Number(graph.nodes.find((n: ModuleNode) => n.id === group.id)?.section === section);
  return result.sort((a, b) => rank(b) - rank(a));
}
