import type { Session, Mapping, DrumRow } from "../engine/model";
// The kit (sound, routing, mix and lane clock) is shared. Patterns own only
// triggers and per-hit overrides. An unarranged kit repeats its original beat.
const empty = () => ({ hits: [], steps: {} });
export const drumNumber = (g: any, bar: number) => g.drumPatterns?.order[bar] ?? 1;
export const drumLane = (g: Session, number: any, i: any) =>
  number ? (g.drumPatterns?.bank[number]?.[i] ?? g.drums[i]) : null;
export const rowSpan = (row: any, len: number) => row.span || len * (row.bars || 1);
function bankFor(g: Session) {
  if (!g.drumPatterns) {
    const beat = g.drums.map((row: DrumRow) => {
      const data = { hits: row.hits, steps: row.steps || {} };
      row.hits = [];
      delete row.steps;
      return data;
    });
    g.drumPatterns = { bank: { 1: beat }, order: Array(g.bars).fill(1) };
  }
  return g.drumPatterns;
}
function free(p: any) {
  for (let k = 1; k <= 16; k++)
    if (!p.order.includes(k) && !p.bank[k]?.some((r: any) => r.hits.length)) return k;
  throw Error("All 16 drum patterns are in use. Choose an existing pattern.");
}
export function assignDrum(g: Session, bar: number, n: any) {
  const p = bankFor(g);
  if (n === "unique") {
    const source = p.bank[p.order[bar]];
    n = free(p);
    if (source) p.bank[n] = structuredClone(source);
  }
  if (n) p.bank[n] ??= g.drums.map(empty);
  while (p.order.length <= bar) p.order.push(0);
  p.order[bar] = n;
  return n;
}
export function writableLane(g: any, bar: number, i: any) {
  const number = drumNumber(g, bar) || assignDrum(g, bar, "unique");
  return drumLane(g, number, i);
}
export function addPad(g: Session, sound: any) {
  if (g.drums.length >= 32) throw Error("A kit holds up to 32 pads.");
  g.drums.push({ sound, division: "1/16", hits: [] });
  for (const beat of Object.values<any>(g.drumPatterns?.bank || {})) beat.push(empty());
  return g.drums.length - 1;
}
export function removePad(g: Session, i: number) {
  if (i < 3) return;
  g.drums.splice(i, 1);
  if (g.kit) {
    g.kit.pads.splice(i, 1);
    // A removed sequencer row also removes its output bank. Keep connections
    // to the following rows attached to the same sounds as their indices move.
    const remap = (s: any) =>
      s?.replace(/^pad(\d+)\./, (_: any, n: number) =>
        +n === i + 1 ? "" : +n > i + 1 ? "pad" + (+n - 1) + "." : _
      );
    const removed = (s: any) => s?.startsWith("pad" + (i + 1) + ".");
    function shift(p: any) {
      p.wires = p.wires.filter(([s]: any) => !removed(s)).map(([s, t]: any) => [remap(s), t]);
      p.mods = p.mods.filter((m: Mapping) => !removed(m.src));
      for (const m of p.mods) {
        m.src = remap(m.src);
        if (removed(m.via)) delete m.via;
        else if (m.via) m.via = remap(m.via);
      }
      for (const gen of [p.generator, ...(p.generators || [])])
        for (const k in gen) {
          if (removed(gen[k])) delete gen[k];
          else gen[k] = remap(gen[k]);
        }
      for (const group of p.groups || []) shift(group);
    }
    for (const rack of [g, g.kit.bus, ...g.kit.pads.map((a: any) => a.patch)]) shift(rack);
  }
  for (const beat of Object.values<any>(g.drumPatterns?.bank || {})) beat.splice(i, 1);
}
export function checkDrumPatterns(g: Session, checkLane: any) {
  const p = g.drumPatterns;
  if (!p) return;
  if (
    !p.bank ||
    typeof p.bank !== "object" ||
    Array.isArray(p.bank) ||
    !Array.isArray(p.order) ||
    p.order.length < g.bars ||
    p.order.length > 16 ||
    !p.order.every((n: number) => Number.isInteger(n) && n >= 0 && n <= 16 && (!n || p.bank[n]))
  )
    throw Error("Invalid drum order");
  for (const [k, lanes] of Object.entries<any>(p.bank)) {
    if (!/^(?:[1-9]|1[0-6])$/.test(k) || !Array.isArray(lanes) || lanes.length !== g.drums.length)
      throw Error("Invalid drum pattern");
    for (const lane of lanes) {
      if (
        !Array.isArray(lane.hits) ||
        !lane.hits.every((t: number) => Number.isInteger(t) && t >= 0 && t < 12288)
      )
        throw Error("Invalid drum steps");
      checkLane(lane);
    }
  }
}
