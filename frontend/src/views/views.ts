import type { Patch, Mapping } from "../engine/model";
import { help } from "../components/hints";
import { sources } from "../engine/expression";
import { domains, response } from "../engine/bindings";
import { height } from "../modules/terrain";
export const expressionColor = (k: any) =>
  (
    ({
      Pressure: "#fab8e8",
      Timbre: "#6adde6",
      Bend: "#b4bbff",
      Pitch: "#ffda78",
      Velocity: "#8ce4b4",
      Volume: "#76f0c4",
      Gate: "#83d7ed",
      Trigger: "#ffae78",
      Slur: "#c3a1ff",
      Accent: "#ffa1cd",
      Staccato: "#ffb67c",
    }) as Record<string, string>
  )[k];
import { heldInstrumentIndex, isHeldPrefix, laneTypes, leadTypes } from "../engine/laneSignals";
export const signalType: Record<string, any> = {
  audio: "Mono audio",
  stereo: "Stereo audio",
  cv: "Control voltage",
  pitch: "Pitch in MIDI notes",
  velocity: "Velocity",
  trigger: "Trigger pulse",
  gate: "Gate",
  hz: "Frequency in Hz",
  integer: "Integer",
  excitation: "Excitation lanes",
  notes: "Note collection",
  event: "Note event",
  spectrum: "Spectrum",
  buffer: "Sample buffer",
};
const signalInfo: Record<string, any> = {
  Trigger:
    "Sends a 2 ms pulse at the start of each note, even when the gate stays high. Use it to restart a sample or reset an oscillator.",
  Gate: "Stays high while the note is held. Connect it to an envelope to sustain the sound until release.",
  Pitch: "Tracks the note in MIDI semitones, including pitch slides. Middle C is 60.",
  Velocity:
    "Continuous shaped velocity from the velocity bar (including crescendos, decrescendos, swells and accents). Map to volume, brightness or any control.",
  Volume:
    "Continuous per-voice volume contour drawn in the velocity bar. Patch to a VCA or Env VCA to shape crescendos, decrescendos, swells and accents.",
  Slur: "Stays high on notes joined by a slur.",
  Staccato: "Goes high for the shortened gate of a staccato note.",
  Accent: "Goes high on accented notes. Map it to add emphasis.",
  Pressure: "Follows the pressure drawn for this note.",
  Timbre: "Follows the timbre curve drawn for this note.",
  Bend: "Follows the pitch bend curve drawn for this note.",
  Chance: "The probability set for this hit, from 0 to 1.",
  Ratchets: "The number of strikes set for this step.",
  Index: "The strike number within a ratchet, counting from zero.",
  Nudge: "The timing offset of this hit. Negative values play early.",
  Event: "Sends the pitch, velocity and timing of a hit together.",
};
function heldSourceTag(prefix: string): string {
  if (prefix === "mainHeld") return "Newest held note";
  return "Inst " + (heldInstrumentIndex(prefix) + 1) + " newest held";
}

function sourceHelp(key: string, type: string, prefix: any) {
  const pad = prefix.startsWith("pad");
  let source = "Per voice";
  if (pad) source = "Pad " + prefix.slice(3);
  else if (isHeldPrefix(prefix)) source = heldSourceTag(prefix);
  const body =
    pad && key === "Trigger"
      ? "Sends a 2 ms pulse for each hit. Connect it to a sample or percussion trigger."
      : pad && key === "Gate"
        ? "Stays high for the pad’s gate time. Use it to hold an envelope or loop."
        : signalInfo[key];
  return help({ title: key, tag: source, body, fields: [["Output", signalType[type]]] });
}
export function portHelp(name: string, out: any, types: any, scope: any, src: any, pitch: boolean) {
  const fields = [];
  const signals = out ? [types] : types;
  fields.push([
    out ? "Sends" : "Accepts",
    signals.map((k: any) => signalType[k] || k).join(" or "),
  ]);
  if (signals.length === 1) {
    const d = domains[signals[0]];
    const size = d.size
      ? d.size + " samples"
      : d.bins
        ? d.bins + " bins (FFT " + d.fftSize + ")"
        : null;
    if (size) fields.push(["Frame", size]);
    const timing: Record<string, any> = {
      sample: "Every sample",
      edge: "On a rising edge",
      note: "At note start",
      event: "On each event",
      gate: "While held",
      frame: "Every frame",
    };
    fields.push(["Updates", timing[d.rate] || d.rate]);
  }
  fields.push(["Voicing", scope]);
  if (src) fields.push(["From", src.replace(" · ", " / ")]);
  const body = src
    ? "Drag to move the cable. Click for routing and modulation."
    : !out && pitch
      ? "Defaults to C3 when unpatched."
      : "";
  return help({ title: name.replace(" · ", " / "), tag: out ? "Output" : "Input", body, fields });
}
export function expressionBar(g: Patch, detailed: any, focus: any, source: any, selector: any) {
  const used = new Map();
  for (const id of [
    ...g.wires.map((w) => w[0]),
    ...g.mods.flatMap((m: Mapping) => [m.src, m.via]).filter(Boolean),
  ])
    used.set(id, (used.get(id) || 0) + 1);
  function bank(prefix: any, title: string, keys: any, extra = false) {
    let types: Record<string, string> = laneTypes;
    if (prefix === "note") types = sources;
    else if (isHeldPrefix(prefix)) types = leadTypes;
    const sockets = keys
      .filter((k: any) => !extra || detailed || used.has(prefix + "." + k))
      .map((k: any) => {
        const id = prefix + "." + k,
          type = types[k],
          count = used.get(id) || 0;
        const color = expressionColor(k) || "#ecb587";
        return `<div class="source jack out" style="--c:${color}" tabindex="0" data-port="${id}" aria-label="${k} output" ${sourceHelp(k, type, prefix)}><i class="socket ${count ? "plug" : ""}" style="--wire:var(--c)"></i>${k}${count ? "<em>" + count + "</em>" : ""}${prefix === "note" ? '<b data-value="' + k + '">–</b>' : ""}</div>`;
      })
      .join("");
    return sockets
      ? `<div class="signalGroup"><div class="signalLabel">${title}</div><div class="notePorts">${sockets}</div></div>`
      : "";
  }
  const lanes = new Set(
    [...used.keys()]
      .map((k) => k.split(".")[0])
      .filter((k) => /^(pad\d+|mainHeld|inst[2-4]Held)$/.test(k))
  );
  if (detailed || focus === "sum") lanes.add(source);
  let html = "";
  for (const id of lanes) {
    let label = "Pad " + id.slice(3);
    if (id === "mainHeld") label = "Main held";
    else if (isHeldPrefix(id)) label = "Inst " + (heldInstrumentIndex(id) + 1) + " held";
    const full = (detailed || focus === "sum") && id === source;
    const keys = Object.keys(isHeldPrefix(id) ? leadTypes : laneTypes).filter(
      (k) => full || used.has(id + "." + k)
    );
    html += bank(id, full ? selector : label, keys);
  }
  if (focus !== "sum") {
    html += bank("note", "Articulation", ["Slur", "Staccato", "Accent"], true);
    html += bank("note", "Expression", ["Pressure", "Timbre", "Bend"], true);
    html += bank("note", "Per voice", ["Pitch", "Velocity", "Volume", "Gate", "Trigger"]);
  }
  return '<div class="expression signalBanks">' + html + "</div>";
}
export function curveView(el: any, m: any, type: string, raw: any) {
  const c = el.getContext("2d");
  c.setTransform(el.width / 132, 0, 0, el.height / 68, 0, 0);
  c.clearRect(0, 0, 132, 68);
  const map = (x: any) => response(x, type, m);
  const [min, max] = domains[type].range;
  const at = (x: number) => min + x * (max - min);
  const y = (v: any) => 60 - (map(v) + 1) * 26;
  c.beginPath();
  for (let i = 0; i <= 120; i++) c.lineTo(6 + i, y(at(i / 120)));
  c.lineWidth = 1.2;
  c.strokeStyle = el.closest(".modEdit")?.style.getPropertyValue("--src") || "#97eab6";
  c.stroke();
  if (raw == null) return;
  c.beginPath();
  c.arc(
    6 + Math.max(0, Math.min(120, (120 * (raw - min)) / (max - min))),
    y(raw),
    2,
    0,
    2 * Math.PI
  );
  c.fillStyle = "#fff";
  c.fill();
}
export function contour({ c, w, h }: any, p: any, x: any, y: any, live: any) {
  c.save();
  for (let j = -8; j <= 8; j++) {
    c.beginPath();
    for (let i = 0; i <= 80; i++) {
      const xx = (i - 40) / 32,
        yy = j / 8;
      c.lineTo((i * w) / 80, h * (0.5 + 0.046 * j - 0.116 * height(xx, yy, p.Relief)));
    }
    c.strokeStyle = "rgba(255,146,201," + (0.34 + (0.46 * (j + 8)) / 16) + ")";
    c.lineWidth = 1;
    c.stroke();
  }
  c.strokeStyle = "#fffad8";
  c.lineWidth = 1.6;
  c.beginPath();
  c.ellipse(
    w * (0.5 + 0.4 * (live?.cx || 0)),
    h * (0.5 + 0.42 * (live?.cy || 0)),
    w * 0.4 * p.Radius,
    h * 0.42 * p.Tilt * p.Radius,
    0,
    0,
    2 * Math.PI
  );
  c.stroke();
  if (live) {
    const coord = (v: any) => Math.atanh(Math.max(-0.99999, Math.min(0.99999, v || 0)));
    c.beginPath();
    c.arc(w * (0.5 + 0.4 * coord(x)), h * (0.5 + 0.42 * coord(y)), 3, 0, 2 * Math.PI);
    c.fillStyle = "#fff";
    c.fill();
  }
  c.restore();
}
