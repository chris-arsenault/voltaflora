import type { Session, ModuleNode } from "../engine/model";
import { blankRack, patchOf } from "../documents/documents";
import { make } from "../modules/modules";
import { sounds } from "../modules/percussion";
export function padPatch(type = "sampler", sound = 0) {
  const name =
    type === "sampler"
      ? sounds[sound]
      : {
          kick: "Kick synth",
          snare: "Snare synth",
          metal: "Metal",
          crash: "Crash",
          empty: "Empty",
          sum: "Kit bus",
          osc: "Pluck",
        }[type];
  const p = patchOf(blankRack(name));
  p.settings.voices = type === "sum" ? 1 : 2;
  p.wires = p.wires.filter((w) => w[1] !== "strips.Drums");
  if (type === "sum") p.wires.push(["kit.Pair", "strips.Main"]);
  else if (type === "osc") {
    p.nodes.push(...["osc", "env", "vca"].map((t) => make(t)));
    p.wires.push(
      ["note.Pitch", "osc.Pitch"],
      ["note.Gate", "env.Gate"],
      ["osc.Out", "vca.In"],
      ["env.Env", "vca.CV"],
      ["vca.Out", "strips.Main"]
    );
  } else if (type !== "empty") {
    const n = make(type);
    p.nodes.push(n);
    for (const k of ["Pitch", "Velocity", "Trigger"]) p.wires.push(["note." + k, type + "." + k]);
    if (type === "sampler") {
      n.sample = sound;
      p.wires.push(["note.Gate", "sampler.Gate"]);
    }
    p.wires.push([type + (type === "sampler" ? ".Stereo" : ".Out"), "strips.Main"]);
  }
  return p;
}
export function ensureKit(g: Session) {
  g.kit ??= { kitName: "Studio kit", pads: [], bus: padPatch("sum") };
  while (g.kit.pads.length < g.drums.length) {
    const row = g.drums[g.kit.pads.length];
    g.kit.pads.push({
      patch: padPatch("sampler", row.sound ?? 0),
      level: row.level ?? 1,
      pan: 0,
      gate: 125,
      choke: [2, 3].includes(row.sound) ? 1 : 0,
    });
  }
  // An empty bus carries the pad sum even after the last processor is removed.
  const bus = g.kit.bus;
  if (
    bus &&
    !bus.nodes.some((n: ModuleNode) => !["kit", "strips", "summer"].includes(n.t)) &&
    !bus.wires.some(([s, t]: any) => s === "kit.Pair" || t === "strips.Main")
  )
    bus.wires.push(["kit.Pair", "strips.Main"]);
  return g.kit;
}
