import type { Patch } from "../../src/engine/model";
import { emptyEffectRack } from "../../src/library/effectRack";
import { padPatch } from "../../src/library/kit";
import { make, validate } from "../../src/modules/modules";

function makeWith(type: string, params: Record<string, number>) {
  const node = make(type, type);
  Object.assign(node.p, params);
  return node;
}

export function buildCathedralHallFx(): Patch {
  const fx = emptyEffectRack("Cathedral Hall");
  const sf = makeWith("stereofilter", { Cutoff: 0.62, Res: 0.2, Drive: 0.18, Mix: 1 });
  const lfo = makeWith("lfo", { Rate: 0.18, Depth: 1 });
  const rev = makeWith("reverb", { Pre: 0.28, Decay: 0.82, Damp: 0.44, Width: 0.94, Mix: 1 });
  fx.nodes = [fx.nodes[0], sf, lfo, rev, fx.nodes[1]];
  fx.wires = [
    ["fxin.Stereo", "stereofilter.In"],
    ["stereofilter.Out", "reverb.In"],
    ["reverb.Out", "fxout.In"],
  ];
  fx.mods = [{ src: "lfo.Out", dest: "stereofilter.Cutoff", depth: 0.16, curve: 1 }];
  validate(fx);
  return fx;
}

export function buildWideChorusFx(): Patch {
  const fx = emptyEffectRack("Wide Ensemble Chorus");
  const ph = makeWith("phaser", {
    Rate: 0.22,
    Center: 0.52,
    Depth: 0.45,
    Feedback: 0.25,
    Mix: 0.42,
  });
  const ch = makeWith("chorus", {
    Rate: 0.31,
    Depth: 0.58,
    Width: 0.92,
    Feedback: 0.18,
    Mix: 0.78,
  });
  fx.nodes = [fx.nodes[0], ph, ch, fx.nodes[1]];
  fx.wires = [
    ["fxin.Stereo", "phaser.In"],
    ["phaser.Out", "chorus.In"],
    ["chorus.Out", "fxout.In"],
  ];
  validate(fx);
  return fx;
}

export function buildSlapbackFx(): Patch {
  const fx = emptyEffectRack("Saturated Slapback");
  const fold = makeWith("fold", { Drive: 0.24, Mix: 0.65 });
  const dly = makeWith("delay", {
    Division: 0.25,
    DivisionR: 0.38,
    Feedback: 0.3196,
    Cross: 0.64,
    Mix: 1,
    Type: 0.5,
    Age: 0.42,
  });
  Object.assign(dly, { sync: true, mode: "Split" });
  fx.nodes = [fx.nodes[0], fold, dly, fx.nodes[1]];
  fx.wires = [
    ["fxin.Mono", "fold.In"],
    ["fold.Out", "delay.In"],
    ["delay.Pair", "fxout.In"],
  ];
  validate(fx);
  return fx;
}

export function buildResonatorDrumPad(): Patch {
  const p = padPatch("empty");
  p.name = p.label = "Resonant Synth Tom";
  p.nodes.push(
    makeWith("slope", { Rise: 0.04, Fall: 0.46, Bend: 0.28 }),
    makeWith("resonator", { Ring: 0.54, Shape: 0.24, Damp: 0.31, Mix: 1 }),
    makeWith("filter", { Cutoff: 0.64, Res: 0.22, Drive: 0.3 })
  );
  p.wires.push(
    ["note.Trigger", "slope.Trig"],
    ["note.Pitch", "resonator.Pitch"],
    ["note.Trigger", "resonator.Strike"],
    ["resonator.Out", "filter.In"],
    ["slope.Out", "filter.CV"],
    ["filter.Out", "strips.Main"]
  );
  return p;
}
