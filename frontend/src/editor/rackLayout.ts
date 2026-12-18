import type { ModuleNode } from "../engine/model";
// Place boundaries in the visual order without moving the DSP nodes.
// Unpinned boundaries follow their local connection, even after insertion.
const terminal = (n: ModuleNode) => ["sendin", "sendout", "strips", "kit", "instout"].includes(n.t);
export function rackOrder(nodes: any, wires: any, input: any, output: any) {
  const list = nodes.slice();
  const ends = [input, output].filter(Boolean);
  for (const n of ends.filter((n) => !Number.isInteger(n.rackSlot))) {
    const first = n === input;
    const indices = wires.flatMap(([a, b]: any) => {
      const connected = first
        ? a.startsWith(n.id + ".")
        : b === n.id + (n.t === "strips" ? ".Main" : ".In");
      if (!connected) return [];
      const index = list.findIndex((x: any) => x.id === (first ? b : a).split(".")[0]);
      return index < 0 ? [] : [index];
    });
    const at = indices.length
      ? first
        ? Math.min(...indices)
        : Math.max(...indices) + 1
      : first
        ? 0
        : list.length;
    list.splice(at, 0, n);
  }
  for (const n of ends
    .filter((n) => Number.isInteger(n.rackSlot))
    .sort((a, b) => a.rackSlot - b.rackSlot))
    list.splice(Math.max(0, n.rackSlot), 0, n);
  return list;
}
export function reorder(nodes: any, visible: ModuleNode[], n: any, target: any, after: any) {
  if (!visible.includes(n) || !visible.includes(target) || n === target) return;
  const list = visible.filter((x) => x !== n);
  list.splice(list.indexOf(target) + Number(after), 0, n);
  list.forEach((x, i) => {
    if (terminal(x)) x.rackSlot = i;
  });
  if (terminal(n)) return;
  const regular = list.filter((x) => !terminal(x));
  let i = 0;
  for (let j = 0; j < nodes.length; j++) if (regular.includes(nodes[j])) nodes[j] = regular[i++];
}
