import { useMemo } from "react";
import { formatTopology, type Topology } from "./format";
import type { ShareDocumentKind } from "../documents/documentKinds";
import {
  buildDocumentPreviewModel,
  type ArrangementPreviewModel,
  type DrumsPreviewModel,
  type KitPreviewModel,
  type NotesPreviewModel,
  type PatchPreviewModel,
  type PreviewGraphNode,
} from "./seedbankPreviewModel";

export interface MarketDocumentPreviewProps {
  kind: ShareDocumentKind;
  doc: Record<string, unknown>;
  topology?: Topology;
}

const ACCENT_HEX: Record<string, string> = {
  mint: "#89dfbf",
  amber: "#ffb884",
  violet: "#b7abff",
  cyan: "#85cbee",
  rose: "#e39bc3",
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function GraphNodeBox({ node, accent }: { node: PreviewGraphNode; accent: string }) {
  return (
    <g transform={`translate(${node.x}, ${node.y})`}>
      <rect
        width={node.w}
        height={node.h}
        rx="7"
        fill="#12191a"
        stroke={accent}
        strokeOpacity="0.46"
        strokeWidth="1.2"
      />
      <rect
        x="0.6"
        y="0.6"
        width={node.w - 1.2}
        height="16"
        rx="6.5"
        fill={accent}
        fillOpacity="0.14"
      />
      <text
        x="7"
        y="12"
        fill="#eef6f2"
        fontSize="9.5"
        fontWeight="600"
        fontFamily="Inter, system-ui, sans-serif"
      >
        {node.label}
      </text>
      {node.params.map((p, idx) => (
        <text
          key={p.key}
          x="7"
          y={28 + idx * 12}
          fill="#93a79f"
          fontSize="8.5"
          fontFamily="SFMono-Regular, Consolas, monospace"
        >
          {p.key} {p.value}
        </text>
      ))}
      <circle cx="0" cy={node.h * 0.45} r="2.6" fill={accent} fillOpacity="0.85" />
      <circle cx={node.w} cy={node.h * 0.45} r="2.6" fill="#eef6f2" fillOpacity="0.7" />
    </g>
  );
}

function PatchGraphPreview({ model, topology }: { model: PatchPreviewModel; topology?: Topology }) {
  const accent = model.kind === "fx" ? "#b7abff" : "#89dfbf";
  // A reconstructed rack includes routing cables absent from the authored document.
  // Only local imports lack catalog metrics.
  const totals = formatTopology(
    topology ?? { moduleCount: model.totalNodes, wireCount: model.totalWires }
  );
  const badgeText = model.hiddenNodes ? `${totals} · partial view` : totals;

  return (
    <div className="mkDocPreview mkDocPreview-graph" data-preview-kind={model.kind}>
      <span className="mkPreviewTag">{badgeText}</span>
      <svg
        className="mkDocPreviewSvg"
        viewBox={`0 0 ${model.viewW} ${model.viewH}`}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        {model.cables.map((c, idx) => {
          const dx = Math.max(22, Math.abs(c.x2 - c.x1) * 0.45);
          const d = `M ${c.x1} ${c.y1} C ${c.x1 + dx} ${c.y1}, ${c.x2 - dx} ${c.y2}, ${c.x2} ${c.y2}`;
          return (
            <path
              key={idx}
              d={d}
              fill="none"
              stroke={c.isMod ? "#b7abff" : accent}
              strokeOpacity={c.isMod ? 0.58 : 0.72}
              strokeWidth={c.isMod ? 1.4 : 1.9}
              strokeDasharray={c.isMod ? "4 3" : undefined}
            />
          );
        })}
        {model.nodes.map((node) => (
          <GraphNodeBox key={node.id} node={node} accent={accent} />
        ))}
      </svg>
    </div>
  );
}

function drumCellFill(vel: number, isBeat: boolean): string {
  if (vel > 0) return "#f2a48e";
  return isBeat ? "rgba(255,255,255,0.09)" : "rgba(255,255,255,0.045)";
}

function NotesRollAxes({
  visibleBars,
  highLabel,
  lowLabel,
}: {
  visibleBars: number;
  highLabel: string;
  lowLabel: string;
}) {
  return (
    <>
      {Array.from({ length: visibleBars + 1 }, (_, i) => {
        const x = 34 + (i / visibleBars) * 372;
        return <line key={i} x1={x} y1={28} x2={x} y2={178} stroke="rgba(255,255,255,0.12)" />;
      })}
      {[0, 0.5, 1].map((t, idx) => (
        <line
          key={idx}
          x1={34}
          y1={28 + t * 150}
          x2={406}
          y2={28 + t * 150}
          stroke="rgba(255,255,255,0.06)"
        />
      ))}
      <text
        x={29}
        y={36}
        textAnchor="end"
        fill="#6e827a"
        fontSize="8.5"
        fontFamily="SFMono-Regular, Consolas, monospace"
      >
        {highLabel}
      </text>
      <text
        x={29}
        y={178}
        textAnchor="end"
        fill="#6e827a"
        fontSize="8.5"
        fontFamily="SFMono-Regular, Consolas, monospace"
      >
        {lowLabel}
      </text>
    </>
  );
}

function NotesRollPreview({ model }: { model: NotesPreviewModel }) {
  const totalBeats = model.visibleBars * model.beatsPerBar;
  const span = Math.max(1, model.maxPitch - model.minPitch);
  const noteH = Math.max(5, Math.min(11, 150 / (span + 1)));
  const extraBars = model.totalBars - model.visibleBars;
  const badgeText =
    extraBars > 0
      ? `${model.totalNotes} notes · bars 1–${model.visibleBars} (+${extraBars} more)`
      : `${model.totalNotes} notes · ${plural(model.totalBars, "bar", "bars")}`;

  return (
    <div className="mkDocPreview mkDocPreview-notes" data-preview-kind="notes">
      <span className="mkPreviewTag">{badgeText}</span>
      <svg
        className="mkDocPreviewSvg"
        viewBox="0 0 420 224"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <NotesRollAxes
          visibleBars={model.visibleBars}
          highLabel={model.highLabel}
          lowLabel={model.lowLabel}
        />
        {model.notes.map((n, idx) => {
          const x = 34 + (n.start / totalBeats) * 372;
          const nw = Math.max(4, (n.length / totalBeats) * 372 - 1.5);
          const y = 28 + (1 - (n.pitch - model.minPitch) / span) * (150 - noteH);
          return (
            <rect
              key={idx}
              x={x}
              y={y}
              width={nw}
              height={noteH}
              rx="2.5"
              fill="#7fd8e8"
              fillOpacity={0.45 + n.velocity * 0.55}
            />
          );
        })}
      </svg>
    </div>
  );
}

function DrumsGridPreview({ model }: { model: DrumsPreviewModel }) {
  const rowText = plural(model.rows.length, "row", "rows");
  const badgeText =
    model.hiddenRows > 0
      ? `${model.stepCount} steps · ${rowText} (+${model.hiddenRows} more)`
      : `${model.stepCount} steps · ${rowText}`;
  const labelW = 54;
  const gridW = 348;
  const rowCount = Math.max(1, model.rows.length);
  const rowH = Math.min(20, Math.floor(136 / rowCount));
  const gapY = 5;
  const totalH = rowCount * rowH + (rowCount - 1) * gapY;
  const startY = Math.round(32 + (136 - totalH) / 2);
  const cellW = (gridW - (model.stepCount - 1) * 3) / model.stepCount;

  return (
    <div className="mkDocPreview mkDocPreview-drums" data-preview-kind="drums">
      <span className="mkPreviewTag">{badgeText}</span>
      <svg
        className="mkDocPreviewSvg"
        viewBox="0 0 420 224"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        {model.rows.map((row, rIdx) => {
          const y = startY + rIdx * (rowH + gapY);
          return (
            <g key={`${row.label}-${rIdx}`}>
              <text
                x={labelW - 6}
                y={y + rowH * 0.72}
                textAnchor="end"
                fill="#93a79f"
                fontSize="9.5"
                fontFamily="SFMono-Regular, Consolas, monospace"
              >
                {row.label}
              </text>
              {row.steps.map((vel, sIdx) => {
                const x = labelW + sIdx * (cellW + 3);
                const fill = drumCellFill(vel, sIdx % 4 === 0);
                return (
                  <rect
                    key={sIdx}
                    x={x}
                    y={y}
                    width={Math.max(3, cellW)}
                    height={rowH}
                    rx="3"
                    fill={fill}
                    fillOpacity={vel > 0 ? 0.4 + vel * 0.6 : 1}
                  />
                );
              })}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function KitPadsPreview({ model }: { model: KitPreviewModel }) {
  const badgeText = model.hasBusFx
    ? `${model.activePads} active pads · Bus FX`
    : `${model.activePads} active pads`;

  return (
    <div className="mkDocPreview mkDocPreview-kit" data-preview-kind="kit">
      <span className="mkPreviewTag">{badgeText}</span>
      <div className="mkPrevKitGrid">
        {model.pads.map((pad) => (
          <div key={pad.index} className={`mkPrevKitPad mode-${pad.mode}`}>
            <span className="mkPrevPadName">{pad.name || "—"}</span>
            {pad.choke > 0 && <span className="mkPrevPadChoke">C{pad.choke}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

function ArrangementLaneRow({
  lane,
  y,
}: {
  lane: ArrangementPreviewModel["lanes"][number];
  y: number;
}) {
  const hex = ACCENT_HEX[lane.accent] ?? "#89dfbf";
  const shortName = lane.name.length > 12 ? `${lane.name.slice(0, 11)}…` : lane.name;
  const trackX = 96;
  const trackW = 266;
  const laneH = 22;

  return (
    <g>
      <text
        x="16"
        y={y + 15}
        fill="#eef6f2"
        fontSize="10.5"
        fontWeight="600"
        fontFamily="Inter, system-ui, sans-serif"
      >
        {shortName}
      </text>
      <rect
        x={trackX}
        y={y}
        width={trackW}
        height={laneH}
        rx="5"
        fill="rgba(255,255,255,0.04)"
        stroke="rgba(255,255,255,0.08)"
      />
      {lane.clips.map((clip, cIdx) => (
        <rect
          key={cIdx}
          x={trackX + 2 + clip.start * (trackW - 4)}
          y={y + 3}
          width={Math.max(8, (clip.end - clip.start) * (trackW - 4))}
          height={laneH - 6}
          rx="3"
          fill={hex}
          fillOpacity={0.35 + clip.intensity * 0.55}
        />
      ))}
      {lane.level !== undefined && (
        <g transform={`translate(${trackX + trackW + 10}, ${y + 8})`}>
          <rect width="34" height="6" rx="3" fill="rgba(255,255,255,0.09)" />
          <rect width={Math.round(lane.level * 34)} height="6" rx="3" fill={hex} />
        </g>
      )}
    </g>
  );
}

function ArrangementPreview({ model }: { model: ArrangementPreviewModel }) {
  const extraBars = model.totalBars - model.visibleBars;
  const barNote =
    extraBars > 0
      ? `bars 1–${model.visibleBars} (+${extraBars})`
      : plural(model.totalBars, "bar", "bars");
  const badgeText = `${model.bpm} BPM · ${model.meter} · ${barNote}`;
  const laneCount = Math.max(1, model.lanes.length);
  const startY = Math.round(34 + (120 - (laneCount * 22 + (laneCount - 1) * 10)) / 2);

  return (
    <div className="mkDocPreview mkDocPreview-arr" data-preview-kind={model.kind}>
      <span className="mkPreviewTag">{badgeText}</span>
      <svg
        className="mkDocPreviewSvg"
        viewBox="0 0 420 224"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        {model.lanes.map((lane, idx) => (
          <ArrangementLaneRow key={`${lane.name}-${idx}`} lane={lane} y={startY + idx * 32} />
        ))}
      </svg>
      {(model.sendNames.length > 0 || model.hiddenLanes > 0) && (
        <div className="mkPrevArrFoot">
          {model.sendNames.map((s) => (
            <span key={s} className="mkPrevArrPill">
              {s}
            </span>
          ))}
          {model.hiddenLanes > 0 && (
            <span className="mkPrevArrPill">+{model.hiddenLanes} more tracks</span>
          )}
        </div>
      )}
    </div>
  );
}

export function MarketDocumentPreview({ kind, doc, topology }: MarketDocumentPreviewProps) {
  const model = useMemo(() => buildDocumentPreviewModel(kind, doc), [kind, doc]);
  if (!model) return null;

  switch (model.kind) {
    case "patch":
    case "fx":
      return <PatchGraphPreview model={model} topology={topology} />;
    case "notes":
      return <NotesRollPreview model={model} />;
    case "drums":
      return <DrumsGridPreview model={model} />;
    case "kit":
      return <KitPadsPreview model={model} />;
    case "sketch":
    case "project":
      return <ArrangementPreview model={model} />;
  }
}
