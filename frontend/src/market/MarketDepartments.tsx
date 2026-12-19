import { useCallback, type MouseEvent } from "react";
import { fetchCatalogItemDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogFacets, CatalogItemSummary, CatalogQuery } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { buildHeadlineMetric, DEPARTMENTS, type DepartmentSpec } from "./artworkData";
import { kindSingularLabel } from "./format";
import { MarketArtwork } from "./MarketArtwork";
import { PlayIcon, StopIcon } from "./MarketIcons";
import { UseStudioLink } from "./UseStudioLink";
import type { MarketAudioController } from "./useMarketAudio";

function DeptIcon({ kind }: { kind: ShareDocumentKind | "all" }) {
  if (kind === "project") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 6h10M4 12h16M4 18h12M18 4v4M14 10v4M19 16v4" />
      </svg>
    );
  }
  if (kind === "patch") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 12c2.5-6 5.5-6 8 0s5.5 6 8 0" />
        <circle cx="5" cy="18" r="2" />
        <circle cx="19" cy="18" r="2" />
        <path d="M7 18c3 3 7 3 10 0" />
      </svg>
    );
  }
  if (kind === "fx") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <circle cx="12" cy="12" r="7" strokeDasharray="3 3" />
        <path d="M2 12h3M19 12h3" />
      </svg>
    );
  }
  if (kind === "kit") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
      </svg>
    );
  }
  if (kind === "sketch") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="9" height="3.5" rx="1" />
        <rect x="10" y="10.5" width="11" height="3.5" rx="1" />
        <rect x="5" y="16" width="10" height="3.5" rx="1" />
      </svg>
    );
  }
  if (kind === "notes") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 18V6l10-2v12" />
        <circle cx="6.5" cy="18" r="2.5" />
        <circle cx="16.5" cy="16" r="2.5" />
      </svg>
    );
  }
  if (kind === "drums") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 8h3M10.5 8h3M17 8h3M4 13h3M17 13h3M4 18h3M10.5 18h3" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
    </svg>
  );
}

export interface MarketDepartmentsProps {
  mode?: "drawer" | "full";
  query: CatalogQuery;
  facets: CatalogFacets;
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
}

export function MarketDepartments({
  mode = "full",
  query,
  facets,
  onUpdateQuery,
}: MarketDepartmentsProps) {
  const activeKind = query.kind ?? "all";
  const countMap = new Map(facets.kinds.map((b) => [b.value, b.count]));
  const totalKinds = facets.kinds.reduce((acc, b) => acc + b.count, 0);

  const handleSelect = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const k = e.currentTarget.dataset.kind as ShareDocumentKind | "all";
      onUpdateQuery({ kind: k, category: undefined, offset: 0 });
    },
    [onUpdateQuery]
  );

  return (
    <section
      className={mode === "drawer" ? "mkDeptSection mkDeptSection-drawer" : "mkDeptSection"}
      aria-label="Marketplace departments"
    >
      <div className="mkContainer">
        {mode === "full" && (
          <div className="mkDeptHeader">
            <div>
              <span className="mkEyebrow">Voltaflora Soundware Exchange</span>
              <h1 className="mkStoreTitle">
                Modular instruments, studio sessions, effect racks &amp; kits
              </h1>
            </div>
            <p className="mkStoreLead">
              Normalized, bit-packed soundware synthesized live in your browser. Audition any
              creation instantly or open it directly in Voltaflora.
            </p>
          </div>
        )}

        <div className="mkDeptGrid" role="group" aria-label="Document kinds">
          {DEPARTMENTS.map((dept: DepartmentSpec) => {
            const count = dept.value === "all" ? totalKinds : (countMap.get(dept.value) ?? 0);
            const selected = activeKind === dept.value;
            return (
              <button
                key={dept.value}
                type="button"
                className={`mkDeptCard mkKindTab accent-${dept.accent}`}
                data-kind={dept.value}
                aria-pressed={selected}
                onClick={handleSelect}
              >
                <div className="mkDeptCardTop">
                  <span className="mkDeptIcon">
                    <DeptIcon kind={dept.value} />
                  </span>
                  <small className="mkDeptCount">{count}</small>
                </div>
                <div className="mkDeptCardBody">
                  <strong className="mkDeptLabel">{dept.label}</strong>
                  {mode === "full" && <span className="mkDeptSub">{dept.subtitle}</span>}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

interface SpotlightCardProps {
  item: CatalogItemSummary;
  audio: MarketAudioController;
  onOpenDetail: (slug: string) => void;
}

function SpotlightCard({ item, audio, onOpenDetail }: SpotlightCardProps) {
  const previewKey = `spot:${item.slug}`;
  const isPlaying = audio.playingKey === previewKey;
  const isLoading = audio.loadingKey === previewKey;
  const useHref = buildUseInVoltafloraUrl(item.slug);
  const authorLabel = item.isOfficial ? "Voltaflora Studio" : `@${item.authorHandle}`;

  const handlePlay = useCallback(() => {
    audio.toggle(
      previewKey,
      item.title,
      () =>
        fetchCatalogItemDocument(item.slug, {
          expectedSha256: item.rootSha256,
          titleOverride: item.title,
        }),
      item.auditionStyle || "Keys",
      {
        kindLabel: kindSingularLabel(item.kind),
        authorLabel,
        slug: item.slug,
        useHref,
      }
    );
  }, [
    audio,
    authorLabel,
    item.auditionStyle,
    item.kind,
    item.rootSha256,
    item.slug,
    item.title,
    previewKey,
    useHref,
  ]);

  const handleOpen = useCallback(() => onOpenDetail(item.slug), [item.slug, onOpenDetail]);

  return (
    <article className={`mkSpotCard ${isPlaying ? "is-playing" : ""}`}>
      <div className="mkSpotMedia">
        <MarketArtwork item={item} isPlaying={isPlaying} variant="spotlight" />
        <span className={`mkKindBadge kind-${item.kind}`}>{kindSingularLabel(item.kind)}</span>
        <span className="mkMediaMetric">{buildHeadlineMetric(item)}</span>
        <button
          type="button"
          className={`mkPlayBtn mkMediaPlay ${isPlaying ? "playing" : ""} ${isLoading ? "loading" : ""}`}
          aria-label={isPlaying ? `Stop ${item.title}` : `Preview ${item.title}`}
          onClick={handlePlay}
        >
          {isPlaying ? <StopIcon /> : <PlayIcon />}
        </button>
      </div>
      <div className="mkSpotBody">
        <div className="mkSpotMeta">
          <span className="mkSpotCategory">{item.category}</span>
          <span className="mkAuthorText">{authorLabel}</span>
        </div>
        <button type="button" className="mkSpotTitle" onClick={handleOpen}>
          {item.title}
        </button>
        <p className="mkSpotSummary">{item.summary || item.playHint}</p>
        <div className="mkSpotActions">
          <button type="button" className="mkBtn mkBtnSm" onClick={handleOpen}>
            Inspect
          </button>
          <UseStudioLink slug={item.slug} className="mkBtn mkBtnSm mkBtnPrimary">
            Use in Voltaflora ↗
          </UseStudioLink>
        </div>
      </div>
    </article>
  );
}

export function MarketSpotlight({
  items,
  audio,
  onOpenDetail,
}: {
  items: CatalogItemSummary[];
  audio: MarketAudioController;
  onOpenDetail: (slug: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section className="mkSpotlightSection" aria-label="Featured releases">
      <div className="mkSectionHeading">
        <div>
          <span className="mkEyebrow">Featured Soundware</span>
          <h2>Flagship Sessions, Racks &amp; Kits</h2>
        </div>
      </div>
      <div className="mkSpotGrid">
        {items.map((item) => (
          <SpotlightCard key={item.id} item={item} audio={audio} onOpenDetail={onOpenDetail} />
        ))}
      </div>
    </section>
  );
}
