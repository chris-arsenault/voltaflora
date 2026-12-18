import type { Session, DrumRow } from "../engine/model";
import { count, divisions } from "./rhythm";
import { clamp } from "../engine/values";
// Serialized positions stay in sixteenth units for v1–6. All editors and
// schedulers round via a common 960 PPQ clock, including triplet grids.
export const PPQ = 960,
  unit = PPQ / 4,
  q = (t: number) => Math.round(t * unit) / unit;
export const grids: Record<string, number> = {
  ...Object.fromEntries(Object.entries(divisions).map(([k, v]) => [k, v / 6])),
  "1/1": 16,
  "1/2": 8,
  "1/2.": 12,
  "1/4.": 6,
  "1/8.": 3,
  "1/16.": 1.5,
  "1/64": 0.25,
  "1/16 quint": 0.8,
};
export const scales: Record<string, number[]> = {
  Major: [0, 2, 4, 5, 7, 9, 11],
  Minor: [0, 2, 3, 5, 7, 8, 10],
  Dorian: [0, 2, 3, 5, 7, 9, 10],
  Pentatonic: [0, 3, 5, 7, 10],
  Chromatic: Array.from({ length: 12 }, (_, i) => i),
};
export const rid = () => crypto.randomUUID().slice(0, 12);
export function identity(notes: any) {
  for (const n of notes) {
    n[4] ??= {};
    n[4].id ??= rid();
  }
  return notes;
}
export function duplicate(notes: any, offset: number) {
  const ids = new Map(identity(notes).map((n: any) => [n[4].id, rid()]));
  return structuredClone(notes).map((n: any) => {
    n[0] = q(n[0] + offset);
    const m = n[4];
    m.id = ids.get(m.id);
    if (m.to) m.to = ids.get(m.to);
    return n;
  });
}
export function rng(seed: number) {
  let x = seed >>> 0;
  return () => (x = (Math.imul(1664525, x) + 1013904223) >>> 0) / 4294967296;
}
export const defaults: Record<string, any> = {
  root: 0,
  scale: "Minor",
  seed: 42,
  step: "1/8",
  density: 80,
  voices: 1,
  invert: 0,
  motif: 4,
  variation: 35,
  oct: 36,
  progression: "1 6 4 5",
  length: 82,
  human: 25,
};
export function generate(opts: any, from: any, to: any, bar: number) {
  const o = { ...defaults, ...opts },
    rand = rng(o.seed),
    s = scales[o.scale],
    step = grids[o.step];
  const prog = o.progression
    .split(/\s+/)
    .map(Number)
    .filter((x: number) => Number.isInteger(x) && x > 0 && x <= 12);
  const key = (i: number) => o.oct + o.root + 12 * Math.floor(i / s.length) + s[i % s.length];
  const motif = Array.from({ length: o.motif }, () => [
    Math.floor(rand() * 5),
    rand() * 100,
    rand(),
  ]);
  const notes: import("../engine/model").Note[] = [];
  for (let j = 0; j * step < to - from - 1e-7; j++) {
    const t = q(from + j * step),
      [d, p, r] = motif[j % o.motif],
      change = j >= o.motif && rand() * 100 < o.variation;
    if (j && (change ? rand() * 100 : p) >= o.density) continue;
    const degree =
      (prog[Math.floor(t / bar) % prog.length] || 1) -
      1 +
      (j % o.motif === 0 ? 0 : change ? Math.floor(rand() * 6) : d);
    for (let v = 0; v < o.voices; v++) {
      const pitch = key(degree + 2 * v) + (v < o.invert ? 12 : 0);
      notes.push([
        t,
        Math.min(127, pitch),
        q(Math.min(to - t, step * clamp((o.length + (r - 0.5) * o.human) / 100, 0.05, 1))),
        clamp(0.73 + ((rand() - 0.5) * o.human) / 100 + (j % o.motif ? 0 : 0.14), 0.1, 1),
        { voice: v + 1 },
      ]);
    }
  }
  return notes;
}
export function duration(g: Session) {
  return Math.max(
    1,
    ...[g, ...g.layers].map((x) => (x.offset || 0) + (x.bars || 1) * (x.repeats || 1)),
    ...g.drums.map((d) => d.bars || 1)
  );
}
export function combineTies(notes: any, origins?: any) {
  const byId = new Map<string, any>(
      notes.filter((n: any) => n[4]?.id).map((n: any) => [n[4].id, n])
    ),
    skip = new Set(),
    result = [];
  for (const src of notes.slice().sort((a: any, b: any) => a[0] - b[0])) {
    if (skip.has(src)) continue;
    const n = src.slice();
    let m = n[4];
    while (m?.tie && m.to) {
      const b = byId.get(m.to);
      if (!b || skip.has(b) || n[1] !== b[1] || q(n[0] + n[2]) !== q(b[0])) break;
      origins?.set(b[4].id, src[4].id);
      n[2] = q(n[2] + b[2]);
      skip.add(b);
      m = b[4];
      n[4] = { ...n[4], tie: false, to: m.to, slur: m.slur };
    }
    result.push(n);
  }
  return result;
}
export function drumEvents(row: DrumRow, g: any, cycles = 1, single = false) {
  const span = row.span || count(g) * (row.bars || 1),
    rand = rng(row.seed ?? 42),
    out = [];
  const limit = single ? span : cycles * count(g);
  const hits = row.hits.filter((t: number) => t / 6 < span);
  for (let base = 0; base < limit - 1e-6; base += span) {
    for (const t of hits) {
      const h = row.steps?.[t] || {};
      if (!single && rand() >= (h.chance ?? 100) / 100) continue;
      for (let j = 0; j < (h.repeat || 1); j++) {
        let start = q(
          base + t / 6 + (h.shift || 0) / unit + (j * divisions[row.division]) / 6 / (h.repeat || 1)
        );
        if (start < 0 || start >= limit) start = q(((start % limit) + limit) % limit);
        if (start >= 0 && start < limit)
          out.push({
            start,
            tick: t,
            sample: h.sound,
            index: j,
            repeat: h.repeat || 1,
            shift: h.shift || 0,
            chance: h.chance ?? 100,
            vel: h.vel ?? 1,
            sound: h.sound ?? row.sound,
            pitch: h.pitch ?? row.pitch ?? 36,
          });
      }
    }
  }
  return out.sort((a, b) => a.start - b.start);
}
