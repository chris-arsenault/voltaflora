import type { ModuleNode } from "../engine/model";
import { make, types } from "../modules/modules";

// Only reserved output paths changed names. Keep module labels and free text intact.
export const canonicalSource = (path: string) =>
  typeof path === "string"
    ? path.replace(/^(note|pad[0-9]+|mainHeld|inst[2-4]Held)\.Onset$/, "$1.Trigger")
    : path;

export function migrateSources(track: any) {
  for (const graph of [track, ...(track.groups ?? [])]) {
    for (const wire of graph.wires ?? []) wire[0] = canonicalSource(wire[0]);
    for (const mod of graph.mods ?? []) {
      mod.src = canonicalSource(mod.src);
      if (mod.via) mod.via = canonicalSource(mod.via);
    }
    for (const gen of [graph.generator, ...(graph.generators ?? [])]) {
      for (const key of Object.keys(gen ?? {})) gen[key] = canonicalSource(gen[key]);
    }
  }
}

// Convert legacy playback overrides once, before validation. The worklet only
// ever sees regular patch edges. Never reconstruct a deliberately removed edge.
export function migrateRoutes(track: any) {
  for (const graph of [track, ...(track.groups ?? [])]) {
    const add = (type: string) => {
      let id = type;
      for (let i = 1; graph.nodes.some((n: ModuleNode) => n.id === id); i++)
        id = type + "_" + i.toString(16).padStart(8, "0");
      graph.nodes.push(make(type, id));
      return id;
    };
    for (const n of graph.nodes.slice()) {
      const port = types[n.t]?.pitched ? "Pitch" : ["mseg", "env"].includes(n.t) ? "Gate" : null;
      if (port && n.follow) {
        const dest = n.id + "." + port,
          src = "note." + port;
        const cable = graph.wires.find((e: any) => e[1] === dest);
        const gen = track.generator?.[port.toLowerCase()];
        if (cable && cable[0] !== src && cable[0] !== gen) {
          const id = add(port.toLowerCase() + "select");
          graph.wires.push([src, id + ".Clip"], [cable[0], id + ".Gen"]);
          cable[0] = id + ".Out";
        } else if (cable) cable[0] = src;
        else if (gen) {
          const id = add(port.toLowerCase() + "select");
          graph.wires.push([src, id + ".Clip"], [id + ".Out", dest]);
        } else graph.wires.push([src, dest]);
      }
      if (n.t === "env" && n.p.Gain === undefined) {
        n.p.Gain = 1;
        if (n.follow && n.velocityGain !== false) {
          let src = "note.Velocity";
          if (track.generator?.velocity) {
            const id = add("cvselect");
            graph.wires.push([src, id + ".Clip"]);
            src = id + ".Out";
          }
          n.p.Gain = 0;
          graph.mods.push({ src, dest: n.id + ".Gain", depth: 1, curve: 1 });
        }
      }
      if (n.t === "lfo" && n.retrigger) {
        const reset = n.id + ".Reset",
          existing = graph.wires.find((e: any) => e[1] === reset);
        if (existing?.[0] !== "note.Trigger")
          graph.wires.push(["note.Trigger", existing ? n.id + ".Sync" : reset]);
      }
      delete n.follow;
      delete n.velocityGain;
      delete n.retrigger;
    }
  }
}
