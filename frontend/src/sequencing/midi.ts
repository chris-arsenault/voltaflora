import type { Session } from "../engine/model";
import { groove } from "./groove";
import { PPQ, unit, q, qp } from "./music";
import { hasDynamicsContour, noteVelocityAt } from "./dynamics";
function vlq(n: any) {
  const a = [n & 127];
  while ((n >>>= 7)) a.unshift(128 | (n & 127));
  return a;
}
function pitchWheel(offset: number, range: number): number {
  return Math.max(0, Math.min(16383, 8192 + Math.round((8192 * offset) / range)));
}
function emitBendEvents(
  events: number[][],
  ch: number,
  t: number,
  len: number,
  base: number,
  detune: number,
  slides: ReadonlyArray<readonly [number, number]> | undefined
): void {
  const pins = slides ? slides.map(([f, off]): [number, number] => [f, off + detune]) : [];
  const range = Math.max(
    1,
    Math.ceil(Math.max(Math.abs(detune), ...pins.map((pin) => Math.abs(pin[1]))))
  );
  for (const [key, value] of [
    [101, 0],
    [100, 0],
    [6, range],
    [38, 0],
    [101, 127],
    [100, 127],
  ])
    events.push([t, 176 + ch, key, value]);
  if (detune) {
    const w = pitchWheel(detune, range);
    events.push([t, 224 + ch, w & 127, w >> 7]);
  }
  let x0 = 0,
    y0 = detune;
  for (const [fraction, offset] of pins) {
    const x1 = Math.round(fraction * len),
      y1 = Math.max(-base, Math.min(127 - base, offset));
    const steps = y0 === y1 ? 1 : Math.max(1, Math.ceil((x1 - x0) / 10));
    for (let j = 1; j <= steps; j++) {
      const wheel = pitchWheel(y0 + ((y1 - y0) * j) / steps, range);
      events.push([
        t + Math.round(x0 + ((x1 - x0) * j) / steps),
        224 + ch,
        wheel & 127,
        wheel >> 7,
      ]);
    }
    x0 = x1;
    y0 = y1;
  }
}
type MidiInput = Pick<Session, "bpm" | "meter" | "notes"> & {
  swing?: Session["swing"];
  layers?: Session[];
  name?: string;
  muted?: boolean;
  solo?: boolean;
};

function noteStrumOffset(m: Record<string, unknown> | undefined, d: number): number {
  const s = m?.strum;
  if (typeof s !== "number" || s <= 0) return 0;
  return Math.min(s, Math.max(0, d - 1 / unit));
}
function emitExpressionEvents(
  events: number[][],
  ch: number,
  t: number,
  len: number,
  baseVel: number,
  m: Record<string, unknown> | undefined
): void {
  if (!hasDynamicsContour(m)) return;
  const steps = Math.max(2, Math.min(24, Math.ceil(len / 30)));
  let lastCc = -1;
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    const cc = Math.max(1, Math.min(127, Math.round(noteVelocityAt(baseVel, m, u) * 127)));
    if (cc === lastCc && i > 0 && i < steps) continue;
    lastCc = cc;
    events.push([Math.round(t + u * len), 176 + ch, 11, cc]);
  }
}
function encodeMidiTrackChunk(
  noteList: Session["notes"][number],
  at: (x: number) => number,
  headerBytes: number[],
  trackName?: string
): number[] {
  const events: number[][] = [];
  const free = Array(16).fill(0);
  for (const [x, p, d, v, m] of noteList.slice().sort((a: any, b: any) => a[0] - b[0])) {
    const t = at(x + noteStrumOffset(m, d)),
      len = Math.max(1, at(x + d) - t),
      end = t + len,
      base = Math.max(0, Math.min(127, Math.round(p))),
      detune = qp(p - base);
    let ch = 0;
    if (m?.slides || detune) {
      ch = free.findIndex((until, i) => i !== 0 && i !== 9 && until <= t);
      if (ch < 0) throw Error("MIDI export supports 14 simultaneous sliding notes.");
      free[ch] = end;
      emitBendEvents(events, ch, t, len, base, detune, m?.slides);
    }
    emitExpressionEvents(events, ch, t, len, v, m);
    events.push([t, 144 + ch, base, Math.max(1, Math.round(v * 127))], [end, 128 + ch, base, 0]);
    if (ch) events.push([end, 224 + ch, 0, 64]);
  }
  const data = [...headerBytes];
  if (trackName) {
    const nameBytes = Array.from(new TextEncoder().encode(trackName.slice(0, 64)));
    data.push(0, 255, 3, ...vlq(nameBytes.length), ...nameBytes);
  }
  let prev = 0;
  const order = (e: number[]) => (e[1] >> 4 === 9 ? 1 : 0);
  for (const [t, ...ev] of events.sort((a, b) => a[0] - b[0] || order(a) - order(b))) {
    data.push(...vlq(t - prev), ...ev);
    prev = t;
  }
  data.push(0, 255, 47, 0);
  const l = data.length;
  return [77, 84, 114, 107, l >>> 24, (l >>> 16) & 255, (l >>> 8) & 255, l & 255, ...data];
}

function activeMidiTracks(g: MidiInput): Array<{ notes: Session["notes"][number]; name?: string }> {
  const all = [g, ...(g.layers ?? [])];
  const anySolo = all.some((t) => Boolean(t.solo));
  const audible = all.filter((t) => (anySolo ? Boolean(t.solo) : !t.muted));
  const list = audible.length ? audible : [g];
  return list.map((t, idx) => ({ notes: t.notes[0], name: t.name || "Inst " + (idx + 1) }));
}

export function midi(g: MidiInput) {
  const clock = groove(g),
    at = (x: number) => Math.round((clock ? clock.time(x) : x) * unit);
  const tempo = Math.round(6e7 / g.bpm);
  const metaHeader = [
    0,
    255,
    81,
    3,
    tempo >> 16,
    (tempo >> 8) & 255,
    tempo & 255,
    0,
    255,
    88,
    4,
    g.meter[0],
    Math.log2(g.meter[1]),
    24,
    8,
  ];
  if (!g.layers?.length) {
    const chunk = encodeMidiTrackChunk(g.notes[0], at, metaHeader);
    return new Uint8Array([
      77,
      84,
      104,
      100,
      0,
      0,
      0,
      6,
      0,
      0,
      0,
      1,
      PPQ >> 8,
      PPQ & 255,
      ...chunk,
    ]);
  }
  const tracks = activeMidiTracks(g);
  const chunks = tracks.flatMap((tr, idx) =>
    encodeMidiTrackChunk(tr.notes, at, idx === 0 ? metaHeader : [], tr.name)
  );
  return new Uint8Array([
    77,
    84,
    104,
    100,
    0,
    0,
    0,
    6,
    0,
    1,
    (tracks.length >> 8) & 255,
    tracks.length & 255,
    PPQ >> 8,
    PPQ & 255,
    ...chunks,
  ]);
}
export function readMidi(bytes: any) {
  const view = new DataView(bytes),
    b = new Uint8Array(bytes);
  let i = 0;
  function take(n: any) {
    const k = i;
    i += n;
    if (i > b.length) throw Error("Truncated MIDI");
    return k;
  }
  const read = (n: any) =>
    n === 1 ? b[take(1)] : n === 2 ? view.getUint16(take(2)) : view.getUint32(take(4));
  function variable() {
    let n = 0;
    for (let j = 0; j < 4; j++) {
      const x = read(1);
      n = n * 128 + (x & 127);
      if (!(x & 128)) return n;
    }
    throw Error("Bad MIDI delta");
  }
  if (read(4) !== 0x4d546864 || read(4) !== 6 || read(2) > 1)
    throw Error("Use a type 0 or 1 MIDI file");
  const tracks = read(2),
    ppq = read(2),
    out = [];
  if (!ppq || ppq > 32767) throw Error("SMPTE timing is unsupported");
  for (let j = 0; j < tracks; j++) {
    if (read(4) !== 0x4d54726b) throw Error("Bad MIDI track");
    const len = read(4),
      end = i + len,
      open = new Map();
    const channels = Array.from({ length: 16 }, () => ({
      range: 2,
      hi: 127,
      lo: 127,
      bend: 0,
      open: new Set<any>(),
    }));
    let time = 0,
      status = 0;
    while (i < end) {
      time += variable();
      if (b[i] >= 128) status = read(1);
      if (status === 255) {
        take(1);
        take(variable());
        continue;
      }
      if (status === 240 || status === 247) {
        take(variable());
        continue;
      }
      if (status < 128 || status >= 240) throw Error("Invalid MIDI event");
      const kind = status >> 4,
        p = read(1),
        v = kind === 12 || kind === 13 ? 0 : read(1),
        key = (status & 15) * 128 + p;
      if (p > 127 || v > 127) throw Error("Bad MIDI data");
      const channel = channels[status & 15];
      if (kind === 11) {
        if (p === 101) channel.hi = v;
        if (p === 100) channel.lo = v;
        if (p === 6 && !channel.hi && !channel.lo) channel.range = v;
      } else if (kind === 14) {
        const offset = ((((v << 7) | p) - 8192) * channel.range) / 8192;
        channel.bend = offset;
        for (const a of channel.open) {
          if (time <= a.start) {
            a.bend = offset;
            continue;
          }
          const rel = offset - a.bend;
          const pins = a.pins;
          if (pins.at(-1)?.[0] === time) pins.pop();
          // Collapse linear runs without losing corners.
          if (pins.length >= 2) {
            const [x0, y0] = pins.at(-2),
              [x1, y1] = pins.at(-1);
            if (Math.abs(y1 - y0 - ((rel - y0) * (x1 - x0)) / (time - x0)) < 0.008) pins.pop();
          }
          if (pins.length === 128) pins.pop();
          pins.push([time, rel]);
        }
      } else if (kind === 9 && v) {
        const a = { start: time, velocity: v, bend: channel.bend, pins: [] };
        channel.open.delete(open.get(key));
        open.set(key, a);
        channel.open.add(a);
      } else if ((kind === 8 || kind === 9) && open.has(key)) {
        const a = open.get(key),
          { start: t, velocity, bend, pins } = a;
        open.delete(key);
        channel.open.delete(a);
        const detune = Math.abs(bend) < 0.01 ? 0 : bend;
        const n: any[] = [
          q((t * 4) / ppq),
          qp(Math.max(0, Math.min(127, p + detune))),
          Math.max(1 / unit, q(((time - t) * 4) / ppq)),
          velocity / 127,
        ];
        if (pins.some((pin: any) => Math.abs(pin[1]) >= 0.01))
          n.push({
            slides: pins.map(([x, y]: any) => [
              (x - t) / (time - t),
              Math.abs(y - Math.round(y)) < 0.02 ? Math.round(y) : qp(y),
            ]),
          });
        out.push(n);
      }
    }
  }
  if (!out.length || out.length > 8192) throw Error("Import 1–8192 notes");
  return out.sort((a, b) => a[0] - b[0]);
}
