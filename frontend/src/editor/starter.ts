import type { Session } from "../engine/model";
import { blankRack } from "../documents/documents";
import { addSend } from "../library/sketch";
import { make } from "../modules/modules";

export function starterSession(): Session {
  const g = blankRack("Starter");
  g.projectName = "Untitled project";
  g.sketchName = "Starter";
  g.bpm = 104;
  g.settings.voices = 3;
  const osc = make("osc");
  const env = make("env");
  const vca = make("vca");
  osc.p.Wave = 1; // Tri
  env.p.Release = 0.22;
  vca.p.Level = 0.35;
  g.nodes.unshift(osc, env, vca);
  g.wires.push(
    ["note.Pitch", "osc.Pitch"],
    ["note.Gate", "env.Gate"],
    ["osc.Out", "vca.In"],
    ["env.Env", "vca.CV"],
    ["vca.Out", "strips.Main"]
  );
  g.mods = [{ src: "note.Velocity", dest: "vca.Level", depth: 0.5, curve: 1 }];
  g.notes[0] = [
    [0, 48, 4, 0.72],
    [4, 60, 4, 0.78],
    [8, 55, 4, 0.7],
    [12, 58, 4, 0.74],
  ];
  addSend(g, 0.22);
  return g;
}
