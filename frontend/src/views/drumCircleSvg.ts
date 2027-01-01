import type { Session } from "../engine/model";
import { clamp } from "../engine/values";
import { beat, count, divisions } from "../sequencing/rhythm";
import { drumLane, drumNumber, rowSpan } from "../sequencing/drumPatterns";
import { inferEuclidean } from "../sequencing/euclidean";
import { ringMaxIndent, velocityPinchRadius } from "../sequencing/euclideanDynamics";
import {
  accentSubPolygonSvg,
  activeTransientAccentHud,
  clockDialSvg,
  ringBadgeSvg,
  ringSelectTrackSvg,
  tiltFieldSvg,
  type PolyVisualState,
} from "./drumCircleOverlays";
import {
  CIRCLE_CX,
  CIRCLE_CY,
  CIRCLE_SIZE,
  CLOCK_RADIUS,
  edgeMidpoint,
  midArcTick,
  nudgedAngle,
  polarPoint,
  polygonPointsAttr,
  ringRadius,
  tickPoint,
  tickToAngle,
  vertexRadius,
  visiblePadRange,
  type Point,
} from "./drumCircleGeom";
import { parseStepVisuals, stepTileHelpAttr, strikeProfile, type ParsedStep } from "./drumSculpt";
import {
  circlePolyInteriorHelp,
  circleVelGripHelp,
  rimEveryHelp,
  rimFlamHelp,
  rimNudgeHelp,
  rimRatchetHelp,
} from "./drumHints";
import type { DrumLaneCopy } from "./drumSculptMath";
import { safe } from "./studio";

export type { PolyVisualState };

export interface CircleRenderOpts {
  g: Session;
  bar: number;
  selectedLane: number;
  selectedTick: number;
  colors: readonly string[];
  padLabel: (lane: number) => string;
  overrideLane?: { lane: number; data: DrumLaneCopy };
  hubTag?: string;
  polyVisual?: PolyVisualState;
}

function laneDataFor(opts: CircleRenderOpts, laneIdx: number): DrumLaneCopy {
  if (opts.overrideLane && opts.overrideLane.lane === laneIdx) return opts.overrideLane.data;
  const num = drumNumber(opts.g, opts.bar);
  const src = drumLane(opts.g, num, laneIdx);
  return src ? { hits: src.hits, steps: src.steps } : { hits: [], steps: {} };
}

function ringTicksSvg(
  laneIdx: number,
  radius: number,
  lenTicks: number,
  stepTicks: number,
  beatTicks: number,
  hitSet: ReadonlySet<number>,
  interactive: boolean
): string {
  const steps = Math.max(1, Math.round(lenTicks / stepTicks));
  const out: string[] = [];
  for (let s = 0; s < steps; s++) {
    const t = Math.round(s * stepTicks);
    if (t >= lenTicks) continue;
    const p = tickPoint(t, lenTicks, radius);
    const down = t % beatTicks === 0;
    const on = hitSet.has(t);
    const r = down ? 3.1 : 2.1;
    out.push(
      `<circle class="dcTick${down ? " down" : ""}${on ? " filled" : ""}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${r}"/>`
    );
    if (interactive && !on) {
      out.push(
        `<circle class="dcTickHit" data-ctick="${t}" data-lane="${laneIdx}" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="9"><title>Click to add hit</title></circle>`
      );
    }
  }
  return out.join("");
}

function polygonEdgesSvg(
  laneIdx: number,
  hits: readonly number[],
  pts: readonly Point[],
  lenTicks: number,
  stepTicks: number,
  selected: boolean
): string {
  if (pts.length < 2) return "";
  const edgeCount = pts.length === 2 ? 1 : pts.length;
  const edges: string[] = [];
  const mids: string[] = [];
  for (let i = 0; i < edgeCount; i++) {
    const next = (i + 1) % pts.length;
    const a = pts[i];
    const b = pts[next];
    const coords = `x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}"`;
    edges.push(`<line class="dcEdge" ${coords}/>`);
    const edgeTitle = selected
      ? "Drag edge in/out for velocity · Right-drag to rotate"
      : "Click to select this polygon";
    edges.push(
      `<line class="dcEdgeHit${selected ? "" : " selectOnly"}" data-cedge="${laneIdx}" data-ta="${hits[i]}" data-tb="${hits[next]}" ${coords}><title>${edgeTitle}</title></line>`
    );
    if (selected) {
      const m = edgeMidpoint(a, b);
      const midTick = midArcTick(hits[i], hits[next], lenTicks, stepTicks);
      mids.push(
        `<g class="dcMid" data-cmid="${midTick}" data-lane="${laneIdx}" transform="translate(${m.x.toFixed(1)} ${m.y.toFixed(1)})">` +
          `<circle class="dcMidHit" r="10"/><circle class="dcMidDot" r="4.5"/>` +
          `<text class="dcMidPlus" y="3">+</text></g>`
      );
    }
  }
  return edges.join("") + mids.join("");
}

function ratchetBurstSvg(
  radius: number,
  angle: number,
  v: ParsedStep,
  lenTicks: number,
  stepTicks: number
): string {
  if (v.rep <= 1) return "";
  const bars = strikeProfile(v.rep, v.roll);
  const arcSpan = Math.min(0.32, (stepTicks / Math.max(1, lenTicks)) * Math.PI * 1.5);
  return bars
    .map((b) => {
      const a = angle + (b.x - 0.1) * arcSpan;
      const p0 = polarPoint(radius + 4, a);
      const p1 = polarPoint(radius + 5 + b.h * 11, a);
      return `<line class="dcBurst${b.rise ? " rise" : ""}" x1="${p0.x.toFixed(1)}" y1="${p0.y.toFixed(1)}" x2="${p1.x.toFixed(1)}" y2="${p1.y.toFixed(1)}"/>`;
    })
    .join("");
}

function flamBeadSvg(radius: number, angle: number, flam: number): string {
  if (flam <= 0) return "";
  const offset = 0.055 + flam * 0.032;
  const p = polarPoint(radius, angle - offset);
  return `<circle class="dcFlamBead" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(2.3 + flam * 0.45).toFixed(1)}"/>`;
}

function haloGripSvg(
  kind: string,
  label: string,
  active: boolean,
  p: Point,
  helpAttr: string,
  laneIdx: number,
  tick: number
): string {
  const cls = `dcHaloGrip ${kind}${active ? " active" : ""}`;
  return (
    `<g class="${cls}" data-dsculpt="${kind}" data-lane="${laneIdx}" data-tick="${tick}" transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})" ${helpAttr}>` +
    `<circle class="dcHaloBg" r="9.5"/><text class="dcHaloTxt" y="3.5">${label}</text></g>`
  );
}

function vertexHaloSvg(
  radius: number,
  angle: number,
  v: ParsedStep,
  laneIdx: number,
  tick: number
): string {
  const rOut = radius + 24;
  const spread = clamp(24 / Math.max(60, radius), 0.12, 0.36);
  const pVel = polarPoint(rOut + 2, angle);
  const pRat = polarPoint(rOut - 2, angle - spread * 0.95);
  const pEv = polarPoint(rOut - 2, angle + spread * 0.95);
  const pFlam = polarPoint(radius + 2, angle - spread * 1.25);
  const pNudge = polarPoint(radius + 2, angle + spread * 1.25);
  return (
    `<g class="dcHalo">` +
    haloGripSvg("vel", "v", v.vel < 120, pVel, circleVelGripHelp(v.vel), laneIdx, tick) +
    haloGripSvg("ratchet", "×", v.rep > 1, pRat, rimRatchetHelp(v.rep, v.roll), laneIdx, tick) +
    haloGripSvg("every", ":", Boolean(v.every), pEv, rimEveryHelp(v.every), laneIdx, tick) +
    haloGripSvg("flam", "fl", v.flam > 0, pFlam, rimFlamHelp(v.flam), laneIdx, tick) +
    haloGripSvg("nudge", "|", v.shift !== 0, pNudge, rimNudgeHelp(v.shift), laneIdx, tick) +
    `</g>`
  );
}

interface VertexArgs {
  laneIdx: number;
  tick: number;
  stepNum: number;
  padName: string;
  radius: number;
  pinchR: number;
  lenTicks: number;
  stepTicks: number;
  selected: boolean;
  chosen: boolean;
  lock: Record<string, unknown> | undefined;
}

function pinchTetherSvg(radius: number, pinchR: number, angle: number, ghost: boolean): string {
  if (Math.abs(pinchR - radius) < 2) return "";
  const a = polarPoint(radius, angle),
    b = polarPoint(pinchR, angle);
  return `<line class="dcPinchTether${ghost ? " ghost" : ""}" x1="${a.x.toFixed(1)}" y1="${a.y.toFixed(1)}" x2="${b.x.toFixed(1)}" y2="${b.y.toFixed(1)}"/>`;
}

function vertexSvg(a: VertexArgs): string {
  const v = parseStepVisuals(a.lock);
  const baseAngle = tickToAngle(a.tick, a.lenTicks);
  const angle = nudgedAngle(a.tick, v.shift, a.lenTicks, a.stepTicks);
  const p = polarPoint(a.pinchR, angle);
  const dotR = vertexRadius(v.vel, a.selected);
  const alpha = v.chance < 100 ? (0.35 + (v.chance / 100) * 0.65).toFixed(2) : "1";
  const accented = v.vel >= 118;
  const isGhost = v.vel <= 68;
  const ghostMark = v.shift
    ? `<line class="dcNudgeGhost" x1="${polarPoint(a.radius - 5, baseAngle).x.toFixed(1)}" y1="${polarPoint(a.radius - 5, baseAngle).y.toFixed(1)}" x2="${polarPoint(a.radius + 5, baseAngle).x.toFixed(1)}" y2="${polarPoint(a.radius + 5, baseAngle).y.toFixed(1)}"/>`
    : "";
  const everyBadge = v.every
    ? `<text class="dcEveryLbl" x="${polarPoint(a.pinchR - 13, angle).x.toFixed(1)}" y="${(polarPoint(a.pinchR - 13, angle).y + 3).toFixed(1)}">${safe(v.every)}</text>`
    : "";
  const accentRing = accented
    ? `<circle class="dcAccentRing" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${(dotR + 3).toFixed(1)}"/>`
    : "";
  const tipAttr = stepTileHelpAttr(a.padName, a.stepNum, true, a.lock);
  const halo = a.selected && a.chosen ? vertexHaloSvg(a.pinchR, angle, v, a.laneIdx, a.tick) : "";
  const vertCls = `dcVert${a.chosen ? " chosen" : ""}${accented ? " accented" : ""}${isGhost ? " ghost" : ""}`;
  return (
    ghostMark +
    pinchTetherSvg(a.radius, a.pinchR, angle, isGhost) +
    flamBeadSvg(a.pinchR, angle, v.flam) +
    ratchetBurstSvg(a.pinchR, angle, v, a.lenTicks, a.stepTicks) +
    `<g class="${vertCls}" data-cvert="${a.tick}" data-lane="${a.laneIdx}" data-index="${a.stepNum}"${tipAttr}>` +
    accentRing +
    `<circle class="dcDot" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${dotR.toFixed(1)}" fill-opacity="${alpha}"/>` +
    `<circle class="dcVertHit" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="12"/>` +
    `</g>` +
    everyBadge +
    halo
  );
}

interface BuiltRing {
  fillSvg: string;
  ringSvg: string;
  badgeSvg: string;
}

function polyFillSvg(
  pts: readonly Point[],
  laneIdx: number,
  padName: string,
  padColor: string,
  selected: boolean,
  silent: boolean
): string {
  if (pts.length < 3) return "";
  const cls = `dcPolyFill${selected ? " interactive" : ""}${silent ? " silent" : ""}`;
  const attrs = selected ? ` data-cpoly="${laneIdx}" ${circlePolyInteriorHelp(padName)}` : "";
  return `<polygon class="${cls}" style="--pad:${padColor}" points="${polygonPointsAttr(pts)}"${attrs}/>`;
}

function accentPointsFor(
  opts: CircleRenderOpts,
  laneIdx: number,
  selected: boolean,
  hitSet: ReadonlySet<number>,
  pinchFor: (t: number) => { r: number; angle: number }
): Point[] {
  if (!selected) return [];
  const ticks = opts.polyVisual?.accentTicks ?? activeTransientAccentHud(laneIdx)?.ticks;
  if (!ticks?.length) return [];
  return ticks
    .filter((t) => hitSet.has(t))
    .map((t) => {
      const { r, angle } = pinchFor(t);
      return polarPoint(r, angle);
    });
}

function buildRing(
  opts: CircleRenderOpts,
  laneIdx: number,
  ringIdx: number,
  ringCount: number,
  solo: boolean
): BuiltRing {
  const row = opts.g.drums[laneIdx];
  const data = laneDataFor(opts, laneIdx);
  const lenTicks = rowSpan(row, count(opts.g)) * 6;
  const stepTicks = divisions[row.division] ?? 6;
  const beatTicks = beat(opts.g) * 6;
  const radius = ringRadius(ringIdx, ringCount);
  const maxIndent = ringMaxIndent(ringCount);
  const selected = laneIdx === opts.selectedLane;
  const silent = Boolean(row.muted || (solo && !row.solo));
  const inCycle = data.hits.filter((t) => t >= 0 && t < lenTicks).sort((a, b) => a - b);
  const hitSet = new Set(inCycle);
  const pinchFor = (t: number) => {
    const v = parseStepVisuals(data.steps?.[t]);
    return {
      r: velocityPinchRadius(radius, v.vel, maxIndent),
      angle: nudgedAngle(t, v.shift, lenTicks, stepTicks),
    };
  };
  const pts = inCycle.map((t) => {
    const { r, angle } = pinchFor(t);
    return polarPoint(r, angle);
  });
  const padName = opts.padLabel(laneIdx);
  const padColor = opts.colors[row.sound] ?? "#ff9b78";
  const fillSvg = polyFillSvg(pts, laneIdx, padName, padColor, selected, silent);
  const accPts = accentPointsFor(opts, laneIdx, selected, hitSet, pinchFor);
  const verts = inCycle
    .map((t) =>
      vertexSvg({
        laneIdx,
        tick: t,
        stepNum: Math.round(t / stepTicks) + 1,
        padName,
        radius,
        pinchR: pinchFor(t).r,
        lenTicks,
        stepTicks,
        selected,
        chosen: selected && t === opts.selectedTick,
        lock: data.steps?.[t],
      })
    )
    .join("");
  const cls = `dcRing${selected ? " selected" : ""}${silent ? " silent" : ""}`;
  const selectTrack = selected ? "" : ringSelectTrackSvg(laneIdx, radius, padName);
  const ringSvg =
    `<g class="${cls}" data-cring="${laneIdx}" data-radius="${radius.toFixed(1)}" style="--pad:${padColor}">` +
    `<circle class="dcRingTrack" cx="${CIRCLE_CX}" cy="${CIRCLE_CY}" r="${radius.toFixed(1)}"/>` +
    selectTrack +
    ringTicksSvg(laneIdx, radius, lenTicks, stepTicks, beatTicks, hitSet, selected) +
    polygonEdgesSvg(laneIdx, inCycle, pts, lenTicks, stepTicks, selected) +
    accentSubPolygonSvg(accPts, padColor) +
    verts +
    `</g>`;
  const badgeSvg =
    `<g style="--pad:${padColor}">` + ringBadgeSvg(laneIdx, radius, padName, selected) + `</g>`;
  return { fillSvg, ringSvg, badgeSvg };
}

function centerHubSvg(opts: CircleRenderOpts): string {
  const row = opts.g.drums[opts.selectedLane];
  const data = laneDataFor(opts, opts.selectedLane);
  const lenTicks = rowSpan(row, count(opts.g)) * 6;
  const info = inferEuclidean(data.hits, lenTicks, divisions[row.division] ?? 6);
  const rotTag = info.exact ? "+" + info.rotation : "poly";
  const hud = activeTransientAccentHud(opts.selectedLane);
  const sub = opts.hubTag || hud?.tag || `${info.pulses}/${info.steps} · ${rotTag}`;
  const padColor = opts.colors[row.sound] ?? "#ff9b78";
  return (
    `<g class="dcHub" style="--pad:${padColor}" aria-hidden="true">` +
    `<circle class="dcHubBg" cx="${CIRCLE_CX}" cy="${CIRCLE_CY}" r="45"/>` +
    `<text class="dcHubName" x="${CIRCLE_CX}" y="${CIRCLE_CY - 8}">${safe(opts.padLabel(opts.selectedLane))}</text>` +
    `<text class="dcHubStat" x="${CIRCLE_CX}" y="${CIRCLE_CY + 10}">${safe(sub)}</text>` +
    `<text class="dcHubDiv" x="${CIRCLE_CX}" y="${CIRCLE_CY + 25}">${safe(row.division)}</text>` +
    `</g>`
  );
}

function ringRenderOrder(start: number, end: number, selectedLane: number): number[] {
  const order = Array.from({ length: end - start }, (_, k) => start + k).filter(
    (i) => i !== selectedLane
  );
  if (selectedLane >= start && selectedLane < end) order.push(selectedLane);
  return order;
}

export function circleStageSvg(opts: CircleRenderOpts): string {
  const [start, end] = visiblePadRange(opts.g.drums.length, opts.selectedLane);
  const ringCount = end - start;
  const solo = opts.g.drums.some((r) => r.solo);
  const built = ringRenderOrder(start, end, opts.selectedLane).map((laneIdx) =>
    buildRing(opts, laneIdx, laneIdx - start, ringCount, solo)
  );
  const selColor = opts.colors[opts.g.drums[opts.selectedLane]?.sound ?? 0] ?? "#ff9b78";
  const playhead =
    `<g class="dcPlayhead" hidden aria-hidden="true">` +
    `<line class="dcPlayLine" x1="${CIRCLE_CX}" y1="${CIRCLE_CY - 46}" x2="${CIRCLE_CX}" y2="${CIRCLE_CY - CLOCK_RADIUS}"/>` +
    `<circle class="dcPlayBead" cx="${CIRCLE_CX}" cy="${CIRCLE_CY - CLOCK_RADIUS}" r="5.5"/>` +
    `</g>`;
  return (
    `<svg class="dcSvg" viewBox="0 0 ${CIRCLE_SIZE} ${CIRCLE_SIZE}" role="img" aria-label="Circular Euclidean drum sequencer">` +
    clockDialSvg(opts.g) +
    `<g class="dcPolyLayer">${built.map((b) => b.fillSvg).join("")}</g>` +
    tiltFieldSvg(opts.polyVisual, selColor) +
    built.map((b) => b.ringSvg).join("") +
    `<g class="dcBadgeLayer">${built.map((b) => b.badgeSvg).join("")}</g>` +
    centerHubSvg(opts) +
    playhead +
    `</svg>`
  );
}
