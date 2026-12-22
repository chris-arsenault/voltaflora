import { clamp } from "../engine/values";
import type { RollShape } from "../sequencing/music";

export const ROLL_ORDER: readonly RollShape[] = ["fade", "bounce", "even", "build", "rush", "rise"];

export const EVERY_CYCLE: readonly string[] = [
  "",
  "1:2",
  "2:2",
  "1:4",
  "2:4",
  "3:4",
  "4:4",
  "1:3",
  "2:3",
  "3:3",
];

export interface StrikeBar {
  x: number;
  h: number;
  rise: boolean;
}

function strikePos(i: number, n: number, shape: string): number {
  const frac = n <= 1 ? 0.5 : i / (n - 1);
  if (shape === "rush") return 0.08 + Math.pow(frac, 1.55) * 0.84;
  if (shape === "bounce") return 0.08 + (1 - Math.pow(1 - frac, 1.55)) * 0.84;
  return 0.08 + frac * 0.84;
}

function strikeHeight(i: number, n: number, shape: string): number {
  const frac = n <= 1 ? 1 : i / (n - 1);
  if (shape === "build" || shape === "rush") return 0.3 + frac * 0.7;
  if (shape === "rise") return 0.36 + frac * 0.64;
  if (shape === "fade" || shape === "bounce") return 1 - frac * 0.72;
  return 0.86;
}

export function strikeProfile(count: number, shape = "even"): StrikeBar[] {
  const n = clamp(Math.round(count), 1, 8);
  const out: StrikeBar[] = [];
  for (let i = 0; i < n; i++) {
    out.push({
      x: strikePos(i, n, shape),
      h: strikeHeight(i, n, shape),
      rise: shape === "rise",
    });
  }
  return out;
}

function miniBarsHtml(count: number, shape: string, cls: string): string {
  const bars = strikeProfile(count, shape);
  const wPct = Math.max(6, Math.min(18, Math.round(74 / Math.max(2, bars.length))));
  const items = bars
    .map(
      (b) =>
        `<span class="dmStrikeBar${b.rise ? " rise" : ""}" style="left:${(b.x * 100).toFixed(1)}%;height:${Math.round(b.h * 100)}%;width:${wPct}%"></span>`
    )
    .join("");
  return `<span class="${cls}" data-roll="${shape}">${items}</span>`;
}

function stepHoverZones(flam: number, rep: number, shift: number): string {
  const rTitle =
    rep > 1
      ? `Ratchet ×${rep}: drag ↕ count · ↔ roll shape · right-click clear`
      : "Ratchet / Roll: drag ↑ for strikes · ↔ for roll shape";
  const fTitle =
    flam > 0
      ? "Flam: click to cycle Tight/Med/Loose · drag ← spacing · right-click clear"
      : "Flam: click or drag ← to add grace note";
  const sign = shift > 0 ? "+" : "";
  const nTitle =
    shift !== 0
      ? `Nudge ${sign}${shift} ticks: drag ↔ timing · right-click reset`
      : "Nudge: drag ↔ for micro-timing";
  return (
    `<span class="dmZone dmZoneTop" data-dsculpt="ratchet" title="${rTitle}"></span>` +
    `<span class="dmZone dmZoneLeft" data-dsculpt="flam" title="${fTitle}"></span>` +
    `<span class="dmZone dmZoneBot" data-dsculpt="nudge" title="${nTitle}"></span>`
  );
}

interface ParsedStep {
  rep: number;
  roll: string;
  flam: number;
  shift: number;
  chance: number;
  every: string;
}

function parseStepVisuals(s: Record<string, unknown>): ParsedStep {
  const chance = typeof s.chance === "number" ? clamp(Math.round(s.chance), 0, 100) : 100;
  return {
    rep: Number(s.repeat ?? 1),
    roll: String(s.roll ?? "even"),
    flam: clamp(Math.round(Number(s.flam ?? 0)), 0, 3),
    shift: clamp(Math.round(Number(s.shift ?? 0)), -240, 240),
    chance,
    every: s.every ? String(s.every) : "",
  };
}

export function stepTileMarkup(on: boolean, s: Record<string, unknown> = {}): string {
  if (!on) return "<i></i>";
  const v = parseStepVisuals(s);
  const nudgePx = v.shift ? ((v.shift / 240) * 6).toFixed(1) : "0";
  const chanceAlpha = v.chance < 100 ? (0.35 + (v.chance / 100) * 0.65).toFixed(2) : "1";
  const inner = v.rep > 1 ? miniBarsHtml(v.rep, v.roll, "dmStrikes") : "";
  const badge = v.every ? `<span class="dmEveryTag">${v.every}</span>` : "";
  const chanceDot = v.chance < 100 ? `<em title="Chance ${v.chance}%"></em>` : "";
  const flamPip =
    v.flam > 0 ? `<span class="dmFlamPip" data-flam="${v.flam}" aria-hidden="true"></span>` : "";
  const nudgeTick = v.shift ? `<span class="dmNudgeMark" aria-hidden="true"></span>` : "";
  return (
    nudgeTick +
    flamPip +
    `<i style="--nudge:${nudgePx}px;--chance:${chanceAlpha}">${inner}${badge}${chanceDot}</i>` +
    stepHoverZones(v.flam, v.rep, v.shift)
  );
}

function velocityStemHtml(s: Record<string, unknown>): string {
  const vel = clamp(Number(s.vel ?? 1), 1 / 127, 1);
  const h = Math.max(4, Math.round(vel * 88));
  return `<span class="dmVelStick" style="height:${h}%"></span><span class="dmVelDot" style="bottom:${h}%"></span>`;
}

function ratchetChartHtml(s: Record<string, unknown>): string {
  const rep = clamp(Math.round(Number(s.repeat ?? 1)), 1, 8);
  const roll = String(s.roll ?? "even");
  if (rep <= 1) return `<i style="height:14%;bottom:0%"></i>`;
  const hPct = Math.round((rep / 8) * 92);
  return (
    `<div class="dmChartCluster" style="height:${hPct}%">` +
    miniBarsHtml(rep, roll, "dmChartStrikes") +
    `</div><span class="dmChartMeta">×${rep}</span>`
  );
}

function chanceChartHtml(s: Record<string, unknown>, tick: number): string {
  const chance = typeof s.chance === "number" ? clamp(Math.round(s.chance), 0, 100) : 100;
  const every = s.every ? String(s.every) : "";
  const chipCls = every ? "dmEveryChip active" : "dmEveryChip";
  const chipText = every || "All";
  return (
    `<i style="height:${Math.max(4, Math.round(chance * 0.72))}%;bottom:22%"></i>` +
    `<span class="${chipCls}" data-dsculpt="every" data-tick="${tick}" title="Every Nth bar: click to cycle · right-click reset">${chipText}</span>`
  );
}

function nudgeChartHtml(s: Record<string, unknown>): string {
  const shift = clamp(Math.round(Number(s.shift ?? 0)), -240, 240);
  const h = Math.abs(shift) / 4.8;
  const bottom = 50 - (shift < 0 ? h : 0);
  return `<i style="height:${Math.max(3, h)}%;bottom:${bottom}%"></i>`;
}

export function expressionStemMarkup(
  axis: string,
  on: boolean,
  s: Record<string, unknown> = {},
  tick = 0
): string {
  if (!on) return "<i></i>";
  if (axis === "Velocity") return velocityStemHtml(s);
  if (axis === "Ratchets") return ratchetChartHtml(s);
  if (axis === "Chance") return chanceChartHtml(s, tick);
  return nudgeChartHtml(s);
}

export function humanizeBadgeMarkup(laneIndex: number, human: number): string {
  const pct = clamp(Math.round(human || 0), 0, 100);
  const cls = pct > 0 ? "dmHuman active" : "dmHuman";
  const text = pct > 0 ? `~${pct}` : "~";
  return (
    `<button type="button" class="${cls}" data-dsculpt="human" data-lane="${laneIndex}" ` +
    `title="Humanize ${pct}%: drag ↕/↔ to adjust · double-click or right-click to reset" ` +
    `aria-label="Humanize ${pct}%">${text}</button>`
  );
}

export function sculptStepRatchet(
  hit: Record<string, unknown>,
  initRepeat: number,
  initRoll: string,
  dy: number,
  dx: number
): { repeat: number; roll: RollShape } {
  const baseRep = clamp(Math.round(initRepeat || 1), 1, 8);
  const nextRep = clamp(Math.round(baseRep - dy / 18), 1, 8);
  const baseIdx = Math.max(0, ROLL_ORDER.indexOf(initRoll as RollShape));
  const rollIdx = clamp(Math.round(baseIdx + dx / 26), 0, ROLL_ORDER.length - 1);
  const nextRoll = ROLL_ORDER[rollIdx];
  if (nextRep <= 1) {
    delete hit.repeat;
    delete hit.roll;
    return { repeat: 1, roll: "even" };
  }
  hit.repeat = nextRep;
  if (nextRoll === "even") delete hit.roll;
  else hit.roll = nextRoll;
  return { repeat: nextRep, roll: nextRoll };
}

export function cycleStepFlam(hit: Record<string, unknown>): number {
  const next = (clamp(Math.round(Number(hit.flam ?? 0)), 0, 3) + 1) % 4;
  if (next === 0) delete hit.flam;
  else hit.flam = next;
  return next;
}

export function sculptStepFlam(hit: Record<string, unknown>, dx: number): number {
  // Dragging left pulls the grace note further out (1=Tight, 2=Med, 3=Loose)
  const pull = -dx;
  let lvl = 0;
  if (pull >= 40) lvl = 3;
  else if (pull >= 22) lvl = 2;
  else if (pull >= 8) lvl = 1;
  if (lvl === 0) delete hit.flam;
  else hit.flam = lvl;
  return lvl;
}

export function sculptStepNudge(
  hit: Record<string, unknown>,
  initShift: number,
  dx: number
): number {
  const raw = clamp(Math.round((initShift || 0) + dx * 3.5), -240, 240);
  const snapped = Math.abs(raw) <= 8 ? 0 : raw;
  if (snapped === 0) delete hit.shift;
  else hit.shift = snapped;
  return snapped;
}

export function cycleStepEvery(hit: Record<string, unknown>, reverse = false): string {
  const cur = String(hit.every ?? "");
  const idx = EVERY_CYCLE.indexOf(cur);
  const base = idx < 0 ? 0 : idx;
  const step = reverse ? -1 : 1;
  const next = EVERY_CYCLE[(base + step + EVERY_CYCLE.length) % EVERY_CYCLE.length];
  if (!next) delete hit.every;
  else hit.every = next;
  return next;
}

export function sculptPadHumanize(initHuman: number, dy: number, dx: number): number {
  const delta = Math.round((-dy + dx * 0.6) / 1.4);
  return clamp(Math.round((initHuman || 0) + delta), 0, 100);
}

const FLAM_NAMES = ["Off", "Tight", "Med", "Loose"];

function formatShiftTag(shift: number): string {
  if (!shift) return "";
  return (shift > 0 ? "+" : "") + shift + "t";
}

function activeEffectsTags(lock: Record<string, unknown>): string[] {
  const v = parseStepVisuals(lock);
  const tags: string[] = [];
  if (v.rep > 1) tags.push(`×${v.rep}${v.roll !== "even" ? " " + v.roll : ""}`);
  if (v.flam > 0) tags.push(`flam ${FLAM_NAMES[v.flam]}`);
  if (v.every) tags.push(v.every);
  if (v.chance < 100) tags.push(`${v.chance}%`);
  const st = formatShiftTag(v.shift);
  if (st) tags.push(st);
  return tags;
}

export function formatStepReadout(
  stepNumber: number,
  active: boolean,
  lock: Record<string, unknown> = {},
  axis = "Velocity"
): string {
  const head = "Step " + String(stepNumber).padStart(2, "0");
  if (!active) return head + " · —";
  const vel = Math.round(clamp(Number(lock.vel ?? 1), 0, 1) * 127);
  const tags = activeEffectsTags(lock);
  if (axis === "Velocity")
    return `${head} · Vel ${vel}${tags.length ? " · " + tags.join(" · ") : ""}`;
  return `${head} · ${tags.length ? tags.join(" · ") : "Vel " + vel}`;
}

const CLEAR_KEYS: Record<string, readonly string[]> = {
  ratchet: ["repeat", "roll"],
  flam: ["flam"],
  nudge: ["shift"],
  every: ["every"],
};

export function clearDrumSculptField(hit: Record<string, unknown>, kind: string): boolean {
  const keys = CLEAR_KEYS[kind];
  if (!keys) return false;
  let cleared = false;
  for (const k of keys) {
    if (hit[k] !== undefined) {
      delete hit[k];
      cleared = true;
    }
  }
  return cleared;
}
