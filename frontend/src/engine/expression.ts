import type { Session, Signal } from "./model";
import { notePitchAt } from "../sequencing/slides";
import { noteVelocityAt } from "../sequencing/dynamics";
import { q } from "../sequencing/music";
import { register } from "./bindings";
import { count } from "../sequencing/rhythm";
// The fifth note field is optional so pre-expression patches still play.
// A slur is an outgoing edge to the next adjoining note, never a tie.
export const sources: Record<string, string> = {
  Pitch: "pitch",
  Velocity: "velocity",
  Volume: "cv",
  Gate: "gate",
  Trigger: "trigger",
  Slur: "gate",
  Staccato: "gate",
  Accent: "gate",
  Pressure: "cv",
  Timbre: "cv",
  Bend: "cv",
};
export const expressionPorts = Object.fromEntries(
  Object.entries(sources).map(([k, v]) => ["note." + k, v])
);
import { allLanes } from "./laneSignals";
export const isExpression = (key: string) =>
  Object.hasOwn(expressionPorts, key) || Object.hasOwn(allLanes, key);
export function gateLength(length: any, marks: Record<string, any> = {}, connected = false) {
  if (connected) return length;
  if (marks.gate != null || marks.staccato) return length * (marks.gate ?? 0.45);
  return Math.max(length * 0.8, length - 0.09);
}
export function phrase(notes: any) {
  const list = notes.slice().sort((a: any, b: any) => a[0] - b[0]);
  return list.map((n: any, i: number) => {
    const [start, pitch, length, velocity, marks = {}] = n;
    const next = list[i + 1],
      previous = list[i - 1];
    const connected = !!(
      marks.slur &&
      next &&
      q(next[0]) === q(start + length) &&
      (!marks.to || marks.to === next[4]?.id) &&
      !marks.staccato
    );
    const incoming = !!(
      previous?.[4]?.slur &&
      q(previous[0] + previous[2]) === q(start) &&
      (!previous[4]?.to || previous[4]?.to === marks.id) &&
      !previous[4].staccato
    );
    const strum =
      typeof marks.strum === "number" && marks.strum > 0
        ? Math.min(marks.strum, Math.max(0, length - 1 / 240))
        : 0;
    const effStart = start + strum;
    const effLen = Math.max(1 / 240, length - strum);
    const span = gateLength(effLen, marks, connected);
    return {
      n,
      start: effStart,
      pitch,
      velocity,
      end: start + length,
      off: effStart + span,
      connected,
      slur: incoming || connected,
      accent: !!marks.accent,
      staccato: !!marks.staccato,
    };
  });
}
export class Performance {
  declare bus: Record<string, Signal>;
  declare cursor: number;
  declare gate: number;
  declare last: number;
  declare pitch: number;
  declare velocity: number;
  declare pulse: number;
  declare phrases: any[][];
  declare pitchTap: Signal;
  declare gateTap: Signal;
  declare velTap: Signal;
  declare eventTap: Signal;
  declare bpm: number;
  replace(list: any, g: Session) {
    this.bpm = g.bpm || 120;
    this.cursor = 0;
    this.phrases = list.map((notes: any, i: any) => {
      const length = count(g) * (i ? 1 : g.bars || 1);
      return phrase(
        notes
          .filter((n: any) => n[0] < length)
          .map((n: any) => [n[0], n[1], Math.min(n[2], length - n[0]), n[3], n[4]])
      );
    });
  }
  constructor(g: Session, signals: any) {
    this.replace(g.notes, g);
    this.bus = {};
    for (const k in sources) this.bus[k] = signals["note." + k] ??= { v: 0 };
    this.last = -1;
    this.pitch = 48;
    this.velocity = 0;
    // In generative mode the monitor reads the last completed sample so
    // modulation can safely feed back into the generating graph.
    this.pitchTap = signals[g.generator?.pitch];
    this.eventTap = signals[g.generator?.event];
    this.gateTap = signals[g.generator?.gate];
    this.velTap = signals[g.generator?.velocity];
  }
  read(mode: any, t: any) {
    const seq = this.phrases[mode];
    let note;
    let idx = this.cursor ?? 0;
    if (!seq[idx] || seq[idx].start > t) idx = 0;
    while (idx + 1 < seq.length && seq[idx + 1].start <= t) idx++;
    this.cursor = idx;
    if (seq[idx] && t >= seq[idx].start && t < seq[idx].end) note = seq[idx];
    // The clip module always has access to the written notes.
    if (note) {
      const noteLen = note.end - note.start;
      const frac = (t - note.start) / noteLen;
      this.pitch = notePitchAt(note.pitch, note.n[4], frac, (noteLen * 15) / (this.bpm || 120));
      this.velocity = noteVelocityAt(note.velocity, note.n[4], frac);
    }
    this.gate = +(!!note && t < note.off);
    return note;
  }
  tick(mode: any, edit: any, t: any, sr: number) {
    const note = this.read(mode, t),
      bus = this.bus;
    const active = !!edit;
    const gate = active ? this.gate : +(this.gateTap?.v > 0);
    const key = active ? (note?.start ?? -1) : gate ? 1 : -1;
    if (key !== this.last && key >= 0) this.pulse = Math.ceil(sr * 0.002);
    this.last = key;
    bus.Trigger.v = +(this.pulse > 0);
    if (this.pulse > 0) this.pulse--;
    bus.Pitch.v = active ? this.pitch : (this.pitchTap?.v ?? 48);
    const velVal = active ? this.velocity : Math.max(0, Math.min(1, this.velTap?.v ?? 1));
    bus.Velocity.v = velVal;
    bus.Volume.v = velVal;
    bus.Gate.v = gate;
    bus.Accent.v = active && gate && note?.accent ? (note.n[4].strength ?? 1) : 0;
    const mark = note?.n[4],
      u = note ? (t - note.start) / (note.end - note.start) : 0;
    bus.Pressure.v =
      active && gate
        ? (mark?.pressure ?? 0) * (1 - u) + (mark?.pressureEnd ?? mark?.pressure ?? 0) * u
        : 0;
    bus.Timbre.v =
      active && gate
        ? (mark?.timbre ?? 0) * (1 - u) + (mark?.timbreEnd ?? mark?.timbre ?? 0) * u
        : 0;
    bus.Bend.v = active && gate ? (mark?.bend ?? 0) * u : 0;
    bus.Staccato.v = +(active && gate && !!note?.staccato);
    bus.Slur.v = +(active && gate && !!note?.slur);
  }
}

// A single source per allocated voice, evaluated before the ordinary graph.
// Generator taps consume the last completed sample to allow feedback.
export const noteInput = register({
  note: {
    id: "note",
    name: "Note Input",
    outputs: sources,
    params: {},
    inputs: {
      event: ["event"],
      pitch: ["pitch"],
      gate: ["gate", "trigger"],
      velocity: ["velocity", "cv"],
    },
    prepare: ({ host }: { host: { g: Session; signals: Record<string, Signal> } }) =>
      new Performance(host.g, host.signals),
  },
}).note;
