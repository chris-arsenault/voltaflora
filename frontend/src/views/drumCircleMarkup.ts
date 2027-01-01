import { help } from "../components/hints";
import { count, divisions } from "../sequencing/rhythm";
import { drumLane, drumNumber, rowSpan } from "../sequencing/drumPatterns";
import { inferEuclidean } from "../sequencing/euclidean";
import { MAX_CIRCLE_PADS, visiblePadRange } from "./drumCircleGeom";
import { circleStageSvg, type CircleRenderOpts } from "./drumCircleSvg";
import { humanizeChannelTagMarkup } from "./drumSculpt";
import { safe } from "./studio";

export interface CircleMarkupOpts extends CircleRenderOpts {
  glyphs: readonly string[];
  knobsIcon: string;
}

const icon = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;

function eucPillHelp(
  name: string,
  pulses: number,
  steps: number,
  rot: number,
  exact: boolean
): string {
  return help({
    title: `${name} · Euclidean Generator`,
    tag: exact ? `${pulses}/${steps} · +${rot}` : `${pulses}/${steps} · Custom`,
    body: "Drag directly on this pill to generate and rotate a Euclidean polygon on this pad's ring.",
    gestures: [
      ["Drag ↕", `Pulse count (0–${steps})`],
      ["Drag ↔", "Rotate polygon around the circle"],
      ["Scroll / Shift+scroll", "Step pulses ±1 · Rotate ±1"],
      ["Right-click", "Reset rotation (or clear if already 0)"],
    ],
  });
}

function divisionPillsHtml(laneIdx: number, division: string, name: string): string {
  const isTriplet = division.endsWith("T");
  const isEighth = division === "1/8" || division === "1/8T";
  const isSixteenth = division === "1/16" || division === "1/16T";
  const other =
    !isEighth && !isSixteenth ? `<span class="dcDivOther">${safe(division)}</span>` : "";
  return (
    `<div class="dcDivGroup" role="group" aria-label="${name} grid">` +
    other +
    `<button type="button" data-cdiv="1/8" data-lane="${laneIdx}" aria-pressed="${isEighth}" title="8th grid (${isTriplet ? "12 triplet steps" : "8 steps"})">8</button>` +
    `<button type="button" data-cdiv="1/16" data-lane="${laneIdx}" aria-pressed="${isSixteenth}" title="16th grid (${isTriplet ? "24 triplet steps" : "16 steps"})">16</button>` +
    `<button type="button" data-ctrip="${laneIdx}" aria-pressed="${isTriplet}" title="Toggle triplet subdivision">T</button>` +
    `</div>`
  );
}

function padHeadHtml(
  opts: CircleMarkupOpts,
  laneIdx: number,
  name: string,
  row: CircleMarkupOpts["g"]["drums"][number]
): string {
  const glyph = opts.glyphs[row.sound] ?? opts.glyphs[0];
  return (
    `<div class="dcPadHead">` +
    `<button type="button" class="dmPad" data-dm="audition" title="Select and audition ${name}" aria-label="Audition ${name}">${icon(glyph)}<span>${safe(name)}</span></button>` +
    humanizeChannelTagMarkup(Number(row.human ?? 0)) +
    `<button type="button" data-dm="mute" title="Mute ${name}" aria-label="Mute ${name}" aria-pressed="${Boolean(row.muted)}">M</button>` +
    `<button type="button" data-dm="solo" title="Solo ${name}" aria-label="Solo ${name}" aria-pressed="${Boolean(row.solo)}">S</button>` +
    `<button type="button" data-dm="pad" title="${name} pad settings" aria-label="${name} pad settings">${opts.knobsIcon}</button>` +
    `</div>`
  );
}

function padControlsHtml(
  laneIdx: number,
  division: string,
  name: string,
  info: ReturnType<typeof inferEuclidean>
): string {
  const badge = info.exact ? `+${info.rotation}` : "poly";
  const pillTip = eucPillHelp(name, info.pulses, info.steps, info.rotation, info.exact);
  const pillCls = `dcEucPill${info.pulses > 0 ? " active" : ""}${info.exact ? "" : " custom"}`;
  return (
    `<div class="dcPadControls">` +
    `<button type="button" class="${pillCls}" data-ceuc="${laneIdx}" aria-label="${name} Euclidean ${info.pulses} of ${info.steps} rotation ${info.rotation}" ${pillTip}>` +
    `<span class="dcEucCount"><b>${info.pulses}</b>/${info.steps}</span>` +
    `<span class="dcEucRot">${badge}</span>` +
    `<span class="dcEucArrows" aria-hidden="true">↕↔</span>` +
    `</button>` +
    divisionPillsHtml(laneIdx, division, name) +
    `</div>`
  );
}

function padRowHtml(opts: CircleMarkupOpts, laneIdx: number, solo: boolean): string {
  const row = opts.g.drums[laneIdx];
  const num = drumNumber(opts.g, opts.bar);
  const data = drumLane(opts.g, num, laneIdx) ?? { hits: [], steps: {} };
  const lenTicks = rowSpan(row, count(opts.g)) * 6;
  const stepTicks = divisions[row.division] ?? 6;
  const info = inferEuclidean(data.hits, lenTicks, stepTicks);
  const name = opts.padLabel(laneIdx);
  const padColor = opts.colors[row.sound] ?? "#ff9b78";
  const cls = `dcPadRow${laneIdx === opts.selectedLane ? " selected" : ""}${row.muted || (solo && !row.solo) ? " silent" : ""}`;
  return (
    `<div class="${cls}" data-lane="${laneIdx}" style="--pad:${padColor}">` +
    padHeadHtml(opts, laneIdx, name, row) +
    padControlsHtml(laneIdx, row.division, name, info) +
    `</div>`
  );
}

function pageBarHtml(padCount: number, start: number, end: number): string {
  if (padCount <= MAX_CIRCLE_PADS) return "";
  const pages = Math.ceil(padCount / MAX_CIRCLE_PADS);
  const current = Math.floor(start / MAX_CIRCLE_PADS);
  const btns = Array.from({ length: pages }, (_, p) => {
    const lo = p * MAX_CIRCLE_PADS + 1;
    const hi = Math.min(padCount, (p + 1) * MAX_CIRCLE_PADS);
    return `<button type="button" data-cpage="${p * MAX_CIRCLE_PADS}" aria-pressed="${p === current}">${lo}–${hi}</button>`;
  }).join("");
  return `<div class="dcPageBar"><span>Rings ${start + 1}–${end}</span><div>${btns}</div></div>`;
}

export function drumCircleMarkup(opts: CircleMarkupOpts): string {
  const [start, end] = visiblePadRange(opts.g.drums.length, opts.selectedLane);
  const solo = opts.g.drums.some((r) => r.solo);
  const rows: string[] = [];
  for (let i = start; i < end; i++) rows.push(padRowHtml(opts, i, solo));
  return (
    `<div class="dmCircleLayout">` +
    `<div class="dcPadRail">` +
    pageBarHtml(opts.g.drums.length, start, end) +
    `<div class="dcPadList">${rows.join("")}</div>` +
    `</div>` +
    `<div class="dcStageWrap">` +
    `<div class="dcStage">${circleStageSvg(opts)}</div>` +
    `<div class="dcLegend" aria-hidden="true">` +
    `<span><b>Vertex</b> drag position · right-drag/scroll vel</span>` +
    `<span><b>Polygon</b> scroll accents · drag rotate &amp; ghost depth · right-drag scale · dbl-click alt</span>` +
    `<span><b>Edge</b> pull vel · right-drag rotate</span>` +
    `</div>` +
    `</div>` +
    `</div>`
  );
}
