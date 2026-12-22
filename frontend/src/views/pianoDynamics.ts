import type { Note } from "../engine/model";
import { clamp } from "../engine/values";
import {
  classifyDynamicsShape,
  dynamicsEndLevel,
  dynamicsPinsOf,
  hasDynamicsContour,
  noteVelocityAt,
} from "../sequencing/dynamics";
export { applyDynDrag, formatDynSummary, type DynDragContext } from "../sequencing/dynamics";

export const DYN_PAD_Y = 8;

export function dynLevelToY(level: number, laneH: number): number {
  const usable = Math.max(12, laneH - DYN_PAD_Y * 2);
  return DYN_PAD_Y + usable * (1 - clamp(level, 0, 1));
}

export function dynYToLevel(y: number, laneH: number): number {
  const usable = Math.max(12, laneH - DYN_PAD_Y * 2);
  return clamp(1 - (y - DYN_PAD_Y) / usable, 0.02, 1);
}

function diamondPoints(cx: number, cy: number, r: number): string {
  return `${cx.toFixed(1)},${(cy - r).toFixed(1)} ${(cx + r).toFixed(1)},${cy.toFixed(1)} ${cx.toFixed(1)},${(cy + r).toFixed(1)} ${(cx - r).toFixed(1)},${cy.toFixed(1)}`;
}

function dynHitCircle(
  kind: string,
  idx: number,
  cx: number,
  cy: number,
  cls: string,
  title: string,
  extra = ""
): string {
  return (
    `<circle class="prDynHit ${cls}" data-dyn="${kind}" data-note-idx="${idx}"${extra} ` +
    `cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10"><title>${title}</title></circle>`
  );
}

function ribbonSpan(
  t: number,
  d: number,
  start: number,
  end: number,
  step: number
): [number, number] {
  const x0 = (t - start) * step + 4;
  const rawW = Math.min(end - t, d) * step;
  const w = Math.max(14, rawW - 11);
  return [x0, w];
}

function sampleCurvePoints(n: Note, x0: number, w: number, laneH: number): Array<[number, number]> {
  const [, , , v, m] = n;
  const steps = Math.max(12, Math.min(36, Math.round(w / 5)));
  const pts: Array<[number, number]> = [];
  for (let s = 0; s <= steps; s++) {
    const u = s / steps;
    pts.push([x0 + u * w, dynLevelToY(noteVelocityAt(v, m, u), laneH)]);
  }
  return pts;
}

function standardStemMarkup(
  idx: number,
  n: Note,
  col: string,
  picked: boolean,
  stemX: number,
  endX: number,
  h: number
): string {
  const y0 = dynLevelToY(n[3], h);
  const accY = Math.max(10, y0 - 13);
  const canPull = endX - stemX >= 14;
  const pullX = Math.min(endX, stemX + 18);
  const cls = ["prDynNote", "onset", n[4]?.accent && "accent", picked && "picked"]
    .filter(Boolean)
    .join(" ");
  const pullCue = canPull
    ? `<line class="prStemHorizon" x1="${stemX.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${endX.toFixed(1)}" y2="${y0.toFixed(1)}"/>` +
      `<polygon class="prStemPullArrow" points="${(pullX - 3).toFixed(1)},${(y0 - 4).toFixed(1)} ${(pullX + 4).toFixed(1)},${y0.toFixed(1)} ${(pullX - 3).toFixed(1)},${(y0 + 4).toFixed(1)}"/>` +
      dynHitCircle(
        "pull",
        idx,
        pullX,
        y0,
        "ew",
        "Drag right + up/down to shape Crescendo (<) or Decrescendo (>)"
      )
    : "";
  const ax = stemX;
  const ay = accY - 3;
  return (
    `<g class="${cls}" data-stem="${idx}" data-dyn-idx="${idx}" style="--tone:${col}">` +
    `<line class="prDynStemBar" x1="${stemX.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${stemX.toFixed(1)}" y2="${h.toFixed(1)}"/>` +
    `<circle class="prStemHead" cx="${stemX.toFixed(1)}" cy="${y0.toFixed(1)}" r="4.5"/>` +
    `<g class="prStemCues">` +
    pullCue +
    `<path class="prStemAccentMark" d="M${(ax - 3.5).toFixed(1)},${(ay - 3).toFixed(1)} L${(ax + 3.5).toFixed(1)},${ay.toFixed(1)} L${(ax - 3.5).toFixed(1)},${(ay + 3).toFixed(1)}"/>` +
    dynHitCircle(
      "accent",
      idx,
      ax,
      ay,
      "ns",
      "Accent: click to toggle · drag up/right to shape punch & decay"
    ) +
    `</g>` +
    dynHitCircle(
      "stem",
      idx,
      stemX,
      y0,
      "ns",
      "Drag up/down for onset velocity · drag right to shape crescendo/decrescendo"
    ) +
    "</g>"
  );
}

function shapedPinsMarkup(idx: number, n: Note, x0: number, w: number, h: number): string {
  const startY = dynLevelToY(n[3], h);
  const endY = dynLevelToY(dynamicsEndLevel(n), h);
  const pins = dynamicsPinsOf(n);
  const interior = pins.filter(([u]) => u < 0.96);
  let midMarkup = "";
  if (interior.length) {
    midMarkup = pins
      .map(([u, lvl], pinIdx) => {
        if (u >= 0.96) return "";
        const px = x0 + u * w;
        const py = dynLevelToY(lvl, h);
        return (
          `<polygon class="prDynPin mid" points="${diamondPoints(px, py, 4.6)}"/>` +
          dynHitCircle(
            "pin",
            idx,
            px,
            py,
            "move",
            "Drag to shape swell / dip / accent knee · right-click to remove",
            ` data-pin-idx="${pinIdx}"`
          )
        );
      })
      .join("");
  } else if (w >= 26) {
    const midX = x0 + w * 0.5;
    const midY = dynLevelToY(noteVelocityAt(n[3], n[4], 0.5), h);
    midMarkup =
      `<polygon class="prDynPin mid ghost" points="${diamondPoints(midX, midY, 4.2)}"/>` +
      dynHitCircle(
        "bend",
        idx,
        midX,
        midY,
        "move",
        "Drag up/down to bend curve into a Swell (‹›) or Dip"
      );
  }
  const endX = x0 + w;
  return (
    `<g class="prDynPins">` +
    `<circle class="prDynPin start" cx="${x0.toFixed(1)}" cy="${startY.toFixed(1)}" r="4.2"/>` +
    dynHitCircle("start", idx, x0, startY, "ns", "Start level · right-click to reset to onset") +
    midMarkup +
    `<circle class="prDynPin end" cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="4.2"/>` +
    dynHitCircle(
      "end",
      idx,
      endX,
      endY,
      "move",
      "End level: drag up/down · drag back left or right-click to reset to onset"
    ) +
    "</g>"
  );
}

function shapedRibbonMarkup(
  idx: number,
  n: Note,
  col: string,
  picked: boolean,
  start: number,
  end: number,
  step: number,
  h: number
): string {
  const [t, , d, v, m = {}] = n;
  const [x0, w] = ribbonSpan(t, d, start, end, step);
  const pts = sampleCurvePoints(n, x0, w, h);
  const first = pts[0];
  const last = pts[pts.length - 1];
  const lineD = pts
    .map(([x, y], k) => `${k === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
    .join(" ");
  const fillD = `${lineD} L${last[0].toFixed(1)},${h.toFixed(1)} L${first[0].toFixed(1)},${h.toFixed(1)} Z`;
  const shapeInfo = classifyDynamicsShape(v, dynamicsPinsOf(n), Boolean(m.accent));
  const badge =
    shapeInfo.badge && w >= 22
      ? `<text class="prDynBadge" x="${(x0 + 5).toFixed(1)}" y="${(h - 5).toFixed(1)}">${shapeInfo.badge}</text>`
      : "";
  const cls = ["prDynNote", "shaped", m.accent && "accent", picked && "picked"]
    .filter(Boolean)
    .join(" ");
  return (
    `<g class="${cls}" data-stem="${idx}" data-dyn-idx="${idx}" style="--tone:${col}">` +
    `<path class="prDynFill" data-dyn="body" data-note-idx="${idx}" d="${fillD}"/>` +
    `<line class="prDynStemBar" x1="${first[0].toFixed(1)}" y1="${first[1].toFixed(1)}" x2="${first[0].toFixed(1)}" y2="${h.toFixed(1)}"/>` +
    `<path class="prDynCurve" d="${lineD}"/>` +
    badge +
    shapedPinsMarkup(idx, n, x0, w, h) +
    "</g>"
  );
}

function noteVoiceColor(
  m: Record<string, unknown>,
  picked: boolean,
  colors: readonly string[]
): string {
  if (picked) return "#ffd186";
  return colors[(Number(m.voice) || 1) - 1] || colors[0];
}

function renderDynNote(
  i: number,
  n: Note,
  col: string,
  picked: boolean,
  offIdx: number,
  stack: number,
  start: number,
  end: number,
  step: number,
  sheetW: number,
  h: number
): string {
  const [t, , d, , m = {}] = n;
  if (hasDynamicsContour(m)) {
    return shapedRibbonMarkup(i, n, col, picked, start, end, step, h);
  }
  const spread = Math.max(4, Math.min(10, (Math.min(end - t, d) * step - 12) / Math.max(1, stack)));
  const stemX = Math.min(sheetW - 6, (t - start) * step + 6 + offIdx * spread);
  const endX = Math.max(stemX, (Math.min(end, t + d) - start) * step - 7);
  return standardStemMarkup(i, n, col, picked, stemX, endX, h);
}

export function dynamicsLaneSvg(
  list: Note[],
  selectedIds: Set<string>,
  colors: readonly string[],
  start: number,
  end: number,
  step: number,
  sheetW: number,
  laneH: number
): string {
  const h = Math.max(44, Math.round(laneH));
  const stacks = new Map<number, number>();
  for (const n of list) stacks.set(n[0], (stacks.get(n[0]) || 0) + 1);
  const seen = new Map<number, number>();
  const groups: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const n = list[i];
    const m = n[4] || {};
    const picked = selectedIds.has(String(m.id ?? ""));
    const col = noteVoiceColor(m, picked, colors);
    const offIdx = seen.get(n[0]) || 0;
    seen.set(n[0], offIdx + 1);
    groups.push(
      renderDynNote(i, n, col, picked, offIdx, stacks.get(n[0]) || 1, start, end, step, sheetW, h)
    );
  }
  return `<svg class="prDynSvg" width="${sheetW}" height="${h}" viewBox="0 0 ${sheetW} ${h}" aria-hidden="true">${groups.join("")}</svg>`;
}

function rampDirGlyph(y0: number, y1: number): string {
  if (y1 < y0 - 4) return "<";
  return y1 > y0 + 4 ? ">" : "—";
}

export function phraseRampSvg(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  sheetW: number,
  laneH: number
): string {
  const h = Math.max(44, Math.round(laneH));
  const mx = (x0 + x1) * 0.5;
  const my = Math.max(14, Math.min(y0, y1) - 6);
  const dir = rampDirGlyph(y0, y1);
  return (
    `<svg class="prDynRampSvg" width="${sheetW}" height="${h}" viewBox="0 0 ${sheetW} ${h}" aria-hidden="true">` +
    `<line class="prDynRampLine" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>` +
    `<circle class="prDynRampDot" cx="${x0.toFixed(1)}" cy="${y0.toFixed(1)}" r="4"/>` +
    `<circle class="prDynRampDot" cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="4"/>` +
    `<text class="prDynRampGlyph" x="${mx.toFixed(1)}" y="${my.toFixed(1)}">${dir}</text>` +
    "</svg>"
  );
}
