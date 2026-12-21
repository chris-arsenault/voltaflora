// Keep the middle of long runs in the spaces between panels. At a turn,
// each side contributes its own handle length, including very short leads.
export function bend(points: any) {
  const p = points.filter(
    ([x, y]: any, i: number) => !i || x !== points[i - 1][0] || y !== points[i - 1][1]
  );
  const move = ([x, y]: any, [u, v]: any, r: number) => {
    const d = Math.hypot(u - x, v - y);
    const f = Math.min(0.49, r / d);
    return [x + (u - x) * f, y + (v - y) * f];
  };
  // Bow long spans slightly within the channel between controls.
  function span([x, y]: any, [u, v]: any) {
    const distance = Math.hypot(u - x, v - y);
    if (distance < 70) return " L" + [u, v];
    const bow = Math.min(y === v ? 4 : 2, distance / 110);
    const dx = y === v ? 0 : bow,
      dy = y === v ? bow : 0;
    return (
      " C" +
      [x + (u - x) * 0.28 + dx, y + (v - y) * 0.28 + dy] +
      " " +
      [u - (u - x) * 0.28 + dx, v - (v - y) * 0.28 + dy] +
      " " +
      [u, v]
    );
  }
  let prev = p[0];
  let path = "M" + p[0];
  for (let i = 1; i < p.length - 1; i++) {
    const a = move(p[i], p[i - 1], 48),
      b = move(p[i], p[i + 1], 48);
    path += span(prev, a) + " Q" + p[i] + " " + b;
    prev = b;
  }
  return path + span(prev, p.at(-1));
}
export function drape([x, y]: any, [u, v]: any, drop: any) {
  const slack = (drop * 4) / 3;
  return `M${x},${y} C${x},${y + slack} ${u},${v + slack} ${u},${v}`;
}

// The input nearest the panel edge takes the inside curve.
export function fanOut(edges: any, sockets: any) {
  const groups = new Map(),
    order = new Map();
  for (const [src, dest] of edges) {
    if (!sockets.get(src)?.closest("[data-zone=notes]")) continue;
    const end = sockets.get(dest),
      panel = end?.closest("article");
    if (!panel) continue;
    if (!groups.has(panel)) groups.set(panel, []);
    groups.get(panel).push(end);
  }
  for (const group of groups.values()) {
    group.sort((a: any, b: any) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    group.forEach((end: any, i: any) => order.set(end, { i, n: group.length }));
  }
  return order;
}

// Terminals are shorter than the cards beside them and centered in the row.
// Their cables must clear the whole row, so measure its tallest cards instead.
function rowExtent(card: Element) {
  const own = card.getBoundingClientRect();
  let { top, bottom } = own;
  if (!card.matches(".terminal")) return { top, bottom };
  for (const other of card.parentElement?.children ?? []) {
    if (!other.matches("article")) continue;
    const r = other.getBoundingClientRect();
    if (r.top >= own.bottom || r.bottom <= own.top) continue;
    top = Math.min(top, r.top);
    bottom = Math.max(bottom, r.bottom);
  }
  return { top, bottom };
}

export function cablePath(start: any, end: any, box: any, i: number, pointer?: any, fan?: any) {
  const pos = (el: any) => {
    const r = el.querySelector("i").getBoundingClientRect();
    return [r.left - box.left + r.width / 2, r.top - box.top + r.height / 2];
  };
  const a = pos(start),
    [x, y] = a;
  if (!end) return drape(a, [pointer.clientX - box.x, pointer.clientY - box.y], 49);
  const b = pos(end),
    [u, v] = b;
  const bounds = (el: any) => {
    const r = el.getBoundingClientRect(),
      row = rowExtent(el);
    return {
      l: r.left - box.left,
      r: r.right - box.left,
      t: row.top - box.top,
      b: row.bottom - box.top,
    };
  };
  const notes = start.closest("[data-zone=notes]");
  const from = notes ? null : start.closest("article,.channel,.padOut");
  const to = end.closest("article,.channel,.padOut");
  const src = bounds(notes || from),
    dst = bounds(to);
  // Stacked jacks lead out sideways, so a cable never crosses the jack below.
  const thinOut = from?.matches(".narrow,.terminal"),
    thinIn = to.matches(".narrow,.terminal");
  const upOut = !!start.closest(".channelHead"),
    upIn = !!end.closest(".channelHead");
  const pad = to.matches(".padOut");
  const level = 10 + (i % 4) * 4,
    rail = box.width - 4 - (i % 5) * 4.5;
  const leave = upOut ? src.t - level : src.b + level;
  const arrive = upIn ? dst.t - level : dst.b + level;
  if (pad && from === to) return `M${a} C${x + 38},${y} ${u + 38},${v} ${b}`;
  if (!notes && !thinOut && !thinIn && !pad && upOut === upIn && Math.abs(y - v) < 4) {
    const space = upIn ? y - src.t : src.b - y;
    const slack = 7 + Math.min(13, Math.abs(x - u) * 0.034) + (i % 3) * 2;
    return drape(a, b, (upIn ? -1 : 1) * (space + slack));
  }
  const side = dst.l - 5;
  const into = thinIn
    ? [
        [side, arrive],
        [side, v],
      ]
    : [[u, arrive]];
  if (notes) {
    if (fan?.stripe !== undefined) {
      const offset = fan.stripe * 2.7;
      const column = side - 2 - offset,
        track = src.b + 4 + offset,
        bottom = dst.b + 8 + offset;
      if (thinIn) return bend([a, [x, track], [column, track], [column, v], b]);
      return bend([a, [x, track], [column, track], [column, bottom], [u, bottom], b]);
    }
    const track = src.b + 3 + (i % 4) * 4;
    const padBank = !!to.closest(".padGraph");
    const left = thinIn || padBank || u - dst.l <= dst.r - u;
    const rank = fan ? (left ? fan.i : fan.n - 1 - fan.i) : 0;
    const offset = fan?.n > 1 ? rank / (fan.n - 1) : 0;
    const spread = padBank ? Math.min(15, rank * 5) : offset * 4;
    const column = left ? side - spread : dst.r + 5 + spread;
    const bottom = fan?.n > 1 ? dst.b + 8 + offset * 15 : arrive;
    if (thinIn) return bend([a, [x, track], [column, track], [column, v], b]);
    return bend([a, [x, track], [column, track], [column, bottom], [u, bottom], b]);
  }
  const out = thinOut
    ? [
        [src.r + 5, y],
        [src.r + 5, leave],
      ]
    : [[x, leave]];
  if (pad) {
    const entry = dst.l + 7;
    return bend([a, ...out, [entry, leave], [entry, v], b]);
  }
  // A wrapped adjacent row has a shared gutter. Avoid taking the full
  // rack perimeter when a short route along the destination edge is clear.
  if (!upIn && !upOut && from !== to && Math.abs(src.t - dst.t) < 3) {
    const gutter = Math.max(leave, arrive);
    return bend([a, ...out, [out.at(-1)![0], gutter], [into[0][0], gutter], ...into, b]);
  }
  if (
    !upIn &&
    !upOut &&
    from !== to &&
    dst.t >= src.b &&
    dst.t - src.b < 60 &&
    from.parentElement === to.parentElement
  ) {
    const lane = u - dst.l < dst.r - u ? dst.l - 5 : dst.r + 5;
    return bend([a, ...out, [lane, leave], [lane, arrive], ...into, b]);
  }
  const middle =
    Math.abs(leave - arrive) < 3
      ? []
      : [
          [rail, leave],
          [rail, arrive],
        ];
  return bend([a, ...out, ...middle, ...into, b]);
}

export function nearestJack(rack: any, event: any) {
  const x = event.clientX,
    y = event.clientY;
  let hit = document.elementFromPoint(x, y);
  if (hit?.closest(".jack,[data-knob],button,input,select,canvas")) return hit;
  let distance = 21;
  for (const jack of rack.querySelectorAll(".jack.compatible")) {
    const r = jack.querySelector("i").getBoundingClientRect();
    const d = Math.hypot(r.x + r.width / 2 - x, r.y + r.height / 2 - y);
    if (d < distance) {
      distance = d;
      hit = jack;
    }
  }
  return hit;
}

// The bundle is entirely visual. Each stripe keeps its own typed edge,
// hit target and cable-menu index.
export function ribbons(edges: any) {
  const groups = new Map(),
    result = new Map();
  edges.forEach(([src, dst]: any, i: any) => {
    const [bank, signal] = src.split("."),
      [id, input] = dst.split(".");
    if (
      !/^(note|pad\d+|mainHeld|inst[2-4]Held)$/.test(bank) ||
      signal !== input ||
      !["Trigger", "Gate", "Pitch", "Velocity"].includes(signal)
    )
      return;
    const key = bank + "." + id;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(i);
  });
  for (const [key, indices] of groups)
    if (indices.length >= 3) indices.forEach((i: any) => result.set(i, { key, indices }));
  return result;
}
