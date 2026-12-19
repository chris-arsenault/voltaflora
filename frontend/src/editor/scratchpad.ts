import { ports, roots } from "../modules/modules";
import { count, beat } from "../sequencing/rhythm";
import { studioState } from "./state";
import { confirmLoad } from "../components/loadConfirm";
import { update } from "./history";
import type { Lane } from "../engine/model";
import { toast, $ } from "./dom";
import { syncAudioHealth } from "./audioHealth";
import { renderControls } from "./transport";
import { desk } from "../views/desk";
import { deskApi } from "./deskController";
import { plot } from "./animation";
import { clampActiveInstrument } from "./selection";
import { instrumentAt } from "../library/multiInstrument";

export const patterns = [
  "Arpeggio",
  "Sustain",
  "Repeated",
  "Octaves",
  "Velocity ramp",
  "Impulse",
  "Clear",
];

const ARPEGGIO_STEPS: Array<[number, number, number, number]> = [
  [0, 36, 2, 0.8],
  [3, 39, 2, 0.8],
  [6, 43, 2, 0.8],
  [8, 46, 2, 0.8],
  [11, 48, 2, 0.8],
  [14, 43, 2, 0.8],
];

export function notesFor(i: any) {
  return i === 0
    ? ARPEGGIO_STEPS.filter((n) => n[0] < count(studioState.g)).map((n) => [...n])
    : i === 1
      ? [[0, 36, count(studioState.g), 0.9]]
      : i === 5
        ? [[0, 36, 1, 1]]
        : i === 6
          ? []
          : Array.from({ length: Math.ceil(count(studioState.g) / 2) }, (_, j) => [
              j * 2,
              36 + (i === 3 ? 12 * (j % 3) : 0),
              1,
              i === 4 ? (j + 1) / Math.ceil(count(studioState.g) / 2) : 0.8,
            ]);
}

export function scratchLoad(name: string, notes: any, lanes?: any, next: any = "Custom") {
  confirmLoad({
    kind: "loop",
    name,
    destination: "Scratchpad",
    replaces: "Current one-bar loop",
    description: lanes
      ? "Replaces scratchpad notes and matching automation. The main sequence stays intact."
      : "Replaces scratchpad notes only. The main sequence stays intact.",
    apply: () =>
      update(() => {
        studioState.pattern = next;
        studioState.g.notes[1] = notes;
        studioState.scratchSelection = null;
        if (lanes) {
          const inst = instrumentAt(studioState.g, clampActiveInstrument());
          const targets = ports(inst, "params");
          inst.lanes[1] = lanes.filter((l: Lane) => Object.hasOwn(targets, l.dest));
          if (inst.lanes[1].length !== lanes.length)
            toast("Unmatched automation remains in the stored loop.");
        }
      }),
  });
}

export const refreshUsage = () => syncAudioHealth();

export function foot() {
  renderControls();
  refreshUsage();
  if (studioState.scratch) rollPlot(1);
}

export function composer() {
  desk(deskApi());
}

export const base = (m: any) => (m ? 36 : studioState.oct),
  rows = (m: any) => (m ? 13 : 25);

export function rollPlot(m: any) {
  const el = $('[data-roll="' + m + '"]'),
    { w, h, c } = plot(el),
    a = (w - 46) / count(studioState.g),
    b = h / rows(m);
  c.font = "10px monospace";
  for (let i = 0; i < rows(m); i++) {
    const k = base(m) + rows(m) - 1 - i;
    c.fillStyle = roots[k % 12].length > 1 ? "#111517" : "#282e30";
    c.fillRect(0, i * b, w, b - 0.6);
    c.fillStyle = "#b1baba";
    c.fillText(roots[k % 12] + (Math.floor(k / 12) - 1), 8, i * b + b - 2);
  }
  for (let i = 0; i < count(studioState.g); i++) {
    c.fillStyle = i % beat(studioState.g) ? "#ffffff12" : "#ffffff48";
    c.fillRect(46 + i * a, 0, 1, h);
  }
  for (const note of studioState.g.notes[m]) {
    const [x, y, l, v, marks = {}] = note,
      top = (rows(m) - 1 - y + base(m)) * b;
    c.fillStyle =
      note === studioState.scratchSelection
        ? "#ffd186"
        : "rgba(149,245,188," + (0.32 + 0.68 * v) + ")";
    c.fillRect(47 + x * a, top + 1, l * a - 2, b - 2);
    c.fillStyle = "#194630";
    c.fillRect(41 + (x + l) * a, top + 3, 2, b - 6);
    c.fillStyle = "#182924";
    c.fillText(
      (marks.accent ? "> " : "") + (marks.staccato ? "•" : "") + (marks.slur ? "⌒" : ""),
      50 + x * a,
      top + b - 2
    );
  }
}
