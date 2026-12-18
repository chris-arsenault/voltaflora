import type { Patch, ModuleNode } from "./model";
import { dependencies, owner } from "./voices";

// Compute SCCs first, so a cycle can never delay an unrelated upstream edge.
// A unit delay publishes its stored value before reading this sample's input.
export function layout(g: Patch) {
  const nodes = new Map(g.nodes.map((n: ModuleNode) => [n.id, n]));
  const edges = dependencies(g).filter(([a, b]) => nodes.has(owner(a)) && nodes.has(owner(b)));
  const adj = new Map([...nodes.keys()].sort().map((id) => [id, new Set<string>()]));
  for (const [a, b] of edges)
    if (nodes.get(owner(b))!.t !== "unitdelay") adj.get(owner(a))!.add(owner(b));
  const low = new Map(),
    index = new Map(),
    stack: any[] = [],
    pending = new Set(),
    groups: any[] = [];
  function visit(id: string) {
    low.set(id, index.size);
    index.set(id, index.size);
    stack.push(id);
    pending.add(id);
    for (const next of [...adj.get(id)!].sort()) {
      if (!index.has(next)) {
        visit(next);
        low.set(id, Math.min(low.get(id), low.get(next)));
      } else if (pending.has(next)) low.set(id, Math.min(low.get(id), index.get(next)));
    }
    if (low.get(id) !== index.get(id)) return;
    const component = [];
    do {
      const k = stack.pop();
      pending.delete(k);
      component.push(k);
    } while (component.at(-1) !== id);
    groups.push(component);
  }
  for (const k of adj.keys()) if (!index.has(k)) visit(k);
  const ids: any[] = [];
  for (const group of groups.reverse()) {
    // Postorder over predecessors. Stable IDs resolve algebraic loops.
    const seen = new Set(),
      sorted = group.sort();
    function emit(k: any) {
      if (seen.has(k)) return;
      seen.add(k);
      for (const a of sorted) if (adj.get(a)!.has(k)) emit(a);
      ids.push(k);
    }
    sorted.forEach(emit);
  }
  const rank = new Map(ids.map((k, i) => [k, i]));
  const delayed = edges.filter(
    ([a, b]) => nodes.get(owner(b))!.t === "unitdelay" || rank.get(owner(a))! >= rank.get(owner(b))!
  );
  return { nodes: ids.map((k) => nodes.get(k)), delayed };
}
