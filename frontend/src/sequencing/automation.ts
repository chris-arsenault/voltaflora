import type { Session, Lane } from "../engine/model";
import { count } from "./rhythm";
import { clamp } from "../engine/values";

// Existing point pairs stay normalized to their authored span in sixteenths.
// Playback uses the current clock, so resizing never scales authored time.
function automationRacks(g: Session) {
  const pads = (g.kit?.pads || []).map((p: { patch: Session["kit"]["bus"] }) => p.patch);
  return [g, ...(g.layers || []), g.kit?.bus, ...pads];
}

export function anchorAutomation(g: Session) {
  const span = count(g) * g.bars;
  for (const rack of automationRacks(g)) {
    for (const l of rack?.lanes?.[0] || []) l.motion ??= { span };
  }
}
export function curve(points: any, x: number, shape: any) {
  if (x <= 0) return points[0][1];
  if (x >= 1) return points.at(-1)![1];
  let lo = 0,
    hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid][0] <= x) lo = mid;
    else hi = mid;
  }
  const a = points[lo],
    b = points[hi],
    t = (x - a[0]) / (b[0] - a[0]);
  return (
    a[1] +
    (b[1] - a[1]) *
      (shape === "Step" ? 0 : shape === "Smooth" ? t * t * (3 - 2 * t) : t ** (b[2] ?? 1))
  );
}
export function laneValue(l: Lane, x: number, total = l.motion?.span || 1) {
  const m = l.motion,
    r = m?.repeat,
    time = x * total;
  let v;
  if (r && !r.paused && time >= r.start) {
    const phase = (time - r.start) / r.size,
      i = Math.floor(phase);
    v = curve(r.variants[i] || r.points, phase - i, l.shape);
  } else v = curve(l.points, m ? time / m.span : x, l.shape);
  return m?.range ? m.range[0] + v * (m.range[1] - m.range[0]) : v;
}
export function prepareLane(l: Lane, total: number) {
  const m = (l.motion ??= { span: total });
  if (m.span < total) {
    for (const p of l.points) p[0] *= m.span / total;
    l.points.push([1, l.points.at(-1)![1]]);
    m.span = total;
  }
  return m;
}
export function addPoint(points: any, x: any, y: any, c = 1) {
  const i = points.findIndex((a: any) => Math.abs(a[0] - x) < 1e-7);
  if (i >= 0) {
    points[i][1] = clamp(y);
    points[i][2] = c;
    return points[i];
  }
  const point = [clamp(x), clamp(y), c];
  points.splice(
    points.findIndex((p: any) => p[0] > x),
    0,
    point
  );
  return point;
}
export function portion(points: any, a: any, b: any, shape: any) {
  return [
    [0, curve(points, a, shape)],
    ...points
      .filter((p: any) => p[0] > a && p[0] < b)
      .map(([x, y, c = 1]: any) => [(x - a) / (b - a), y, c]),
    [1, curve(points, b, shape), points.find((p: any) => p[0] === b)?.[2] ?? 1],
  ];
}
export function repeatRange(l: Lane, total: number, a: number, b: number) {
  const m = prepareLane(l, total);
  if (m.repeat && !m.repeat.paused) {
    m.repeat.paused = true;
    return;
  }
  if (m.repeat && m.repeat.start === a && m.repeat.size === b - a) {
    m.repeat.paused = false;
    return;
  }
  if (b > a)
    m.repeat = {
      start: a,
      size: b - a,
      points: portion(l.points, a / m.span, b / m.span, l.shape),
      variants: {},
    };
}
export function segment(l: Lane, time: number) {
  const r = l.motion.repeat;
  if (!r || r.paused || time < r.start) return { points: l.points, start: 0, size: l.motion.span };
  const i = Math.floor((time - r.start) / r.size);
  return { points: r.variants[i] || r.points, start: r.start + i * r.size, size: r.size, i };
}
export function copyRange(l: Lane, total: number, a: number, b: number) {
  prepareLane(l, total);
  const s = segment(l, a);
  if (s.i != null) return { size: s.size, points: structuredClone(s.points) };
  return { size: b - a, points: portion(l.points, a / l.motion.span, b / l.motion.span, l.shape) };
}
export function pasteRange(l: Lane, total: number, a: number, copy: any) {
  if (!copy || a >= total) return false;
  const m = prepareLane(l, total),
    s = segment(l, a);
  if (s.i != null) {
    m.repeat.variants[s.i] = structuredClone(copy.points);
    return true;
  }
  const b = a + copy.size;
  if (b > total || (m.repeat && !m.repeat.paused && b > m.repeat.start)) return false;
  // Preserve the curves outside a paste. The source and its copy may
  // have different values on opposite sides of the same boundary.
  const tick = 1 / 240;
  for (const [time, edge] of [
    [a - tick, copy.points[0]],
    [b + tick, copy.points.at(-1)],
  ]) {
    if (time <= 0 || time >= m.span) continue;
    const at = time / m.span,
      prior = curve(l.points, at, l.shape);
    if (Math.abs(prior - edge[1]) > 1e-7 && !l.points.some((p) => Math.abs(p[0] - at) < 1e-7))
      addPoint(l.points, at, prior);
  }
  l.points = l.points.filter((p) => p[0] < a / m.span || p[0] > b / m.span);
  for (const [x, y, c] of copy.points) l.points.push([(a + x * copy.size) / m.span, y, c ?? 1]);
  l.points.sort((x: any, y: any) => x[0] - y[0]);
  return true;
}
export function recordPoint(l: any, total: number, time: number, value: any) {
  const m = prepareLane(l, total),
    s = segment(l, time),
    [low, high] = m.range || [0, 1];
  addPoint(s.points, (time - s.start) / s.size, (value - low) / (high - low));
}
export function checkMotion(m: any) {
  if (m === undefined) return true;
  const range = (x: any, a: any, b: any) => Number.isFinite(x) && x >= a && x <= b;
  if (!m || !range(m.span, 1, 2048)) return false;
  if (
    m.range &&
    (!Array.isArray(m.range) ||
      m.range.length !== 2 ||
      !m.range.every((v: any) => range(v, 0, 1)) ||
      m.range[1] <= m.range[0])
  )
    return false;
  const r = m.repeat;
  if (!r) return true;
  const valid = (ps: any) =>
    Array.isArray(ps) &&
    ps.length >= 2 &&
    ps[0][0] === 0 &&
    ps.at(-1)![0] === 1 &&
    ps.every(
      ([x, y, c = 1], i) =>
        range(x, 0, 1) && range(y, 0, 1) && range(c, 0.1, 8) && (!i || x > ps[i - 1][0])
    );
  return (
    range(r.start, 0, m.span) &&
    range(r.size, 0.2 - 1e-8, m.span - r.start + 1e-8) &&
    valid(r.points) &&
    r.variants &&
    typeof r.variants === "object" &&
    Object.entries(r.variants).every(([k, p]) => /^\d+$/.test(k) && valid(p))
  );
}
