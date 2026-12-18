import type { Session } from "../engine/model";
import { identity, duplicate, q } from "./music";
import { count } from "./rhythm";

// A pattern owns one bar of local-time notes. Its number can be referenced
// many times. The score, MIDI writer and voice scheduler use the expanded
// performance, with independent event ids for each occurrence.
export const slots = 16;
export const numberAt = (g: Session, i: number) => g.patterns?.order[i] ?? (i < g.bars ? i + 1 : 0);
const barOf = (n: any, len: number) => Math.floor(n[0] / len);
const placed = (n: any, offset: number) => [q(n[0] + offset), n[1], n[2], n[3], { ...n[4] }];
const token = (i: any, id: string) => "b" + i + "-" + id;
const localId = (id: string) => id?.replace(/^b\d+-/, "");
function local(n: any, i: number, len: number) {
  const a = placed(n, -i * len),
    m = a[4];
  m.id = localId(m.id);
  if (m.to) m.to = localId(m.to);
  return a;
}
function startBank(g: Session) {
  if (g.patterns) return g.patterns;
  const bank: Record<string, any> = {},
    order = [],
    len = count(g);
  for (let i = 0; i < g.bars; i++) {
    order[i] = i + 1;
    bank[i + 1] = [];
  }
  for (const n of identity(g.notes[0])) {
    const i = barOf(n, len);
    if (i >= slots) continue;
    order[i] = i + 1;
    bank[i + 1] ??= [];
    bank[i + 1].push(placed(n, -i * len));
  }
  return (g.patterns = { order: Array.from(order, (n) => n || 0), bank });
}
function unused(p: any) {
  for (let n = 1; n <= slots; n++) if (!p.order.includes(n) && !p.bank[n]?.length) return n;
  throw Error("All 16 patterns contain notes. Pick a number to reuse one.");
}
export function expand(g: Session) {
  const p = g.patterns;
  if (!p) return;
  const len = count(g),
    out = [],
    refs = new Map();
  for (let i = 0; i < g.bars; i++) {
    for (const n of p.bank[p.order[i]] || []) {
      if (n[0] >= len) continue;
      const a = placed(n, i * len),
        m = a[4];
      m.id = token(i, m.id);
      if (!refs.has(n[4].id)) refs.set(n[4].id, []);
      refs.get(n[4].id).push(a);
      out.push(a);
    }
  }
  for (const a of out)
    if (a[4].to) {
      const target = refs.get(a[4].to)?.find((b: any) => b[0] === q(a[0] + a[2]));
      a[4].to = target?.[4].id || token(barOf(a, len), a[4].to);
    }
  g.notes[0] = out as Session["notes"][number];
}
import { anchorAutomation } from "./automation";
export function resizeSong(g: Session, bars: any) {
  anchorAutomation(g);
  if (g.drumPatterns)
    while (g.drumPatterns.order.length < bars)
      g.drumPatterns.order.push(g.drumPatterns.order.at(-1) ?? 1);
  for (const tr of [g, ...(g.layers || [])]) {
    if (tr.patterns) while (tr.patterns.order.length < bars) tr.patterns.order.push(0);
    tr.bars = bars;
    tr.meter = g.meter;
    expand(tr);
  }
  if (g.loop && g.loop[1] > bars) delete g.loop;
}
export function assignPattern(g: Session, i: number, number: any, root: Session = g) {
  const p = startBank(g);
  if (number === "unique") {
    const slot = unused(p);
    p.bank[slot] = duplicate(p.bank[p.order[i]] || [], 0);
    number = slot;
  }
  if (number) p.bank[number] ??= [];
  while (p.order.length <= i) p.order.push(0);
  p.order[i] = number;
  g.clip = true;
  resizeSong(root, Math.max(root.bars, i + 1));
}
// Apply only edited event identities. An untouched repeat must never
// overwrite changes made from another occurrence, including in Score.
export function editNotes(g: Session, fn: any, selection?: any, root: Session = g) {
  if (!g.patterns) {
    fn();
    return;
  }
  const p = g.patterns,
    len = count(g);
  const before = new Map(g.notes[0].map((n) => [n[4]!.id, JSON.stringify(n)]));
  fn();
  if (g.patterns !== p) return;
  const remove = new Set(),
    changes = new Map(),
    remap = new Map();
  for (const n of identity(g.notes[0])) {
    const id = n[4].id,
      prev = before.get(id);
    before.delete(id);
    if (prev === JSON.stringify(n)) continue;
    const i = barOf(n, len);
    if (i >= slots) throw Error("This note is outside the 16-bar pattern sequence.");
    while (p.order.length <= i) p.order.push(0);
    if (!p.order[i]) p.order[i] = unused(p);
    const num = p.order[i],
      a = local(n, i, len),
      key = a[4].id;
    if (prev) remove.add(key);
    changes.set(key, { num, a });
    remap.set(id, token(i, key));
  }
  for (const id of before.keys()) remove.add(localId(id));
  for (const k in p.bank) p.bank[k] = p.bank[k].filter((n: any) => !remove.has(n[4].id));
  for (const { num, a } of changes.values()) (p.bank[num] ??= []).push(a);
  if (selection)
    for (const [id, key] of remap)
      if (selection.has(id)) {
        selection.delete(id);
        selection.add(key);
      }
  resizeSong(root, Math.max(root.bars, g.bars));
}
export function checkPatterns(g: Session, checkNotes: any) {
  if (
    g.loop &&
    (!Array.isArray(g.loop) ||
      g.loop.length !== 2 ||
      !g.loop.every(Number.isInteger) ||
      g.loop[0] < 0 ||
      g.loop[0] >= g.loop[1] ||
      g.loop[1] > g.bars)
  )
    throw Error("Invalid loop region");
  if (!g.patterns) return;
  const { bank, order } = g.patterns;
  if (
    !bank ||
    Array.isArray(bank) ||
    typeof bank !== "object" ||
    !Array.isArray(order) ||
    order.length > slots ||
    order.length < g.bars ||
    !order.every(
      (n) => Number.isInteger(n) && n >= 0 && n <= slots && (!n || Array.isArray(bank[n]))
    )
  )
    throw Error("Invalid pattern sequence");
  const ids = new Set();
  for (const [k, ns] of Object.entries(bank)) {
    if (!/^(?:[1-9]|1[0-6])$/.test(k) || !Array.isArray(ns)) throw Error("Invalid pattern number");
    checkNotes(ns);
    for (const n of ns) {
      const id = n[4]?.id;
      if (!id || ids.has(id)) throw Error("Invalid pattern note identity");
      ids.add(id);
    }
  }
  expand(g);
}

// Generating material replaces only the requested bars. A repeated number
// outside that region must keep its original phrase.
export function replaceBars(g: Session, from: any, to: any, fresh: any) {
  const len = count(g),
    p = g.patterns;
  if (!p) {
    g.notes[0] = g.notes[0].filter((n) => n[0] < from * len || n[0] >= to * len).concat(fresh);
    return;
  }
  identity(fresh);
  for (let i = from; i < to; i++) {
    let num = p.order[i];
    if (!num || p.order.indexOf(num) !== p.order.lastIndexOf(num)) num = unused(p);
    p.order[i] = num;
    p.bank[num] = fresh
      .filter((n: any) => barOf(n, len) === i)
      .map((n: any) => placed(n, -i * len));
  }
  expand(g);
}
