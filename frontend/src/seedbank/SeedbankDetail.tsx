import { useCallback, useEffect, useState } from "react";
import { fetchCatalogItemDocument } from "../catalog/client";
import { buildMarketplaceItemUrl, buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemDetail, CatalogItemSummary, CatalogTag } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { DEPARTMENTS } from "./artworkData";
import { exportDocumentJson, exportDocumentRecipeText, kindSingularLabel } from "./format";
import { MarketArtwork } from "./SeedbankArtwork";
import {
  DetailCategoryBadge,
  DetailModulesSection,
  DetailSpecMatrix,
  DetailTagList,
  SubComponentRow,
} from "./SeedbankDetailParts";
import { MarketDocumentPreview } from "./SeedbankDocumentPreview";
import { PlayIcon, StarIcon, StopIcon, VerifiedIcon } from "./SeedbankIcons";
import { MarketOwnerPanel } from "./SeedbankOwnerPanel";
import { useCatalogTagMap } from "./useCatalogTaxonomy";
import { UseStudioLink } from "./UseStudioLink";
import type { MarketAudioController } from "./useSeedbankAudio";

export interface MarketDetailProps {
  detail: CatalogItemDetail;
  audio: MarketAudioController;
  onBack: () => void;
  onBackToKind: (kind: ShareDocumentKind) => void;
  onBackToCategory?: (kind: ShareDocumentKind, category: string) => void;
  onOpenDetail: (slug: string) => void;
  onFilterModule: (slug: string) => void;
  onFilterModuleCategory?: (category: string) => void;
  onFilterTag?: (slug: string) => void;
  onToggleStar: () => void;
  onUpdated: (next: CatalogItemDetail) => void;
  onDeleted: () => void;
}

function DetailExportBar({
  item,
  isPlaying,
  onPlay,
  loadRootDoc,
}: {
  item: CatalogItemSummary;
  isPlaying: boolean;
  onPlay: () => void;
  loadRootDoc: () => Promise<Record<string, unknown>>;
}) {
  const [copiedMsg, setCopiedMsg] = useState("");

  const handleCopyLink = useCallback(async () => {
    const shareUrl = buildMarketplaceItemUrl(item.slug);
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedMsg("Link copied!");
    } catch {
      setCopiedMsg(shareUrl);
    }
  }, [item.slug]);

  const handleTxt = useCallback(async () => {
    exportDocumentRecipeText(await loadRootDoc(), item.title);
  }, [item.title, loadRootDoc]);

  const handleJson = useCallback(async () => {
    exportDocumentJson(await loadRootDoc(), item.title);
  }, [item.title, loadRootDoc]);

  return (
    <div className="mkDetailCtaStack">
      <div className="mkDetailPrimaryActions">
        <UseStudioLink slug={item.slug} className="mkBtn mkBtnLg mkBtnPrimary">
          Use in Voltaflora ↗
        </UseStudioLink>
        <button type="button" className="mkBtn mkBtnLg" onClick={onPlay}>
          {isPlaying ? <StopIcon /> : <PlayIcon />}
          <span>{isPlaying ? "Stop Preview" : "Live Audio Preview"}</span>
        </button>
      </div>
      <div className="mkDetailSecondaryActions">
        <button type="button" className="mkBtn mkBtnSm" onClick={handleCopyLink}>
          Copy Link
        </button>
        <button type="button" className="mkBtn mkBtnSm" onClick={handleTxt}>
          Download .txt
        </button>
        <button type="button" className="mkBtn mkBtnSm" onClick={handleJson}>
          Download .json
        </button>
        {copiedMsg && <span className="mkCopiedBadge">{copiedMsg}</span>}
      </div>
    </div>
  );
}

function DetailVisualStage({
  item,
  isPlaying,
  isLoading,
  onPlay,
  loadRootDoc,
}: {
  item: CatalogItemSummary;
  isPlaying: boolean;
  isLoading: boolean;
  onPlay: () => void;
  loadRootDoc: () => Promise<Record<string, unknown>>;
}) {
  const docKey = `${item.slug}:${item.rootSha256}`;
  const [loadedDoc, setLoadedDoc] = useState<{
    key: string;
    doc: Record<string, unknown>;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    loadRootDoc()
      .then((doc) => {
        if (!cancelled) setLoadedDoc({ key: docKey, doc });
      })
      .catch(() => {
        /* Fallback to decorative MarketArtwork if document fetch fails */
      });
    return () => {
      cancelled = true;
    };
  }, [docKey, loadRootDoc]);

  const doc = loadedDoc?.key === docKey ? loadedDoc.doc : null;
  const playClass = `mkPlayBtn mkHeroPlay ${isPlaying ? "playing" : ""} ${isLoading ? "loading" : ""}`;
  return (
    <div className="mkDetailStage">
      <div className="mkDetailStageMedia">
        {doc ? (
          <MarketDocumentPreview kind={item.kind} doc={doc} />
        ) : (
          <MarketArtwork item={item} isPlaying={isPlaying} variant="hero" />
        )}
        <button
          type="button"
          className={playClass}
          aria-label={isPlaying ? `Stop ${item.title}` : `Preview ${item.title}`}
          onClick={onPlay}
        >
          {isPlaying ? <StopIcon /> : <PlayIcon />}
        </button>
      </div>
      {item.playHint && (
        <div className="mkPlayHintBox">
          <span className="mkEyebrow">Playing Notes</span>
          <p>{item.playHint}</p>
        </div>
      )}
      {item.auditionNotes.trim() && (
        <div className="mkPlayHintBox mkAuditionPreviewBox">
          <span className="mkEyebrow">Custom 1-Bar Audition Phrase</span>
          <pre className="mkAuditionPreviewCode">{item.auditionNotes}</pre>
        </div>
      )}
    </div>
  );
}

function DetailHeadBar({
  item,
  onFilterCategory,
  onToggleStar,
}: {
  item: CatalogItemSummary;
  onFilterCategory?: () => void;
  onToggleStar: () => void;
}) {
  const authorClass = item.isOfficial ? "mkAuthorBadge official" : "mkAuthorBadge";
  const authorText = item.isOfficial ? "Voltaflora Studio" : `@${item.authorHandle}`;
  const hasControl =
    (item.kind === "patch" || item.kind === "project") &&
    item.modules.some((m) => m.capabilities?.isControl);

  return (
    <div className="mkDetailHead">
      <div className="mkBadgeRow">
        <span className={`mkKindBadge kind-${item.kind}`}>{kindSingularLabel(item.kind)}</span>
        <DetailCategoryBadge category={item.category} onClick={onFilterCategory} />
        {hasControl && (
          <span
            className="mkCapBadge cap-ctrl"
            title="Includes internal control or sequencing modules"
          >
            Internal Control
          </span>
        )}
        <span className={authorClass}>
          {item.isOfficial && <VerifiedIcon />}
          <span>{authorText}</span>
        </span>
        {item.isTutorial && <span className="mkTutorialPill">Tutorial</span>}
        {item.visibility === "private" && <span className="mkPrivatePill">Private</span>}
      </div>
      <button
        type="button"
        className="mkStarBtn"
        aria-pressed={item.starred}
        onClick={onToggleStar}
      >
        <StarIcon filled={item.starred} />
        <span>Star</span>
        <span>({item.starCount})</span>
      </button>
    </div>
  );
}

function DetailHeroSection({
  item,
  tagMap,
  isPlaying,
  isLoading,
  onPlay,
  onToggleStar,
  onFilterCategory,
  onFilterTag,
  loadRootDoc,
}: {
  item: CatalogItemSummary;
  tagMap?: Map<string, CatalogTag>;
  isPlaying: boolean;
  isLoading: boolean;
  onPlay: () => void;
  onToggleStar: () => void;
  onFilterCategory?: () => void;
  onFilterTag?: (slug: string) => void;
  loadRootDoc: () => Promise<Record<string, unknown>>;
}) {
  return (
    <section className="mkDetailHero">
      <DetailVisualStage
        item={item}
        isPlaying={isPlaying}
        isLoading={isLoading}
        onPlay={onPlay}
        loadRootDoc={loadRootDoc}
      />

      <div className="mkDetailInfoCol">
        <DetailHeadBar
          item={item}
          onFilterCategory={onFilterCategory}
          onToggleStar={onToggleStar}
        />
        <h1 className="mkDetailTitle">{item.title}</h1>
        <p className="mkDetailSummary">{item.summary || item.playHint}</p>
        <DetailTagList tags={item.tags} tagMap={tagMap} onFilterTag={onFilterTag} />
        <DetailExportBar
          item={item}
          isPlaying={isPlaying}
          onPlay={onPlay}
          loadRootDoc={loadRootDoc}
        />
        <DetailSpecMatrix item={item} />
      </div>
    </section>
  );
}

function DetailBreadcrumb({
  title,
  kind,
  onBack,
  onBackToKind,
}: {
  title: string;
  kind: ShareDocumentKind;
  onBack: () => void;
  onBackToKind: (kind: ShareDocumentKind) => void;
}) {
  const deptLabel = DEPARTMENTS.find((d) => d.value === kind)?.label ?? kindSingularLabel(kind);
  const handleGoKind = useCallback(() => onBackToKind(kind), [kind, onBackToKind]);

  return (
    <nav className="mkBreadcrumb" aria-label="Breadcrumb">
      <button type="button" className="mkBtn mkBtnSm" onClick={onBack}>
        ← Back to catalog
      </button>
      <span className="mkCrumbTrail">
        <button type="button" className="mkCrumbLink" onClick={onBack}>
          Seedbank
        </button>
        <span aria-hidden="true">/</span>
        <button type="button" className="mkCrumbLink" onClick={handleGoKind}>
          {deptLabel}
        </button>
        <span aria-hidden="true">/</span>
        <span className="mkCrumbCurrent">{title}</span>
      </span>
    </nav>
  );
}

function useRootPreview(
  item: CatalogItemSummary,
  audio: MarketAudioController,
  previewKey: string
) {
  const loadRootDoc = useCallback(
    () =>
      fetchCatalogItemDocument(item.slug, {
        expectedSha256: item.rootSha256,
        titleOverride: item.title,
      }),
    [item.rootSha256, item.slug, item.title]
  );

  const handlePlayRoot = useCallback(() => {
    audio.toggle(previewKey, item.title, loadRootDoc, item.auditionNotes, {
      kindLabel: kindSingularLabel(item.kind),
      authorLabel: item.isOfficial ? "Voltaflora Studio" : `@${item.authorHandle}`,
      slug: item.slug,
      useHref: buildUseInVoltafloraUrl(item.slug),
    });
  }, [
    audio,
    item.auditionNotes,
    item.authorHandle,
    item.isOfficial,
    item.kind,
    item.slug,
    item.title,
    loadRootDoc,
    previewKey,
  ]);

  return { loadRootDoc, handlePlayRoot };
}

export function MarketDetail(props: MarketDetailProps) {
  const {
    detail,
    audio,
    onBack,
    onBackToKind,
    onBackToCategory,
    onOpenDetail,
    onFilterModule,
    onFilterModuleCategory,
    onFilterTag,
    onToggleStar,
    onUpdated,
    onDeleted,
  } = props;
  const tagMap = useCatalogTagMap();
  const { item, subComponents } = detail;
  const previewKey = `item:${item.slug}`;
  const isPlaying = audio.playingKey === previewKey;
  const isLoading = audio.loadingKey === previewKey;
  const { loadRootDoc, handlePlayRoot } = useRootPreview(item, audio, previewKey);
  const handleFilterCat = useCallback(() => {
    if (onBackToCategory) onBackToCategory(item.kind, item.category);
  }, [item.category, item.kind, onBackToCategory]);

  return (
    <div className="mkDetail">
      <DetailBreadcrumb
        title={item.title}
        kind={item.kind}
        onBack={onBack}
        onBackToKind={onBackToKind}
      />

      <DetailHeroSection
        item={item}
        tagMap={tagMap}
        isPlaying={isPlaying}
        isLoading={isLoading}
        onPlay={handlePlayRoot}
        onToggleStar={onToggleStar}
        onFilterCategory={onBackToCategory ? handleFilterCat : undefined}
        onFilterTag={onFilterTag}
        loadRootDoc={loadRootDoc}
      />

      <DetailModulesSection
        item={item}
        onFilterModule={onFilterModule}
        onFilterModuleCategory={onFilterModuleCategory}
      />

      {subComponents.length > 0 && (
        <section className="mkDetailSection">
          <h2>Normalized Component Graph ({subComponents.length} reusable components)</h2>
          <div className="mkSubList">
            {subComponents.map((sub) => (
              <SubComponentRow
                key={`${sub.role}:${sub.slot}:${sub.sha256}`}
                parentSlug={item.slug}
                sub={sub}
                audio={audio}
                onOpenDetail={onOpenDetail}
              />
            ))}
          </div>
        </section>
      )}

      {item.canEdit && (
        <MarketOwnerPanel detail={detail} onUpdated={onUpdated} onDeleted={onDeleted} />
      )}
    </div>
  );
}

export function MarketDetailSkeleton() {
  return (
    <div className="mkDetail" aria-hidden="true">
      <div className="mkSkelBtn wide" />
      <div className="mkDetailHero">
        <div className="mkSkelMedia hero" />
        <div className="mkDetailInfoCol">
          <div className="mkSkelLine w55" />
          <div className="mkSkelLine w95 tall" />
          <div className="mkSkelLine w70" />
        </div>
      </div>
    </div>
  );
}
