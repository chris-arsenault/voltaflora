import type { ModuleNode } from "../engine/model";
import { pcm } from "../modules/percussion";
import { clamp } from "../engine/values";
const windows = new WeakMap();
export function windowOf(n: ModuleNode) {
  let v = windows.get(n);
  if (!v || v.sample !== n.sample) {
    v = { sample: n.sample, left: 0, span: 1, index: 0 };
    windows.set(n, v);
  }
  return v;
}
export function zoom(n: ModuleNode, factor: any, anchor = 0.5) {
  const v = windowOf(n),
    length = pcm(n.sample, v.index).left.length;
  const span = clamp(v.span / factor, Math.min(1, 8 / length), 1);
  v.left = clamp(v.left + (v.span - span) * anchor, 0, 1 - span);
  v.span = span;
}
export function trim(n: ModuleNode, key: string, value: number) {
  const length = pcm(n.sample, windowOf(n).index).left.length;
  const pos = Math.round(value * length);
  return key === "Start"
    ? clamp(pos, 0, Math.max(0, Math.round(n.p.End * length) - 1)) / length
    : clamp(pos, Math.min(length, Math.round(n.p.Start * length) + 1), length) / length;
}
const flagX = (pos: any, w: number, top: any) => clamp(top ? pos - 1 : pos - 28, 0, w - 29);
export function pointAt(n: ModuleNode, x: any, y: number, w: number, h: number) {
  const v = windowOf(n);
  if (y >= h - 15) return "overview";
  const a = ((n.p.Start - v.left) * w) / v.span,
    b = ((n.p.End - v.left) * w) / v.span;
  const overFlag = (pos: any, top: any) =>
    pos >= 0 && pos <= w && x >= flagX(pos, w, top) && x <= flagX(pos, w, top) + 29;
  if (y <= 17 && overFlag(a, true)) return "Start";
  if (y >= h - 33 && overFlag(b, false)) return "End";
  const start = a < 0 || a > w ? Infinity : Math.abs(x - a),
    end = b < 0 || b > w ? Infinity : Math.abs(x - b);
  if (start <= 12 && end <= 12) return y < h / 2 ? "Start" : "End";
  if (start <= 12 || end <= 12) return start < end ? "Start" : "End";
  return "pan";
}
const time = (ms: any) => (ms < 1000 ? +ms.toFixed(2) + " ms" : (ms / 1000).toFixed(3) + " s");
export function waveform(
  n: ModuleNode,
  w: number,
  h: number,
  c: any,
  p: any,
  heads: any = [],
  bounds: any = []
) {
  const { left, right, rate } = pcm(n.sample, windowOf(n).index),
    v = windowOf(n),
    len = left.length;
  const x = (t: any) => ((t - v.left) * w) / v.span,
    a = x(p.Start),
    b = x(p.End),
    floor = h - 16,
    mid = floor / 2;
  const tools = c.canvas.closest(".module").querySelector(".waveTools");
  tools.querySelector("output").textContent = +(1 / v.span).toFixed(1) + "×";
  tools.querySelector("span").textContent =
    time((p.Start * len * 1000) / rate) + " – " + time((p.End * len * 1000) / rate);
  c.fillStyle = "#0f1619";
  c.fillRect(0, 0, w, h);
  c.fillStyle = "#1a302f";
  c.fillRect(a, 0, b - a, floor);
  c.fillStyle = "#ffffff0c";
  for (let j = 1; j < 8; j++) c.fillRect(Math.round((j * w) / 8), 0, 1, floor);
  c.fillStyle = "#73968e66";
  c.fillRect(0, mid, w, 1);
  const dx = (len * v.span) / w;
  if (dx < 1) {
    c.lineWidth = 1.4;
    for (const data of left === right ? [left] : [left, right]) {
      c.beginPath();
      for (
        let i = Math.floor(v.left * len);
        i <= Math.min(len - 1, Math.ceil((v.left + v.span) * len));
        i++
      )
        c.lineTo(x(i / len), mid - data[i] * (mid - 6));
      c.strokeStyle = "#516365";
      c.stroke();
      c.save();
      const mask = new Path2D();
      mask.rect(a, 0, b - a, floor);
      c.clip(mask);
      c.strokeStyle = "#8ce3cb";
      c.stroke();
      c.restore();
    }
  } else
    for (let i = 0; i < w; i++) {
      const from = Math.floor(v.left * len + i * dx),
        to = Math.min(len, Math.ceil(v.left * len + (i + 1) * dx));
      let lo = 1,
        hi = -1;
      for (let j = from; j < to; j += Math.max(1, Math.floor(dx / 100))) {
        lo = Math.min(lo, left[j], right[j]);
        hi = Math.max(hi, left[j], right[j]);
      }
      c.fillStyle = i >= a && i < b ? "#8ce3cb" : "#516365";
      c.fillRect(i, mid - hi * (mid - 6), 1, Math.max(1, (hi - lo) * (mid - 6)));
    }
  for (const [px, top] of [
    [a, true],
    [b, false],
  ] as const) {
    if (px < -0.01 || px > w + 0.01) continue;
    const pos = clamp(px, 1, w - 1);
    c.fillStyle = top ? "#a1f1c6" : "#ffbf8b";
    c.fillRect(pos - 1, 0, 2, floor);
    const flag = flagX(pos, w, top);
    c.fillRect(flag, top ? 0 : floor - 16, 29, 16);
    c.fillStyle = "#142220";
    c.font = "bold 10px monospace";
    c.fillText(top ? "IN" : "OUT", flag + (top ? 8 : 5), top ? 11 : floor - 5);
  }
  c.fillStyle = "#354348";
  c.fillRect(0, h - 11, w, 6);
  c.fillStyle = "#89aca6";
  c.fillRect(w * v.left, h - 12, Math.max(2, w * v.span), 8);
  for (const [lo, hi] of bounds) {
    if (Math.abs(lo - p.Start) < 1 / len && Math.abs(hi - p.End) < 1 / len) continue;
    c.fillStyle = "#ffde7c";
    c.fillRect(x(lo), floor - 3, Math.max(1, x(hi) - x(lo)), 2);
  }
  for (const t of heads) {
    c.fillStyle = "#fff6ae";
    c.fillRect(x(t) - 1, 0, 2, floor);
    c.fillRect(w * t - 1, h - 14, 2, 12);
  }
}
