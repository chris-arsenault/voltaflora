import type { Session } from "../engine/model";
import { clamp } from "../engine/values";
import {
  CIRCLE_CX,
  CIRCLE_CY,
  CLOCK_RADIUS,
  polarPoint,
  polygonPointsAttr,
  type Point,
} from "./drumCircleGeom";
import { circleRingBadgeHelp } from "./drumHints";
import { safe } from "./studio";

export interface PolyVisualState {
  steer?: { angle: number; depth: number };
  accentTicks?: readonly number[];
}

export interface TransientAccentHud {
  lane: number;
  ticks: number[];
  tag: string;
  expiresAt: number;
}

let transientHud: TransientAccentHud | null = null;
let hudTimer: ReturnType<typeof setTimeout> | null = null;

export function setTransientAccentHud(
  lane: number,
  ticks: number[],
  tag: string,
  onClear?: () => void
): void {
  transientHud = { lane, ticks, tag, expiresAt: Date.now() + 1200 };
  if (hudTimer) clearTimeout(hudTimer);
  hudTimer = setTimeout(() => {
    if (transientHud && Date.now() >= transientHud.expiresAt) {
      transientHud = null;
      onClear?.();
    }
  }, 1250);
}

export function activeTransientAccentHud(lane: number): TransientAccentHud | null {
  if (!transientHud || transientHud.lane !== lane) return null;
  if (Date.now() > transientHud.expiresAt) {
    transientHud = null;
    return null;
  }
  return transientHud;
}

export function clearTransientAccentHud(): void {
  transientHud = null;
  if (hudTimer) {
    clearTimeout(hudTimer);
    hudTimer = null;
  }
}

const KNOWN_BADGES: Record<string, string> = {
  kick: "K",
  "bass drum": "BD",
  snare: "Sn",
  "closed hat": "CH",
  "open hat": "OH",
  "low tom": "LT",
  "mid tom": "MT",
  "high tom": "HT",
  clap: "Cp",
  handclap: "Cp",
  rim: "Rm",
  "rim click": "Rm",
  trigger: "Tr",
};

export function shortPadBadge(name: string): string {
  const clean = name.trim();
  const known = KNOWN_BADGES[clean.toLowerCase()];
  if (known) return known;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return clean.slice(0, 2) || "P";
}

export function ringBadgeSvg(
  laneIdx: number,
  radius: number,
  padName: string,
  selected: boolean
): string {
  // Angle -101.25 deg sits cleanly halfway between beat 1 (-90 deg) and the last 16th (-112.5 deg).
  const angle = -Math.PI / 2 - (11.25 * Math.PI) / 180;
  const p = polarPoint(radius, angle);
  const code = shortPadBadge(padName);
  const w = code.length > 1 ? 22 : 17;
  const cls = `dcRingBadge${selected ? " selected" : ""}`;
  return (
    `<g class="${cls}" data-cselect="${laneIdx}" transform="translate(${p.x.toFixed(1)} ${p.y.toFixed(1)})" ${circleRingBadgeHelp(padName, selected)}>` +
    `<rect class="dcRingBadgeBg" x="${(-w / 2).toFixed(1)}" y="-7.5" width="${w}" height="15" rx="7.5"/>` +
    `<text class="dcRingBadgeTxt" y="3.2">${safe(code)}</text>` +
    `</g>`
  );
}

/** Subtle radial steering ray + depth glow while dragging the Euclidean accent polygon. */
export function tiltFieldSvg(visual: PolyVisualState | undefined, padColor: string): string {
  const steer = visual?.steer;
  if (!steer) return "";
  const rPos = 48 + clamp(steer.depth, 0, 1) * (CLOCK_RADIUS - 62);
  const glowR = 30 + steer.depth * 52;
  const p0 = polarPoint(46, steer.angle);
  const p1 = polarPoint(rPos, steer.angle);
  return (
    `<g class="dcMagnetLayer" style="--pad:${padColor}" aria-hidden="true">` +
    `<circle class="dcMagGlow" cx="${p1.x.toFixed(1)}" cy="${p1.y.toFixed(1)}" r="${glowR.toFixed(1)}"/>` +
    `<line class="dcMagRay primary" x1="${p0.x.toFixed(1)}" y1="${p0.y.toFixed(1)}" x2="${p1.x.toFixed(1)}" y2="${p1.y.toFixed(1)}"/>` +
    `<circle class="dcMagSymDot" cx="${p1.x.toFixed(1)}" cy="${p1.y.toFixed(1)}" r="4.5"/>` +
    `</g>`
  );
}

export function accentSubPolygonSvg(pts: readonly Point[], padColor: string): string {
  if (pts.length < 2) return "";
  if (pts.length === 2) {
    return `<line class="dcAccChord" style="--pad:${padColor}" x1="${pts[0].x.toFixed(1)}" y1="${pts[0].y.toFixed(1)}" x2="${pts[1].x.toFixed(1)}" y2="${pts[1].y.toFixed(1)}"/>`;
  }
  return `<polygon class="dcAccChord" style="--pad:${padColor}" points="${polygonPointsAttr(pts)}"/>`;
}

export function clockDialSvg(g: Session): string {
  const beats = g.meter?.[0] ?? 4;
  const parts: string[] = [
    `<circle class="dcClockRing" cx="${CIRCLE_CX}" cy="${CIRCLE_CY}" r="${CLOCK_RADIUS}"/>`,
  ];
  for (let b = 0; b < beats; b++) {
    const angle = (b / beats) * Math.PI * 2 - Math.PI / 2;
    const i = polarPoint(52, angle),
      o = polarPoint(CLOCK_RADIUS - 4, angle),
      l = polarPoint(CLOCK_RADIUS + 15, angle);
    const down = b === 0 ? " down" : "";
    parts.push(
      `<line class="dcSpoke${down}" x1="${i.x.toFixed(1)}" y1="${i.y.toFixed(1)}" x2="${o.x.toFixed(1)}" y2="${o.y.toFixed(1)}"/>`,
      `<text class="dcBeatNum${down}" x="${l.x.toFixed(1)}" y="${l.y.toFixed(1)}">${b + 1}</text>`
    );
  }
  return `<g class="dcClock" aria-hidden="true">${parts.join("")}</g>`;
}

export function ringSelectTrackSvg(laneIdx: number, radius: number, padName: string): string {
  return `<circle class="dcRingHit" data-cselect="${laneIdx}" cx="${CIRCLE_CX}" cy="${CIRCLE_CY}" r="${radius.toFixed(1)}"><title>Select ${safe(padName)}</title></circle>`;
}

function hoveredLaneFor(target: Element | null): number | null {
  if (!target) return null;
  const ringEl = target.closest("[data-cselect],[data-cedge],[data-cring]") as HTMLElement | null;
  if (ringEl) {
    const raw = ringEl.dataset.cselect ?? ringEl.dataset.cedge ?? ringEl.dataset.cring;
    return raw !== undefined ? Number(raw) : null;
  }
  const padEl = target.closest(".dcPadRow[data-lane]") as HTMLElement | null;
  return padEl?.dataset.lane !== undefined ? Number(padEl.dataset.lane) : null;
}

export function bindCircleHoverSync(panel: HTMLElement): void {
  const apply = (lane: number | null) => {
    for (const el of panel.querySelectorAll<Element>(".dcPadRow.hovering,.dcRing.hovering")) {
      el.classList.remove("hovering");
    }
    if (lane === null || Number.isNaN(lane)) return;
    panel.querySelector(`.dcPadRow[data-lane="${lane}"]`)?.classList.add("hovering");
    panel.querySelector(`.dcRing[data-cring="${lane}"]`)?.classList.add("hovering");
  };
  panel.onpointerover = (e: PointerEvent) => apply(hoveredLaneFor(e.target as Element | null));
  panel.onpointerleave = () => apply(null);
}
