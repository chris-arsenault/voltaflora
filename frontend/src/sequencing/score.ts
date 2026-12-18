// A staff is a second pitch projection of the roll. Time, note identity,
// expression, selection and the pattern bank all stay in the shared editor.
import { beat, count } from "./rhythm";
import { q } from "./music";
import { clamp } from "../engine/values";
import { safe } from "../views/studio";
const naturals = [0, 2, 4, 5, 7, 9, 11];
const names = "CDEFGAB";
const sharpOrder = [3, 0, 4, 1, 5, 2, 6],
  flatOrder = [6, 2, 5, 1, 4, 0, 3];
const modeOffsets: Record<string, number> = {
  Minor: 3,
  "Harmonic minor": 3,
  "Melodic minor": 3,
  Pentatonic: 3,
  Blues: 3,
  "Phrygian dominant": 3,
  Hijaz: 3,
  "Hijaz Rast": 3,
  Bayati: 3,
  Saba: 3,
  Hirajoshi: 3,
  Mixolydian: 7,
  Phrygian: 8,
  "In Sen": 8,
  Lydian: 5,
  Locrian: 1,
  Dorian: 10,
};
const neutralKey = new Set([
  "Chromatic",
  "Quarter-tone",
  "Whole tone",
  "Diminished",
  "Double harmonic",
  "Hijaz Kar",
  "Sikah",
]);
const mod = (a: number, n: number) => ((a % n) + n) % n;
const natural = (d: number) => 12 * Math.floor(d / 7) + naturals[mod(d, 7)];
const letter = (d: number) => names[mod(d, 7)] + (Math.floor(d / 7) - 1);
function centSuffix(p: number, base: number): string {
  const cents = Math.round((p - base) * 100);
  if (!cents) return "";
  return (cents > 0 ? "+" : "−") + Math.abs(cents) + "¢";
}
export function spelling(root: any, scale: any) {
  const fifths = neutralKey.has(scale)
    ? 0
    : [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][(root + (modeOffsets[scale] ?? 0)) % 12];
  const keys = (fifths < 0 ? flatOrder : sharpOrder).slice(0, Math.abs(fifths));
  const alter = (d: any) => (keys.includes(mod(d, 7)) ? Math.sign(fifths) : 0);
  const degree = (p: number) => {
    const base = clamp(Math.round(p), 0, 127);
    const d = Math.floor(base / 12) * 7 + naturals.findLastIndex((v) => v <= base % 12);
    // Prefer the written degree in the key signature, including E-sharp.
    for (const k of [d, d + 1, d - 1]) if (natural(k) + alter(k) === base) return k;
    return d + Number(fifths < 0 && natural(d) !== base);
  };
  const noteName = (p: any) => {
    const base = clamp(Math.round(p), 0, 127);
    const d = degree(base),
      s = letter(d);
    return (
      s[0] +
      (base > natural(d) ? "♯" : base < natural(d) ? "♭" : "") +
      s.slice(1) +
      centSuffix(p, base)
    );
  };
  return { fifths, alter, degree, noteName };
}
const path = (d: any, w = 1, fill = "none") =>
  `<path d="${d}" fill="${fill}" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const line = (x: any, y: any, x2: any, y2: any, w = 1) => path(`M${x} ${y}L${x2} ${y2}`, w);
const dot = (x: any, y: any, r: any) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor"/>`;
const group = (x: any, y: any, content: any, scale = 1) =>
  `<g transform="translate(${x} ${y}) scale(${scale})">${content}</g>`;
const text = (x: any, y: any, v: any, size: number) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="currentColor" text-anchor="middle">${safe(v)}</text>`;
const svg = (width: number, h: any, s: any) =>
  `<svg class="staffArt" width="${width}" height="${h}" aria-hidden="true">${s}</svg>`;
function clefArt(treble: any) {
  if (!treble)
    return (
      path(
        "M-12 -4 C-14 -20 14 -21 9 -2 Q7 10 -13 20 C2 10 5 3 5 -5 C5 -19 -10 -16 -11 -8Z",
        1,
        "currentColor"
      ) +
      dot(-9, -6, 4) +
      dot(15, -6, 2.1) +
      dot(15, 6, 2.1)
    );
  return (
    path(
      "M-5 9 C-19 -2 1 -20 11 -5 C24 17 -16 25 -15 3 C-14 -14 19 -25 4 -47 C-11 -37 4 3 6 24 Q7 40 -4 38 Q-12 37 -9 30",
      1.9
    ) +
    path(
      "M-15 3 C-14 -14 19 -25 4 -47 Q12 -32 -5 -18 Q-17 -8 -15 3 M-5 9 C-19 -2 1 -20 11 -5 C3 -13 -12 -4 -5 9",
      0.9,
      "currentColor"
    ) +
    dot(-6, 31, 3.8)
  );
}
function sign(n: any) {
  if (n === 0) return path("M-2 -10V4l5 -2v-7l-5 2M3 2v8", 1.5);
  if (n === -1) return path("M-2 -11V6 C11 -2 2 -7 -2 0 M-2 5 Q4 0 1 -2", 1.4);
  return path("M-2 -8V10M2 -10V8", 1.1) + path("M-5 -2l10 -3M-5 5l10 -3", 2.4);
}
function rest(d: number) {
  if (d >= 8)
    return `<rect x="-6" y="${d >= 16 ? -6 : -5}" width="12" height="5" fill="currentColor"/>`;
  if (d >= 4) return path("M-4 -12L4 -4L0 0L5 6Q-6 3 0 12Q-9 5 1 3L-4 -2L0 -6Z", 1, "currentColor");
  const flags = d >= 2 ? 1 : d >= 1 ? 2 : 3;
  return (
    path("M4 -7l-6 " + (12 + flags * 3), 1.6) +
    Array.from({ length: flags }, (_, k) =>
      group(-2 * k, 6 * k, dot(-2, -6, 2.4) + path("M-4 -5Q0 0 4 -7", 1.5))
    ).join("")
  );
}
const head = (x: any, y: any, open = false) =>
  `<ellipse cx="${x}" cy="${y}" rx="6.8" ry="4.5" transform="rotate(-21 ${x} ${y})" fill="${open ? "#181e20" : "currentColor"}" stroke="currentColor" stroke-width="${open ? 2.4 : 1.5}"/>`;
const flags = (d: number) => (d >= 4 ? 0 : d >= 2 ? 1 : d >= 1 ? 2 : d >= 0.5 ? 3 : 4);
export function staffLayout({
  g,
  notes,
  start,
  end,
  height,
  width,
  step,
  inset,
  clef,
  acc,
  root,
  scale,
}: any) {
  const { fifths, alter, degree, noteName } = spelling(root, scale);
  const grand = clef === "Grand",
    staves = grand ? ["Treble", "Bass"] : [clef];
  const bar = count(g),
    pulse = beat(g);
  const half = clamp(height / (grand ? 38 : 20), 5, 9);
  const space = half * 2,
    scaleY = half / 6,
    span = grand ? 26 : 8;
  const staff = (d: number) => (grand && d < 35 ? 1 : 0);
  // The lower staff starts on G2 and the upper on E4.
  const base = (i: any) => (staves[i] === "Treble" ? 37 : 25);
  const rel = (d: any) => 8 + 18 * staff(d) + base(staff(d)) - d;
  const positions = notes.map((n: any) => rel(degree(n[1])));
  const top = Math.max((height - span * half) / 2, half * (6 - Math.min(0, ...positions)));
  const h = Math.ceil(Math.max(height, top + half * (Math.max(span, ...positions) + 6)) - 0.001);
  const bottom = (i: number) => top + (8 + 18 * i) * half;
  const yFor = (p: any) => top + rel(degree(p)) * half;
  const xFor = (t: any) => inset + (t - start) * step;
  function degreeAt(y: any) {
    const i = grand && y > top + 13 * half ? 1 : 0;
    const d = base(i) + Math.round((bottom(i) - y) / half);
    return grand ? (i ? Math.min(34, d) : Math.max(35, d)) : d;
  }
  const pitchAt = (y: any) => {
    const d = degreeAt(y);
    return clamp(natural(d) + (acc === "Key" ? alter(d) : Number(acc)), 0, 127);
  };
  const movePitch = (p: any, amount: number) => {
    const d = degree(p),
      to = d + amount;
    return clamp(natural(to) + alter(to) + (p - natural(d) - alter(d)), 0, 127);
  };
  function ledger(p: any, x: number) {
    const y = yFor(p),
      b = bottom(staff(degree(p)));
    let s = "";
    for (let l = b + space; l <= y + 0.001; l += space) s += line(x - 11, l, x + 11, l, 1.2);
    for (let l = b - 5 * space; l >= y - 0.001; l -= space) s += line(x - 11, l, x + 11, l, 1.2);
    return s;
  }
  const leftWidth = 106 + Math.max(0, Math.abs(fifths) - 3) * 9;
  let header = "",
    lines = "";
  for (const [i, name] of staves.entries()) {
    const b = bottom(i),
      treble = name === "Treble";
    for (let j = 0; j < 5; j++) {
      const y = Math.round(b - j * space) + 0.5;
      lines += line(0, y, width, y);
      header += line(0, y, leftWidth, y, 0.7);
    }
    const offsets = fifths < 0 ? [4, 1, 5, 2, 6, 3, 7] : [8, 5, 9, 6, 3, 7, 4];
    let signs = "";
    for (let j = 0; j < Math.abs(fifths); j++)
      signs += group(
        46 + j * 9,
        b - (offsets[j] - (treble ? 0 : 2)) * half,
        sign(Math.sign(fifths)),
        0.83
      );
    header += `<g class="staffInk">${group(23, b - (treble ? 2 : 6) * half, clefArt(treble), Math.min(1.13, scaleY))}${signs}${text(leftWidth - 16, b - 2.45 * half, g.meter[0], 2.8 * half)}${text(leftWidth - 16, b - 0.4 * half, g.meter[1], 2.8 * half)}</g>`;
  }
  for (let t = start + bar; t < end; t += bar)
    lines += line(xFor(t) - inset, top, xFor(t) - inset, top + span * half, 1.6);
  const art = svg(width, h, lines),
    signature = svg(leftWidth, h, header);
  function ghost(p: any, t: any) {
    const midiPitch = clamp(Math.round(p), 0, 127);
    const x = xFor(t),
      y = yFor(midiPitch);
    const n = midiPitch - natural(degree(midiPitch));
    return svg(
      width,
      h,
      ledger(midiPitch, x) +
        head(x, y) +
        line(x + 6, y, x + 6, y - 30, 1.7) +
        (n !== alter(degree(midiPitch)) ? group(x - 15, y, sign(n)) : "")
    );
  }
  function rests(list: any) {
    let out = "";
    function gap(a: number, z: any) {
      const whole = a % bar === 0 && z - a === bar;
      if (whole) {
        out += group(xFor(a + bar / 2) - inset / 2, 0, rest(16), scaleY);
        return;
      }
      for (const d of [16, 8, 4, 2, 1, 0.5, 0.25]) {
        while (z - a >= d - 0.001) {
          if (d * step >= 15)
            out += group(
              xFor(a + d / 2) - Math.min(inset / 2, d * step * 0.35),
              0,
              rest(d),
              scaleY
            );
          a += d;
        }
      }
    }
    let all = "";
    for (let i = 0; i < staves.length; i++) {
      out = "";
      const ns = list
        .filter((n: any) => staff(degree(n[1])) === i)
        .sort((a: any, b: any) => a[0] - b[0]);
      let next = start;
      for (let t = start; t < end; t += bar) {
        const limit = t + bar;
        for (const [time, , len] of ns) {
          if (time < t || time >= limit) continue;
          if (time > next) gap(next, time);
          next = Math.max(next, time + len);
        }
        if (next < limit) {
          gap(next, limit);
          next = limit;
        }
      }
      all += group(0, bottom(i) - 2 * space, out);
    }
    return '<g class="staffRests">' + all + "</g>";
  }
  function render(list: any, ids: any, colors: any, picked: any) {
    const voice = (n: any) => n[4].voice || 1;
    const ordered = list.slice().sort((a: any, b: any) => a[0] - b[0] || a[1] - b[1]);
    const byId = new Map(list.map((n: any) => [n[4].id, n]));
    const onset = new Map(),
      previous = new Map(),
      accidentals = new Map(),
      signs = new Map();
    const voices = new Set(list.map(voice)),
      directions = new Map();
    const beatKey = (n: any) => staff(degree(n[1])) + "/" + Math.floor(n[0] / pulse);
    const key = (t: any, n: any) => q(t) + "/" + voice(n) + "/" + staff(degree(n[1]));
    for (const n of ordered) {
      const [t, p, d] = n,
        midiPitch = clamp(Math.round(p), 0, 127),
        degreeId = degree(midiPitch),
        k = Math.floor(t / bar) + "/" + degreeId;
      const accidental = midiPitch - natural(degreeId);
      if ((accidentals.get(k) ?? alter(degreeId)) !== accidental) signs.set(n, accidental);
      accidentals.set(k, accidental);
      onset.set(key(t, n), n);
      previous.set(key(t + d, n), n);
      if (flags(d)) {
        const key = beatKey(n);
        directions.set(key, (directions.get(key) || 0) + degreeId - base(staff(degreeId)) - 4);
      }
    }
    const nodes = list.map((n: any, j: any) => {
      const [t, p, d, v, m] = n,
        deg = degree(p),
        i = staff(deg),
        x = xFor(t),
        y = yFor(p),
        b = bottom(i);
      const active = ids.has(m.id),
        col = active ? picked : colors[voice(n) - 1] || colors[0];
      const high = flags(d) ? directions.get(beatKey(n)) >= 0 : deg >= base(i) + 4;
      const direction = voices.size > 1 ? (voice(n) % 2 ? 1 : -1) : high ? -1 : 1;
      const sx = x + direction * 6,
        sy = y - direction * half * 5;
      const linked = m.to ? byId.get(m.to) : onset.get(key(t + d, n));
      const sameBeat = (a: any) =>
        a && Math.floor(a[0] / pulse) === Math.floor(t / pulse) && a[0] !== t && flags(a[2]);
      const prev = previous.get(key(t, n)),
        next = onset.get(key(t + d, n));
      let s = ledger(p, x);
      if (active) {
        const stop = Math.min(width - 4, x + d * step);
        s += `<circle cx="${x}" cy="${y}" r="12" fill="currentColor" opacity=".16"/>`;
        if (stop - x > 18)
          s += `<g class="staffLength">${line(x + 9, y, stop - 1, y, 2)}<path data-resize="right" d="M${stop - 2} ${y - 5}v10" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></g>`;
      }
      if (signs.has(n)) s += group(x - 15, y, sign(signs.get(n)), 0.93);
      if (d < 16) s += line(sx, y, sx, sy, 1.75);
      for (let f = 0; f < flags(d); f++) {
        const y1 = sy + direction * f * 5;
        if (sameBeat(next) && flags(next[2]) > f) {
          s += line(sx, y1, xFor(next[0]) + direction * 6, yFor(next[1]) + y1 - y, 3.5);
        } else if (!(sameBeat(prev) && flags(prev[2]) > f)) {
          s += path(
            `M${sx} ${y1}q11 ${direction * 6} 8 ${direction * 13}q0 ${-direction * 5} -8 ${-direction * 8}Z`,
            0.7,
            "currentColor"
          );
        }
      }
      s += head(x, y, d >= 8);
      if ([12, 6, 3, 1.5, 0.75].includes(d)) s += dot(x + 12, y - (deg % 2 ? half : 0), 1.9);
      if (!Number.isInteger(d * 2) && Math.abs(d * 3 - Math.round(d * 3)) < 0.01)
        s += text(x, sy - 7 * direction, "3", 11);
      if (m.accent)
        s += path(`M${x - 6} ${y - 17 * direction}l12 ${4 * direction}l-12 ${4 * direction}`, 1.9);
      if (m.staccato) s += dot(x, y + direction * 12, 2.1);
      if (m.dynamic) s += `<g class="staffDynamic">${text(x, b + half * 4.6, m.dynamic, 16)}</g>`;
      if ((m.slur || m.tie) && linked) {
        const x2 = xFor(linked[0]),
          y2 = yFor(linked[1]),
          off = direction * (m.staccato ? 17 : 9);
        s += path(
          `M${x + 3} ${y + off}Q${(x + x2) / 2} ${(y + y2) / 2 + off * 3} ${x2 - 3} ${y2 + off}`,
          1.7
        );
      }
      const title = noteName(p) + " · velocity " + Math.round(v * 127);
      return `<g data-midi="${j}" class="staffNote${active ? " picked" : ""}" style="--tone:${col}">${s}<ellipse class="staffHit" role="button" aria-label="${title}" aria-pressed="${active}" cx="${x}" cy="${y}" rx="10" ry="7"/><title>${title}</title></g>`;
    });
    return `<svg class="staffArt" width="${width}" height="${h}">${rests(list)}${nodes.join("")}</svg>`;
  }
  return {
    height: h,
    top,
    leftWidth,
    signature,
    art,
    yFor,
    xFor,
    degreeAt,
    pitchAt,
    movePitch,
    render,
    ghost,
    noteName,
  };
}
