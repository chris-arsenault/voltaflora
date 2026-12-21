import type { Mapping, ModuleNode, Patch } from "../engine/model";
import { domains, polyPort, resolve } from "../engine/voices";
import { make, ports, validate } from "../modules/modules";

export function reducerForDomain(domain: string): { type: string; domain?: string } | null {
  if (domain === "audio") return { type: "voicesum" };
  if (domain === "stereo") return { type: "stereosum" };
  if (domain === "cv" || domain === "velocity") return { type: "voicereduce" };
  if (domain === "gate") return { type: "gatereduce" };
  if (domain === "trigger") return { type: "triggermerge" };
  if (domains.includes(domain)) return { type: "voiceselect", domain };
  return null;
}

function getOrCreateReducer(
  src: string,
  domain: string,
  targetNode: ModuleNode,
  created: Map<string, ModuleNode>,
  makeId: (t: string) => string
): ModuleNode {
  const existing = created.get(src);
  if (existing) return existing;
  const spec = reducerForDomain(domain);
  if (!spec) throw Error(`Cannot automatically combine ${domain} voices.`);
  const reducer = make(spec.type, makeId(spec.type));
  if (spec.domain) reducer.domain = spec.domain;
  if (targetNode.section) reducer.section = targetNode.section;
  if (targetNode.comp) reducer.comp = targetNode.comp;
  created.set(src, reducer);
  return reducer;
}

export function muxNodeToShared(
  graph: Patch,
  nodeId: string,
  makeId: (t: string) => string
): { inserted: ModuleNode[]; nextGraph: Patch } {
  const nextGraph: Patch = structuredClone(graph);
  const targetNode = nextGraph.nodes.find((x) => x.id === nodeId);
  if (!targetNode) throw Error("Module not found");

  const poly = resolve(nextGraph);
  const outs = ports(nextGraph, "outputs");
  const created = new Map<string, ModuleNode>();
  const prefix = nodeId + ".";

  const ensureOut = (src: string): string => {
    const red = getOrCreateReducer(src, outs[src] ?? "audio", targetNode, created, makeId);
    return red.id + ".Out";
  };

  nextGraph.wires = nextGraph.wires.map(([src, dst]) =>
    dst.startsWith(prefix) && polyPort(poly, src) ? [ensureOut(src), dst] : [src, dst]
  );
  nextGraph.mods = nextGraph.mods.map((m: Mapping) => {
    if (!m.dest.startsWith(prefix)) return m;
    const src = polyPort(poly, m.src) ? ensureOut(m.src) : m.src;
    const via = m.via && polyPort(poly, m.via) ? ensureOut(m.via) : m.via;
    return { ...m, src, ...(via ? { via } : {}) };
  });

  const inserted = Array.from(created.values());
  const idx = nextGraph.nodes.indexOf(targetNode);
  nextGraph.nodes.splice(idx, 0, ...inserted);
  for (const [src, red] of created) {
    nextGraph.wires.push([src, red.id + ".In"]);
  }
  targetNode.scope = "shared";
  validate(nextGraph);
  return { inserted, nextGraph };
}
