import { help } from "../components/hints";
import { clamp } from "../engine/values";
import type { RollShape } from "../sequencing/music";
import {
  FLAM_NAMES,
  ROLL_LABELS,
  describeEvery,
  everyChipHelp,
  humanizeControlHelp,
  humanizeTagHelp,
  markButtonHelp,
  rimEveryHelp,
  rimFlamHelp,
  rimNudgeHelp,
  rimRatchetHelp,
  signedTicks,
  stemAccentHelp,
} from "./drumHints";
import { ROLL_ORDER } from "./drumSculptMath";

export { FLAM_NAMES, ROLL_LABELS };
export {
  EVERY_CYCLE,
  ROLL_ORDER,
  clearDrumField,
  cycleStepEvery,
  cycleStepFlam,
  cycleStepRoll,
  sculptPadHumanize,
  sculptStepFlam,
  sculptStepNudge,
  sculptStepRatchet,
  toggleStepAccent,
  toggleStepRatchet,
} from "./drumSculptMath";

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

export interface ParsedStep {
  vel: number;
  rep: number;
  roll: RollShape;
  flam: number;
  shift: number;
  chance: number;
  every: string;
}

export function parseStepVisuals(s: Record<string, unknown> = {}): ParsedStep {
  const rawRoll = String(s.roll ?? "even") as RollShape;
  const roll: RollShape = ROLL_ORDER.includes(rawRoll) ? rawRoll : "even";
  const chance = typeof s.chance === "number" ? clamp(Math.round(s.chance), 0, 100) : 100;
  return {
    vel: Math.round(clamp(Number(s.vel ?? 1), 1 / 127, 1) * 127),
    rep: clamp(Math.round(Number(s.repeat ?? 1)), 1, 8),
    roll,
    flam: clamp(Math.round(Number(s.flam ?? 0)), 0, 3),
    shift: clamp(Math.round(Number(s.shift ?? 0)), -240, 240),
    chance,
    every: s.every ? String(s.every) : "",
  };
}

export function stepTileHelpData(
  padName: string,
  stepNum: number,
  on: boolean,
  s: Record<string, unknown> = {}
): Record<string, unknown> | null {
  if (!on) return null;
  const v = parseStepVisuals(s);
  const fields: Array<[string, string]> = [["Velocity", String(v.vel)]];
  if (v.rep > 1) fields.push(["Ratchets", `×${v.rep} ${ROLL_LABELS[v.roll]}`]);
  if (v.flam > 0) fields.push(["Flam", FLAM_NAMES[v.flam]]);
  if (v.shift !== 0) {
    const dir = v.shift > 0 ? "late" : "early";
    fields.push(["Timing", `${signedTicks(v.shift)} ticks (${dir})`]);
  }
  if (v.chance < 100) fields.push(["Chance", `${v.chance}%`]);
  if (v.every) fields.push(["Every", `${v.every} (${describeEvery(v.every)})`]);
  return {
    title: `${padName} · Step ${String(stepNum).padStart(2, "0")}`,
    tag: fields.length > 1 ? "Sculpted" : "Hit",
    fields,
    gestures: [
      ["Outer rim (× · fl · : · |)", "Sculpt Ratchet/Roll, Flam, Every & Nudge directly"],
      ["Click body · Shift + click", "Select step · Erase hit"],
      ["Right-drag ↕", "Fine-adjust expression lane value"],
    ],
  };
}

export function stepTileHelpAttr(
  padName: string,
  stepNum: number,
  on: boolean,
  s: Record<string, unknown> = {}
): string {
  const data = stepTileHelpData(padName, stepNum, on, s);
  return data ? " " + help(data) : "";
}

function rimGripsMarkup(v: ParsedStep): string {
  const tickLeft = clamp(50 + (v.shift / 240) * 34, 16, 84).toFixed(1);
  const ratCls = `dmRimGlyph ratchet${v.rep > 1 ? " active" : ""}`;
  const evCls = `dmRimGlyph every${v.every ? " active" : ""}`;
  const flCls = `dmRimGlyph flam${v.flam > 0 ? " active" : ""}`;
  const tickCls = `dmGateTick${v.shift !== 0 ? " shifted" : ""}`;
  return (
    `<span class="dmNoteGrip">` +
    `<span class="${ratCls}" data-dsculpt="ratchet" ${rimRatchetHelp(v.rep, v.roll)}>×</span>` +
    `<span class="${evCls}" data-dsculpt="every" ${rimEveryHelp(v.every)}>:</span>` +
    `<span class="${flCls}" data-dsculpt="flam" ${rimFlamHelp(v.flam)}>fl</span>` +
    `<span class="${tickCls}" data-dsculpt="nudge" style="left:${tickLeft}%" ${rimNudgeHelp(v.shift)}></span>` +
    `</span>`
  );
}

function livePinsMarkup(v: ParsedStep): string {
  if (v.rep <= 1 && v.flam <= 0) return "";
  const crest =
    v.rep > 1
      ? `<span class="dmPin dmCrestPin" data-dsculpt="ratchet" ${rimRatchetHelp(v.rep, v.roll)}></span>`
      : "";
  const flamPin =
    v.flam > 0
      ? `<span class="dmPin dmOnsetPin" data-flam="${v.flam}" data-dsculpt="flam" ${rimFlamHelp(v.flam)}></span>`
      : "";
  return `<span class="dmWavePins">${crest}${flamPin}</span>`;
}

export function stepTileMarkup(on: boolean, s: Record<string, unknown> = {}): string {
  if (!on) return "<i></i>";
  const v = parseStepVisuals(s);
  const nudgePx = v.shift ? ((v.shift / 240) * 6).toFixed(1) : "0";
  const chanceAlpha = v.chance < 100 ? (0.35 + (v.chance / 100) * 0.65).toFixed(2) : "1";
  const inner = v.rep > 1 ? miniBarsHtml(v.rep, v.roll, "dmStrikes") : "";
  const badge = v.every ? `<span class="dmEveryTag">${v.every}</span>` : "";
  const chanceDot = v.chance < 100 ? `<em></em>` : "";
  const flamPip =
    v.flam > 0 ? `<span class="dmFlamPip" data-flam="${v.flam}" aria-hidden="true"></span>` : "";
  const nudgeTick = v.shift ? `<span class="dmNudgeMark" aria-hidden="true"></span>` : "";
  return (
    nudgeTick +
    flamPip +
    `<i style="--nudge:${nudgePx}px;--chance:${chanceAlpha}">${inner}${badge}${chanceDot}</i>` +
    livePinsMarkup(v) +
    rimGripsMarkup(v)
  );
}

function velocityStemHtml(s: Record<string, unknown>, tick: number): string {
  const vel = clamp(Number(s.vel ?? 1), 1 / 127, 1);
  const h = Math.round(6 + vel * 76);
  const accBottom = Math.min(89, h + 11);
  const accented = Math.round(vel * 127) >= 122;
  const accCls = `dmStemAccent${accented ? " active" : ""}`;
  return (
    `<span class="dmVelStick" style="height:${h}%"></span>` +
    `<span class="dmVelDot" style="bottom:${h}%"></span>` +
    `<span class="${accCls}" data-dsculpt="accent" data-tick="${tick}" style="bottom:${accBottom}%" ${stemAccentHelp(accented)}>›</span>`
  );
}

function ratchetChartHtml(s: Record<string, unknown>): string {
  const v = parseStepVisuals(s);
  if (v.rep <= 1) return `<i style="height:14%;bottom:0%"></i>`;
  const hPct = Math.round((v.rep / 8) * 86);
  const meta = v.roll !== "even" ? `×${v.rep} ${ROLL_LABELS[v.roll]}` : `×${v.rep}`;
  return (
    `<div class="dmChartCluster" style="height:${hPct}%">` +
    miniBarsHtml(v.rep, v.roll, "dmChartStrikes") +
    `</div><span class="dmChartMeta">${meta}</span>`
  );
}

function chanceChartHtml(s: Record<string, unknown>): string {
  const v = parseStepVisuals(s);
  const tag = v.chance < 100 ? `<span class="dmChartMeta">${v.chance}%</span>` : "";
  return `<i style="height:${Math.max(4, v.chance)}%;bottom:0%"></i>${tag}`;
}

function nudgeChartHtml(s: Record<string, unknown>): string {
  const v = parseStepVisuals(s);
  const h = Math.abs(v.shift) / 4.8;
  const bottom = 50 - (v.shift < 0 ? h : 0);
  const flamMark = v.flam > 0 ? `<span class="dmTimingFlam"></span>` : "";
  const tag = v.shift ? `<span class="dmChartMeta">${signedTicks(v.shift)}</span>` : "";
  return `${flamMark}<i style="height:${Math.max(3, h)}%;bottom:${bottom}%"></i>${tag}`;
}

export function expressionStemMarkup(
  axis: string,
  on: boolean,
  s: Record<string, unknown> = {},
  tick = 0
): string {
  if (!on) return "<i></i>";
  if (axis === "Velocity") return velocityStemHtml(s, tick);
  if (axis === "Ratchets") return ratchetChartHtml(s);
  if (axis === "Chance") return chanceChartHtml(s);
  return nudgeChartHtml(s);
}

export function everySubLaneMarkup(
  ticksList: readonly number[],
  len: number,
  total: number,
  hits: ReadonlySet<number>,
  steps: Record<string, Record<string, unknown>> | undefined,
  chosenTick: number
): string {
  return ticksList
    .map((t, j) => {
      const end = ticksList[j + 1] ?? len;
      const left = ((t / total) * 100).toFixed(4);
      const width = (((end - t) / total) * 100).toFixed(4);
      const on = hits.has(t);
      const every = on && steps?.[t]?.every ? String(steps[t].every) : "";
      const chosen = t === chosenTick ? " chosen" : "";
      if (!on) return `<span class="dmEverySlot" style="left:${left}%;width:${width}%"></span>`;
      const cls = `dmEveryBtn${every ? " active" : ""}${chosen}`;
      const label = every || "All";
      return `<button type="button" class="${cls}" data-every-tick="${t}" style="left:${left}%;width:${width}%" ${everyChipHelp(j + 1, every)}>${label}</button>`;
    })
    .join("");
}

function markButton(
  kind: "accent" | "flam" | "ratchet" | "roll" | "every",
  label: string,
  on: boolean,
  disabled: boolean,
  tag: string,
  v: ParsedStep
): string {
  const dis = disabled ? " disabled" : "";
  const tip = markButtonHelp(kind, tag, v.roll, v.flam, v.every);
  return `<button type="button" data-dmark="${kind}" aria-pressed="${on}"${dis} ${tip}>${label}</button>`;
}

function markLabel(base: string, active: boolean, detail: string): string {
  return active ? `${base} ${detail}` : base;
}

export function drumMarksMarkup(active: boolean, lock: Record<string, unknown> = {}): string {
  const v = parseStepVisuals(lock);
  const flOn = active && v.flam > 0;
  const ratOn = active && v.rep > 1;
  const rollOn = ratOn && v.roll !== "even";
  const evOn = active && Boolean(v.every);
  const accOn = active && v.vel >= 122;
  const ratTag = ratOn ? `×${v.rep}` : "Off";
  const items = [
    markButton("accent", "Accent", accOn, !active, accOn ? "Vel 127" : `Vel ${v.vel}`, v),
    markButton(
      "flam",
      markLabel("Flam", flOn, `· ${FLAM_NAMES[v.flam]}`),
      flOn,
      !active,
      FLAM_NAMES[v.flam],
      v
    ),
    markButton("ratchet", markLabel("Ratchet", ratOn, `×${v.rep}`), ratOn, !active, ratTag, v),
    markButton(
      "roll",
      markLabel("Roll", rollOn, `· ${ROLL_LABELS[v.roll]}`),
      rollOn,
      !active,
      ROLL_LABELS[v.roll],
      v
    ),
    markButton(
      "every",
      markLabel("Every", evOn, `· ${v.every}`),
      evOn,
      !active,
      v.every || "All",
      v
    ),
  ];
  return `<div class="dmMarks">${items.join("")}</div>`;
}

export function drumPhraseRampSvg(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  w: number,
  h: number
): string {
  const mx = (x0 + x1) * 0.5;
  const my = Math.max(12, Math.min(y0, y1) - 6);
  let dir = "—";
  if (y1 < y0 - 4) dir = "<";
  else if (y1 > y0 + 4) dir = ">";
  return (
    `<svg class="dmRampSvg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true">` +
    `<line class="prDynRampLine" x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}"/>` +
    `<circle class="prDynRampDot" cx="${x0.toFixed(1)}" cy="${y0.toFixed(1)}" r="4"/>` +
    `<circle class="prDynRampDot" cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="4"/>` +
    `<text class="prDynRampGlyph" x="${mx.toFixed(1)}" y="${my.toFixed(1)}">${dir}</text>` +
    `</svg>`
  );
}

export function humanizeControlMarkup(laneIndex: number, human: number): string {
  const pct = clamp(Math.round(human || 0), 0, 100);
  const cls = pct > 0 ? "dmHumanCtrl active" : "dmHumanCtrl";
  return `<button type="button" class="${cls}" data-dsculpt="human" data-lane="${laneIndex}" ${humanizeControlHelp(pct)} aria-label="Humanize ${pct}%"><span>Humanize</span><b>${pct}%</b></button>`;
}

export function humanizeChannelTagMarkup(human: number): string {
  const pct = clamp(Math.round(human || 0), 0, 100);
  if (pct <= 0) return "";
  return `<span class="dmHumTag" ${humanizeTagHelp(pct)}>~${pct}%</span>`;
}

function formatRatchetTag(v: ParsedStep): string {
  return v.rep > 1 && v.roll !== "even" ? `×${v.rep} ${ROLL_LABELS[v.roll]}` : `×${v.rep}`;
}

export function formatDragTag(kind: string, lock: Record<string, unknown> = {}): string {
  const v = parseStepVisuals(lock);
  if (kind === "Velocity") return `Vel ${v.vel}`;
  if (kind === "Ratchets" || kind === "ratchet") return formatRatchetTag(v);
  if (kind === "flam") return `Flam ${FLAM_NAMES[v.flam]}`;
  if (kind === "every") return v.every ? `Every ${v.every}` : "Every All";
  if (kind === "Chance") return `${v.chance}%`;
  return v.shift === 0 ? "0 ticks" : `${signedTicks(v.shift)}t`;
}

export function formatLaneValue(
  axis: string,
  active: boolean,
  lock: Record<string, unknown> = {}
): string {
  if (!active) return "—";
  return formatDragTag(axis, lock);
}

function activeEffectsTags(lock: Record<string, unknown>): string[] {
  const v = parseStepVisuals(lock);
  const tags: string[] = [];
  if (v.rep > 1) tags.push(formatRatchetTag(v));
  if (v.flam > 0) tags.push(`Flam ${FLAM_NAMES[v.flam]}`);
  if (v.every) tags.push(`Every ${v.every}`);
  if (v.chance < 100) tags.push(`${v.chance}%`);
  if (v.shift) tags.push(`${signedTicks(v.shift)}t`);
  return tags;
}

export function formatStepReadout(
  padName: string,
  stepNumber: number,
  active: boolean,
  lock: Record<string, unknown> = {}
): string {
  const head = `${padName} · Step ${String(stepNumber).padStart(2, "0")}`;
  if (!active) return head;
  const v = parseStepVisuals(lock);
  const tags = activeEffectsTags(lock);
  return `${head} · Vel ${v.vel}${tags.length ? " · " + tags.join(" · ") : ""}`;
}
