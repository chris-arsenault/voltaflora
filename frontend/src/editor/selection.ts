import { isExpression } from "../engine/expression";
import { expressionColor } from "../views/views";
import { types, ports, actual, roots } from "../modules/modules";
import { studioState } from "./state";
import { isAutomation } from "../views/desk";
import { $ } from "./dom";
import { hasLocalMix } from "../library/sketch";
import { resetView } from "./studioController";
import { draw } from "./draw";
import type { ModuleNode } from "../engine/model";
import { faderLabel } from "../engine/values";
import { labels as toneLabels } from "../modules/tone";
import { divisions as delayTimes } from "../modules/stereoFx";

export const folded = new Set();

export const wireColor = (key: string) =>
  key.startsWith("strips.Main")
    ? "#fc96b6"
    : key.startsWith("strips.Drums")
      ? "#f8bb84"
      : isExpression(key)
        ? expressionColor(key.split(".")[1]) || "#efb684"
        : types[node(key.split(".")[0]).t].color;

export function active() {
  if (
    (studioState.tab === "Composer" && (!isAutomation() || studioState.mode)) ||
    studioState.focusPad === null
  )
    return studioState.g;
  return studioState.focusPad === "sum"
    ? studioState.g.kit.bus
    : studioState.g.kit.pads[studioState.focusPad!]?.patch || studioState.g;
}

export function view() {
  return active() === studioState.g ? studioState.g : { ...studioState.g, ...active(), clip: true };
}

export function selectRack(i: import("../audio/protocol").Focus) {
  $("#tracks").classList.remove("revealed");
  studioState.focusPad = i;
  if (typeof i === "number" && Number.isInteger(i)) {
    studioState.lastPad = i;
    studioState.laneSource = "pad" + (i + 1);
  }
  studioState.tab = "Rack";
  studioState.localMix = i !== null && hasLocalMix(active());
  if (studioState.localMix) {
    folded.delete("mix");
    folded.delete("sends");
  }
  folded.delete("main");
  resetView();
  draw();
}

export const node = (id: string) => active().nodes.find((n: ModuleNode) => n.id === id),
  param = (k: any) => ports(view(), "params")[k],
  cname = (id: string) =>
    ["sendin", "sendout"].includes(node(id).t)
      ? "Send " + node(id).section + (node(id).t === "sendin" ? " input" : " output")
      : types[node(id).t].name +
        (id.includes("_") ? " " + (active().nodes.indexOf(node(id)) + 1) : ""),
  nice = (k: string) =>
    k.startsWith("strips.")
      ? k
          .slice(7)
          .replace(
            /^Main/,
            active() === studioState.g
              ? "Instrument "
              : studioState.focusPad === "sum"
                ? "Kit output "
                : "Kit bus "
          )
          .replace(/^Drums/, active() === studioState.g ? "Drums " : "Pad sum ")
          .replace("Send", "Send ")
          .trim()
      : isExpression(k)
        ? (k.startsWith("note.")
            ? "Note"
            : k.startsWith("mainHeld.")
              ? "Main newest"
              : "Pad " + k.split(".")[0].slice(3)) +
          " · " +
          k.split(".")[1]
        : cname(k.split(".")[0]) +
          " · " +
          (k.split(".")[1] === "Pair" ? "Stereo" : k.split(".")[1]);

export function val(d: any, x: any) {
  if (d[3] === "sendGain") return !x ? "−∞ dB" : (60 * Math.log10(x)).toFixed(1) + " dB";
  if (d[3] === "fader") return faderLabel(x);
  const a = actual(d, x),
    u = d[3];
  if (toneLabels[u]) return toneLabels[u][a];
  if (u === "playback") return ["One shot", "Gated", "Loop"][a];
  if (u === "switch") return a ? "On" : "Off";
  if (u === "division") return delayTimes[a].label;
  return (
    (
      {
        root: roots,
        scale: ["Major", "Minor", "Pent.", "Chrom."],
        wave: ["Sine", "Saw", "Square", "Tri"],
      } as Record<string, string[]>
    )[u]?.[a] ??
    (u === "%"
      ? Math.round(100 * a) + "%"
      : u === "pan"
        ? Math.abs(a) < 0.01
          ? "Center"
          : Math.round(Math.abs(a) * 100) + (a < 0 ? " L" : " R")
        : (a >= 100 || d[4] ? Math.round(a) : +a.toFixed(1)) + u)
  );
}
