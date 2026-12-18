import { faderPosition, faderLabel } from "../engine/values";
import { graphForId, nice } from "./selection";
import type { Mapping } from "../engine/model";
import { labels as toneLabels } from "../modules/tone";
import { actual } from "../modules/modules";
import { help } from "../components/hints";
import { divisions as delayTimes } from "../modules/stereoFx";

export const root = (x: number, r = 21) =>
  [
    28 + Math.sin(((x * 270 - 135) * Math.PI) / 180) * r,
    28 - Math.cos(((x * 270 - 135) * Math.PI) / 180) * r,
  ].join(" ");

export function arc(x: number, r = 23) {
  return "M" + root(0, r) + "A" + r + " " + r + " 0 " + (x > 2 / 3 ? 1 : 0) + " 1 " + root(x, r);
}

export const unity = faderPosition(1);

export const ticksDB = [6, 0, -6, -12, -18, -24, -36, -60, -Infinity]
  .map((db) => {
    const label = db === -Infinity ? "−∞" : db > 0 ? "+" + db : db;
    return '<i style="bottom:' + 100 * faderPosition(10 ** (db / 20)) + '%">' + label + "</i>";
  })
  .join("");

export function fader(id: string, x: number, linked: any) {
  const name = id.split(".")[1].slice(0, -3),
    label = faderLabel(x);
  const routes = graphForId(id).mods.filter((m: Mapping) => m.dest === id).length;
  return (
    '<div class="control fader ' +
    (linked ? "linked" : "") +
    '" data-knob="' +
    id +
    '" tabindex="0" role="slider" aria-label="' +
    name +
    ' volume" aria-orientation="vertical" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' +
    (100 * x).toFixed(3) +
    '" aria-valuetext="' +
    label +
    '" ' +
    controlHelp(name + " volume", true) +
    ">" +
    '<span data-config="' +
    id +
    '">Volume' +
    (routes ? " <em>" + routes + "</em>" : "") +
    "</span>" +
    '<div class="throw"><div class="dbScale">' +
    ticksDB +
    '</div><div class="slot"><div class="cap" style="bottom:' +
    100 * x +
    '%"></div>' +
    (linked ? '<i data-follow="' + id + '"></i>' : "") +
    "</div></div><b>" +
    label +
    "</b></div>"
  );
}

export function toneChoice(id: string, d: any, x: any) {
  const label = nice(id);
  return (
    '<select class="timeChoice toneChoice" aria-label="' +
    label +
    ' choice" data-time="' +
    id +
    '">' +
    toneLabels[d[3]]
      .map(
        (name: string, i) =>
          '<option value="' +
          i +
          '" ' +
          (actual(d, x) === i ? "selected" : "") +
          ">" +
          name +
          "</option>"
      )
      .join("") +
    "</select>"
  );
}

export function timeChoice(id: string, index: number) {
  const label = nice(id) + " division";
  return (
    '<select class="timeChoice" aria-label="' +
    label +
    '" ' +
    help({
      title: "Delay division",
      fields: [
        ["1/8", "Straight"],
        ["1/8.", "Dotted"],
        ["1/8T", "Triplet"],
      ],
    }) +
    ' data-time="' +
    id +
    '">' +
    delayTimes
      .map(
        ({ label }, i) =>
          '<option value="' +
          i +
          '" ' +
          (i === index ? "selected" : "") +
          ">" +
          label +
          (i === index
            ? ""
            : label.endsWith(".")
              ? " dotted"
              : label.endsWith("T")
                ? " triplet"
                : " straight") +
          "</option>"
      )
      .join("") +
    "</select>"
  );
}

export function controlHelp(name: string, fader = false) {
  const parts = name.split(" · ");
  return help({
    title: parts.pop(),
    tag: parts[0],
    gestures: [
      [fader ? "Click or drag" : "Drag vertically", fader ? "Set the level" : "Change the value"],
      ["Shift + drag", "Fine adjustment"],
      ["Double-click", fader ? "Return to 0 dB" : "Reset to default"],
      ["Click label", "Edit modulation"],
    ],
  });
}
