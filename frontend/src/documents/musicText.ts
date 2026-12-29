import type { Note, Session } from "../engine/model";
import { identity, parseEvery, qp, rollShapes, type RollShape } from "../sequencing/music";
import { divisions } from "../sequencing/rhythm";
import { literal, number, options } from "./rackText";
import { parseJSON } from "./documents";
import { checkSwing } from "../sequencing/groove";
import { formatKeyText, parseKeyText } from "../sequencing/keyMap";
import { addInstrument } from "../library/multiInstrument";

export const sounds = ["kick", "snare", "hat", "openhat", "tom", "clap", "rim", "trigger"];
const notes = "C C# D D# E F F# G G# A A# B".split(" ");
const json = JSON.stringify;
function accidentalOffset(acc: string): number {
  if (!acc) return 0;
  return acc === "#" || acc === "♯" ? 1 : -1;
}
function formatTextPitch(p: number): string {
  if (Number.isInteger(p)) return notes[p % 12] + (Math.floor(p / 12) - 1);
  const near = Math.max(0, Math.min(127, Math.round(p)));
  const cents = Math.round((p - near) * 100);
  const base = notes[near % 12] + (Math.floor(near / 12) - 1);
  if (!cents) return base;
  return base + (cents > 0 ? "+" : "") + cents + "c";
}
function pitch(s: any) {
  if (/^\d+(?:\.\d+)?$/.test(s)) return qp(+s);
  const m = /^([A-G])([#b♯♭]?)(-?\d+)(?:([+-]\d+(?:\.\d+)?)c)?$/i.exec(s);
  if (!m) throw Error("Use C4, F#3, Bb5, E4-50c or a MIDI note number");
  const base = (+m[3] + 1) * 12 + notes.indexOf(m[1].toUpperCase()) + accidentalOffset(m[2]);
  return qp(base + Number(m[4] || 0) / 100);
}
function time(s: string) {
  const n = s.split("/").map(number);
  if (n.length > 2 || n[0] < 0 || n[1] === 0 || n[1] < 0)
    throw Error("Expected a nonnegative time");
  return n[0] / (n[1] ?? 1);
}
const index = (s: any, limit = 16) => {
  const n = number(s);
  if (!Number.isInteger(n) || n < 1 || n > limit) throw Error("Use an index from 1 to " + limit);
  return n;
};
const empty = () => ({ hits: [], steps: {} });
const marks = ["slur", "tie", "accent", "staccato"];
const expression = [
  "pressure",
  "pressureEnd",
  "timbre",
  "timbreEnd",
  "bend",
  "gate",
  "strength",
  "strum",
  "voice",
];
const hitKeys: Record<string, string> = {
  velocity: "vel",
  chance: "chance",
  ratchets: "repeat",
  roll: "roll",
  flam: "flam",
  every: "every",
  nudge: "shift",
  pitch: "pitch",
  sound: "sound",
};
function modifiers(text: string, hit = false) {
  const [left, more] = (" " + (text || "")).split(/ with (?=\{)/);
  const data = options(
    more,
    hit
      ? Object.values<any>(hitKeys)
      : [...marks, ...expression, "dynamic", "dynamics", "slides", "vibrato", "trill", "id", "to"]
  );
  const words = left.trim() ? left.trim().split(/\s+/) : [];
  while (words.length) {
    const k = words.shift()!;
    if (!hit && marks.includes(k)) {
      data[k] = true;
      continue;
    }
    const key = hit
      ? Object.hasOwn(hitKeys, k) && hitKeys[k]
      : [...expression, "velocity"].includes(k) && k;
    if (!key || !words.length)
      throw Error("Unknown or incomplete " + (hit ? "hit" : "note") + " option " + k);
    const value = words.shift()!;
    if (k === "roll") {
      if (!rollShapes.includes(value as RollShape))
        throw Error("Use roll shape: " + rollShapes.join(", "));
      data[key] = value;
    } else if (k === "every") {
      if (!parseEvery(value)) throw Error("Use every as A:B (e.g. 4:4, 2:2)");
      data[key] = value;
    } else {
      data[key] =
        k === "sound" && sounds.includes(value)
          ? sounds.indexOf(value)
          : k === "pitch"
            ? pitch(value)
            : number(value);
    }
  }
  return data;
}
function parseOrder(s: string) {
  const order = s.split(/\s+/).map((x) => (x === "0" ? 0 : index(x)));
  if (order.length > 16) throw Error("Maximum order length is 16 bars");
  return order;
}
export function musicReader(g: Session, kind: string) {
  const full = kind === "project" || kind === "sketch",
    melody = full || kind === "notes",
    rhythm = full || kind === "drums";
  let currentTrack: Session = g,
    target: Session["notes"][number] | null = g.notes[0],
    beat = 0,
    explicit = false;
  const bank = () => (g.drumPatterns ??= { order: [], bank: {} });
  const fail = () => {
    throw Error("Use Pattern or Beat after declaring the corresponding order");
  };
  const selectTrack = (slotIdx: number) => {
    g.layers ??= [];
    while (g.layers.length < slotIdx) addInstrument(g);
    currentTrack = g.layers[slotIdx - 1];
    delete currentTrack.patterns;
    currentTrack.notes[0] = [];
    target = currentTrack.notes[0];
  };
  const read = (line: string) => {
    if (melody && /^Key /i.test(line)) {
      currentTrack.key = parseKeyText(line.slice(4));
      return true;
    }
    let m;
    if ((m = /^Bars (\d+)$/i.exec(line))) {
      g.bars = index(m[1]);
      explicit = true;
    } else if ((m = /^Meter (\d+)\/(\d+)$/i.exec(line))) g.meter = [+m[1], +m[2]];
    else if (full && (m = /^Tempo (\S+)$/i.exec(line))) g.bpm = number(m[1]);
    else if (full && (m = /^Swing (.+) at (\S+)$/i.exec(line))) {
      g.swing = { feel: literal(m[1]), amount: number(m[2].replace(/%$/, "")) };
      checkSwing(g.swing);
    } else if (full && (m = /^Loop bars? (\d+) to (\d+)$/i.exec(line)))
      g.loop = [index(m[1]) - 1, index(m[2])];
    else if (full && /^Scratchpad$/i.test(line)) target = g.notes[1];
    else if (full && (m = /^Stored loop(?: with (.+))?$/i.exec(line))) {
      const item = { notes: [], lanes: m[1] ? parseJSON(m[1]) : [] };
      (g.loops ??= []).push(item);
      target = item.notes;
    } else if (full && (m = /^Instrument ([2-4])(?: notes)?$/i.exec(line))) {
      selectTrack(+m[1] - 1);
    } else if (melody && (m = /^Notes (.+)$/i.exec(line))) currentTrack.notesName = literal(m[1]);
    else if (melody && (m = /^Playback (clip|generator)$/i.exec(line)))
      currentTrack.clip = m[1].toLowerCase() === "clip";
    else if (melody && (m = /^Phrase (.+)$/i.exec(line))) currentTrack.gen = parseJSON(m[1]);
    else if (melody && (m = /^(Offset|Repeats) (\d+)$/i.exec(line)))
      currentTrack[m[1].toLowerCase()] = +m[2];
    else if (melody && (m = /^Instrument order (.+)$/i.exec(line))) {
      if (currentTrack.notes[0].length || currentTrack.patterns)
        throw Error("Set the instrument order once before the patterns");
      currentTrack.patterns = { order: parseOrder(m[1]), bank: {} };
      target = null;
    } else if (melody && (m = /^Pattern (\d+)$/i.exec(line))) {
      if (!currentTrack.patterns) throw Error("Declare Instrument order first");
      target = currentTrack.patterns.bank[index(m[1])] ??= [];
    } else if (melody && (m = /^Play (\S+) at (\S+) for (\S+)(?: (.+))?$/i.exec(line))) {
      if (!target) fail();
      const { velocity = 0.8, ...meta } = modifiers(m[4]),
        p = pitch(m[1]),
        d = time(m[3]);
      if (p < 0 || p > 127 || d <= 0 || velocity < 0 || velocity > 1)
        throw Error("Check pitch, duration and velocity (0–1)");
      target!.push([time(m[2]), p, d, velocity, meta]);
    } else if (rhythm && (m = /^Drums (.+)$/i.exec(line))) g.drumsName = literal(m[1]);
    else if (rhythm && (m = /^Pad (\d+) plays (\w+) on (\S+)(?: with (.+))?$/i.exec(line))) {
      const i = index(m[1], 32) - 1,
        sound = sounds.indexOf(m[2].toLowerCase()),
        division = m[3];
      if (sound < 0 || !Object.hasOwn(divisions, division))
        throw Error("Unknown pad sound or grid");
      if (i > g.drums.length) throw Error("Add pads in order");
      if (g.drumPatterns && i === g.drums.length)
        for (const lanes of Object.values<any>(g.drumPatterns.bank)) lanes.push(empty());
      g.drums[i] = {
        ...(g.drums[i] ?? { hits: [] }),
        sound,
        division,
        ...options(m[4], [
          "target",
          "bars",
          "span",
          "pitch",
          "level",
          "insert",
          "muted",
          "solo",
          "send",
          "seed",
          "human",
        ]),
      };
    } else if (rhythm && (m = /^Drum order (.+)$/i.exec(line))) {
      if (g.drums.some((d) => d.hits.length) || g.drumPatterns)
        throw Error("Set the drum order once before beats");
      bank().order = parseOrder(m[1]);
    } else if (rhythm && (m = /^Beat (\d+)$/i.exec(line))) {
      if (!g.drumPatterns) throw Error("Declare Drum order first");
      beat = index(m[1]);
      bank().bank[beat] ??= g.drums.map(empty);
    } else if (rhythm && (m = /^Hits? (\d+) at (.+)$/i.exec(line))) {
      const i = index(m[1], g.drums.length) - 1;
      if (g.drumPatterns && !beat) fail();
      const lane = beat ? bank().bank[beat][i] : g.drums[i];
      const many = /^Hits /i.test(line),
        words = m[2].split(/\s+/);
      const positions = many ? words : [words.shift()!];
      const lock = many ? {} : modifiers(words.join(" "), true);
      for (const value of positions) {
        const tick = time(value) * 6,
          t = Math.round(tick);
        if (t >= 12288 || Math.abs(tick - t) > 1e-7)
          throw Error("Drum positions use multiples of 1/6 of a sixteenth");
        if (!lane.hits.includes(t)) lane.hits.push(t);
        if (Object.keys(lock).length) (lane.steps ??= {})[t] = lock;
      }
    } else return false;
    return true;
  };
  function finish() {
    const tracks = [g, ...(g.layers ?? [])];
    const allBanks = [...tracks.map((tr) => tr.patterns), g.drumPatterns];
    for (const p of allBanks) if (p && !explicit) g.bars = Math.max(g.bars, p.order.length);
    for (const layer of g.layers ?? []) {
      layer.bars = g.bars;
      layer.meter = structuredClone(g.meter);
      layer.bpm = g.bpm;
      layer.notes[1] = structuredClone(g.notes[1]);
      // A new instrument starts with one bar of rest, which must cover every bar.
      const resting = layer.patterns
        ? layer.patterns.order.every((n: number) => n === 0)
        : !layer.notes[0].length;
      if (resting) {
        const bank = layer.patterns?.bank ?? {};
        layer.patterns = { order: Array.from({ length: g.bars }, () => 0), bank };
      }
    }
    for (const p of [...tracks.map((tr) => tr.patterns), g.drumPatterns])
      if (p) {
        if (p.order.length < g.bars)
          throw Error("Provide an order number for every bar. Use 0 for rests.");
        for (const n of p.order)
          if (n && !p.bank[n])
            throw Error("Missing " + (p === g.drumPatterns ? "Beat " : "Pattern ") + n);
      }
    for (const tr of tracks) {
      for (const ns of Object.values<any>(tr.patterns?.bank || {})) identity(ns);
    }
  }
  return { read, finish };
}
// Only a slide or slur into a particular note needs a name for that note.
function linkNames(notes: Note[]): Map<string, string> {
  const targets = new Set(notes.map((n) => n[4]?.to as string).filter(Boolean));
  return new Map(Array.from(targets, (id, i) => [id, "n" + (i + 1)]));
}
export function noteLines(ns: any, links = linkNames(ns)) {
  return ns.map(([x, p, d, v, s]: any) => {
    const meta = { ...s };
    let line = "Play " + formatTextPitch(p) + " at " + x + " for " + d + " velocity " + v;
    if (links.has(meta.id)) meta.id = links.get(meta.id);
    else delete meta.id;
    if (meta.to) meta.to = links.get(meta.to);
    for (const k of marks)
      if (meta[k]) {
        line += " " + k;
        delete meta[k];
      }
    for (const k of expression)
      if (meta[k] != null) {
        line += " " + k + " " + meta[k];
        delete meta[k];
      }
    if (Object.keys(meta).length) line += " with " + json(meta);
    return line;
  });
}
function hitLines(rows: any) {
  const out: any[] = [];
  rows.forEach(({ hits, steps }: any, i: number) => {
    const plain = [];
    for (const t of hits) {
      const s = steps?.[t];
      if (!s || !Object.keys(s).length) {
        plain.push(t / 6);
        continue;
      }
      const attrs = Object.entries<any>(hitKeys)
        .filter(
          ([, key]) =>
            s[key] != null &&
            !(key === "roll" && s[key] === "even") &&
            !(key === "flam" && s[key] === 0)
        )
        .map(([k, key]) => k + " " + (k === "sound" ? sounds[s[key]] : s[key]));
      if (!attrs.length) {
        plain.push(t / 6);
        continue;
      }
      out.push("Hit " + (i + 1) + " at " + t / 6 + " " + attrs.join(" "));
    }
    if (plain.length) out.push("Hits " + (i + 1) + " at " + plain.join(" "));
  });
  return out;
}
function writeTrackNotes(
  out: string[],
  tr: Session,
  links: Map<string, string>,
  heading?: string
): void {
  out.push("");
  if (heading) out.push(heading);
  if (tr.notesName) out.push("Notes " + json(tr.notesName));
  if (tr.key) out.push("Key " + formatKeyText(tr.key));
  out.push("Playback " + (tr.clip ? "clip" : "generator"));
  if (tr.gen) out.push("Phrase " + json(tr.gen));
  if (tr.offset != null) out.push("Offset " + tr.offset);
  if (tr.repeats != null) out.push("Repeats " + tr.repeats);
  if (!tr.patterns) out.push(...noteLines(tr.notes[0], links));
  else {
    out.push("Instrument order " + tr.patterns.order.join(" "));
    for (const [k, ns] of Object.entries<any>(tr.patterns.bank))
      out.push("Pattern " + k, ...noteLines(ns, links));
  }
}

export function writeMusic(g: Session, kind: string) {
  const full = ["sketch", "project"].includes(kind);
  const out = ["Bars " + g.bars, "Meter " + g.meter.join("/")];
  if (full) {
    out.push("Tempo " + g.bpm);
    if (g.swing) out.push("Swing " + json(g.swing.feel) + " at " + g.swing.amount);
    if (g.loop) out.push("Loop bars " + (g.loop[0] + 1) + " to " + g.loop[1]);
  }
  const tracks = full ? [g, ...(g.layers ?? [])] : [g];
  const links = linkNames([
    ...tracks.flatMap((tr) =>
      tr.patterns ? Object.values<Note[]>(tr.patterns.bank).flat() : tr.notes[0]
    ),
    ...g.notes[1],
    ...(g.loops ?? []).flatMap((l: { notes: Note[] }) => l.notes),
  ]);
  if (kind !== "drums") {
    writeTrackNotes(out, g, links);
    if (full && Array.isArray(g.layers)) {
      g.layers.forEach((layer, idx) =>
        writeTrackNotes(out, layer, links, "Instrument " + (idx + 2) + " notes")
      );
    }
  }
  if (kind !== "notes") {
    out.push("");
    if (g.drumsName) out.push("Drums " + json(g.drumsName));
    g.drums.forEach(({ sound, division, hits, steps, ...extra }, i: number) =>
      out.push(
        "Pad " +
          (i + 1) +
          " plays " +
          sounds[sound] +
          " on " +
          division +
          (Object.keys(extra).length ? " with " + json(extra) : "")
      )
    );
    if (!g.drumPatterns) out.push(...hitLines(g.drums));
    else {
      out.push("Drum order " + g.drumPatterns.order.join(" "));
      for (const [k, lanes] of Object.entries<any>(g.drumPatterns.bank))
        out.push("Beat " + k, ...hitLines(lanes));
    }
  }
  if (full) {
    out.push("", "Scratchpad", ...noteLines(g.notes[1], links));
    for (const l of g.loops || [])
      out.push(
        "Stored loop" + (l.lanes.length ? " with " + json(l.lanes) : ""),
        ...noteLines(l.notes, links)
      );
  }
  return out;
}
