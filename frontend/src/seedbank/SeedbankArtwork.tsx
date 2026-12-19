import { useId } from "react";
import type { CatalogItemSummary } from "../catalog/types";
import {
  buildPatchNodes,
  buildWavePath,
  getArtworkPalette,
  hashSeedBytes,
  type ArtworkPalette,
} from "./artworkData";

export interface MarketArtworkProps {
  item: CatalogItemSummary;
  isPlaying?: boolean;
  variant?: "card" | "spotlight" | "hero";
}

function PatchTopologyGraphic({
  item,
  palette,
}: {
  item: CatalogItemSummary;
  palette: ArtworkPalette;
}) {
  const nodes = buildPatchNodes(item, palette.primary);
  const wave = buildWavePath(item.rootSha256, 284, 96, 12);
  return (
    <g>
      {nodes.map((n, idx) => (
        <g key={n.x}>
          <rect
            x={n.x}
            y={n.y}
            width={n.w}
            height={n.h}
            rx="6"
            fill="rgba(12, 17, 18, 0.78)"
            stroke={n.color}
            strokeOpacity="0.48"
          />
          <rect
            x={n.x + 6}
            y={n.y + 7}
            width={n.w - 12}
            height="3"
            rx="1.5"
            fill={n.color}
            opacity="0.7"
          />
          <circle
            cx={n.x + n.w / 2}
            cy={55}
            r="10"
            fill="rgba(255,255,255,0.04)"
            stroke={n.color}
            strokeOpacity="0.65"
            strokeWidth="1.4"
          />
          <line
            x1={n.x + n.w / 2}
            y1={55}
            x2={n.knobAngleX}
            y2={n.knobAngleY}
            stroke={n.color}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <circle cx={n.x + 11} cy={n.y + n.h - 11} r="3" fill={n.color} opacity="0.85" />
          <circle cx={n.x + n.w - 11} cy={n.y + n.h - 11} r="3" fill="#e6f2ed" opacity="0.45" />
          {idx < nodes.length - 1 && (
            <path
              d={`M ${n.x + n.w - 11} ${n.y + n.h - 11} Q ${(n.x + n.w + nodes[idx + 1].x) / 2} ${n.y + n.h + 15} ${nodes[idx + 1].x + 11} ${nodes[idx + 1].y + nodes[idx + 1].h - 11}`}
              fill="none"
              stroke={n.color}
              strokeWidth="2"
              strokeOpacity="0.72"
            />
          )}
        </g>
      ))}
      <path
        d={wave}
        transform="translate(18, 0)"
        fill="none"
        stroke={palette.primary}
        strokeOpacity="0.38"
        strokeWidth="1.4"
      />
    </g>
  );
}

function ProjectConsoleGraphic({
  item,
  palette,
}: {
  item: CatalogItemSummary;
  palette: ArtworkPalette;
}) {
  const bytes = hashSeedBytes(item.rootSha256, 12);
  const lanes = Math.max(3, Math.min(4, item.instrumentCount + 1));
  return (
    <g>
      {[0, 1, 2, 3].slice(0, lanes).map((lane) => {
        const y = 26 + lane * 20;
        const w1 = 48 + (bytes[lane] % 56);
        const x2 = 34 + w1 + 10;
        const w2 = Math.max(30, 168 - w1 - (bytes[lane + 4] % 34));
        const hue = lane % 2 === 0 ? palette.primary : palette.secondary;
        return (
          <g key={lane}>
            <rect x="26" y={y} width="214" height="14" rx="4" fill="rgba(255,255,255,0.03)" />
            <rect x="30" y={y + 2} width={w1} height="10" rx="3" fill={hue} opacity="0.68" />
            <rect x={x2} y={y + 2} width={w2} height="10" rx="3" fill={hue} opacity="0.35" />
          </g>
        );
      })}
      <rect
        x="252"
        y="24"
        width="42"
        height="78"
        rx="6"
        fill="rgba(10,14,15,0.8)"
        stroke={palette.primary}
        strokeOpacity="0.4"
      />
      {[0, 1, 2].map((m) => {
        const h = 24 + (bytes[8 + m] % 38);
        return (
          <g key={m}>
            <rect
              x={260 + m * 10}
              y="32"
              width="6"
              height="62"
              rx="3"
              fill="rgba(255,255,255,0.06)"
            />
            <rect
              x={260 + m * 10}
              y={94 - h}
              width="6"
              height={h}
              rx="3"
              fill={m === 2 ? palette.secondary : palette.primary}
              opacity="0.85"
            />
          </g>
        );
      })}
    </g>
  );
}

function FxTapNodes({ bytes, palette }: { bytes: number[]; palette: ArtworkPalette }) {
  const taps = [98, 142, 186, 230];
  return (
    <>
      {taps.map((cx, i) => {
        const cy = 44 + (bytes[i] % 36);
        const r = 8 + (bytes[i + 4] % 11);
        const hue = i % 2 === 0 ? palette.primary : palette.secondary;
        return (
          <g key={cx}>
            <circle
              cx={cx}
              cy={cy}
              r={r}
              fill="none"
              stroke={hue}
              strokeOpacity={0.34 + i * 0.1}
              strokeDasharray="3 3"
            />
            <circle cx={cx} cy={cy} r="4.2" fill={hue} opacity="0.9" />
          </g>
        );
      })}
    </>
  );
}

function FxNetworkGraphic({
  item,
  palette,
}: {
  item: CatalogItemSummary;
  palette: ArtworkPalette;
}) {
  const bytes = hashSeedBytes(item.rootSha256, 10);
  const topArc = 18 + (bytes[4] % 22);
  const botArc = 108 - (bytes[5] % 22);
  const wave = buildWavePath(item.rootSha256, 204, 62, 16);
  return (
    <g>
      <circle
        cx="60"
        cy="62"
        r="10"
        fill="rgba(14,16,24,0.9)"
        stroke={palette.secondary}
        strokeWidth="1.8"
      />
      <circle
        cx="266"
        cy="62"
        r="10"
        fill="rgba(14,16,24,0.9)"
        stroke={palette.primary}
        strokeWidth="1.8"
      />
      <path
        d={`M 70 58 C 122 ${topArc}, 204 ${botArc}, 256 58`}
        fill="none"
        stroke={palette.primary}
        strokeOpacity="0.6"
        strokeWidth="1.8"
      />
      <path
        d={`M 70 66 C 122 ${botArc}, 204 ${topArc}, 256 66`}
        fill="none"
        stroke={palette.secondary}
        strokeOpacity="0.52"
        strokeWidth="1.8"
      />
      <path
        d={wave}
        transform="translate(60, 0)"
        fill="none"
        stroke={palette.primary}
        strokeOpacity="0.32"
        strokeWidth="1.4"
      />
      <FxTapNodes bytes={bytes} palette={palette} />
    </g>
  );
}

function KitPadMatrixGraphic({
  item,
  palette,
}: {
  item: CatalogItemSummary;
  palette: ArtworkPalette;
}) {
  const bytes = hashSeedBytes(item.rootSha256, 16);
  const activeCount = Math.max(6, Math.min(16, item.padCount || 12));
  return (
    <g>
      {Array.from({ length: 16 }, (_, idx) => {
        const col = idx % 4;
        const row = Math.floor(idx / 4);
        const x = 68 + col * 36;
        const y = 20 + row * 22;
        const lit = idx < activeCount && bytes[idx] % 4 !== 0;
        const fill = idx % 3 === 0 ? palette.secondary : palette.primary;
        return (
          <rect
            key={idx}
            x={x}
            y={y}
            width="30"
            height="17"
            rx="4"
            fill={lit ? fill : "rgba(255,255,255,0.05)"}
            fillOpacity={lit ? 0.25 + (bytes[idx] % 55) / 100 : 1}
            stroke={lit ? fill : "rgba(255,255,255,0.12)"}
            strokeOpacity={lit ? 0.78 : 0.35}
          />
        );
      })}
      <path
        d={buildWavePath(item.rootSha256, 62, 64, 24)}
        transform="translate(226, 0)"
        fill="none"
        stroke={palette.secondary}
        strokeWidth="1.8"
        strokeOpacity="0.72"
      />
    </g>
  );
}

function PatternScoreGraphic({
  item,
  palette,
}: {
  item: CatalogItemSummary;
  palette: ArtworkPalette;
}) {
  const bytes = hashSeedBytes(item.rootSha256, 16);
  const isStep = item.kind === "drums";
  return (
    <g>
      {Array.from({ length: 12 }, (_, idx) => {
        const row = idx % 4;
        const y = 27 + row * 20;
        const x = isStep ? 34 + idx * 21 : 30 + (bytes[idx] % 11) * 18;
        const w = isStep ? 14 : 24 + (bytes[(idx + 5) % 16] % 38);
        const clampedW = Math.min(w, 290 - x);
        const hue = row % 2 === 0 ? palette.primary : palette.secondary;
        return (
          <rect
            key={idx}
            x={x}
            y={y}
            width={Math.max(10, clampedW)}
            height="11"
            rx={isStep ? "3" : "5.5"}
            fill={hue}
            fillOpacity={0.42 + (bytes[idx] % 45) / 100}
            stroke={hue}
            strokeOpacity="0.75"
          />
        );
      })}
    </g>
  );
}

function KindScene({ item, palette }: { item: CatalogItemSummary; palette: ArtworkPalette }) {
  if (item.kind === "project") return <ProjectConsoleGraphic item={item} palette={palette} />;
  if (item.kind === "fx") return <FxNetworkGraphic item={item} palette={palette} />;
  if (item.kind === "kit") return <KitPadMatrixGraphic item={item} palette={palette} />;
  if (item.kind === "sketch" || item.kind === "notes" || item.kind === "drums") {
    return <PatternScoreGraphic item={item} palette={palette} />;
  }
  return <PatchTopologyGraphic item={item} palette={palette} />;
}

export function MarketArtwork({ item, isPlaying = false, variant = "card" }: MarketArtworkProps) {
  const uid = useId().replace(/:/g, "");
  const palette = getArtworkPalette(item.kind);
  const gradId = `mkGrad-${uid}`;
  const patId = `mkGrid-${uid}`;

  return (
    <div className={`mkArtwork mkArtwork-${variant} ${isPlaying ? "is-playing" : ""}`}>
      <svg viewBox="0 0 320 126" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={palette.bgStart} />
            <stop offset="100%" stopColor={palette.bgEnd} />
          </linearGradient>
          <pattern id={patId} width="16" height="16" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1" fill={palette.grid} />
          </pattern>
        </defs>
        <rect width="320" height="126" fill={`url(#${gradId})`} />
        <rect width="320" height="126" fill={`url(#${patId})`} />
        <KindScene item={item} palette={palette} />
      </svg>
    </div>
  );
}
