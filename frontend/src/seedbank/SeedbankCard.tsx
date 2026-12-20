import { useCallback, type MouseEvent } from "react";
import { fetchCatalogItemDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemSummary, ModuleBadge } from "../catalog/types";
import { buildHeadlineMetric } from "./artworkData";
import { buildItemStatPills, kindSingularLabel } from "./format";
import { MarketArtwork } from "./SeedbankArtwork";
import { PlayIcon, StarIcon, StopIcon, VerifiedIcon } from "./SeedbankIcons";
import { UseStudioLink } from "./UseStudioLink";
import type { MarketAudioController } from "./useSeedbankAudio";

export interface MarketCardProps {
  item: CatalogItemSummary;
  audio: MarketAudioController;
  onOpenDetail: (slug: string) => void;
  onToggleStar: (item: CatalogItemSummary) => void;
  onFilterModule: (slug: string) => void;
  onFilterCategory?: (category: string) => void;
}

function CardMediaStage({
  item,
  isPlaying,
  isLoading,
  onPlay,
  onStar,
  onFilterCategory,
}: {
  item: CatalogItemSummary;
  isPlaying: boolean;
  isLoading: boolean;
  onPlay: () => void;
  onStar: () => void;
  onFilterCategory?: (category: string) => void;
}) {
  const handleCatClick = useCallback(() => {
    if (item.category && onFilterCategory) onFilterCategory(item.category);
  }, [item.category, onFilterCategory]);

  return (
    <div className="mkCardMedia">
      <MarketArtwork item={item} isPlaying={isPlaying} variant="card" />

      <div className="mkCardMediaTop">
        <div className="mkBadgeRow">
          <span className={`mkKindBadge kind-${item.kind}`}>{kindSingularLabel(item.kind)}</span>
          {item.category &&
            (onFilterCategory ? (
              <button
                type="button"
                className="mkCategoryOverlay mkCategoryOverlayBtn"
                title={`Filter by ${item.category}`}
                onClick={handleCatClick}
              >
                {item.category}
              </button>
            ) : (
              <span className="mkCategoryOverlay">{item.category}</span>
            ))}
          {item.visibility === "private" && <span className="mkPrivatePill">Private</span>}
        </div>
        <button
          type="button"
          className="mkStarBtn"
          aria-pressed={item.starred}
          aria-label={`Star ${item.title}`}
          onClick={onStar}
        >
          <StarIcon filled={item.starred} />
          <span>{item.starCount}</span>
        </button>
      </div>

      <div className="mkCardMediaBottom">
        <button
          type="button"
          className={`mkPlayBtn mkMediaPlay ${isPlaying ? "playing" : ""} ${isLoading ? "loading" : ""}`}
          aria-label={isPlaying ? `Stop ${item.title}` : `Preview ${item.title}`}
          onClick={onPlay}
        >
          {isPlaying ? <StopIcon /> : <PlayIcon />}
        </button>
        <span className="mkMediaMetric">{buildHeadlineMetric(item)}</span>
      </div>
    </div>
  );
}

function CardModuleRow({
  modules,
  onFilterModule,
}: {
  modules: ModuleBadge[];
  onFilterModule: (slug: string) => void;
}) {
  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const slug = e.currentTarget.dataset.mod;
      if (slug) onFilterModule(slug);
    },
    [onFilterModule]
  );
  if (modules.length === 0) return null;
  const shown = modules.slice(0, 4);
  const extra = modules.length - shown.length;

  return (
    <div className="mkModuleChips">
      {shown.map((mod) => (
        <button
          key={mod.slug}
          type="button"
          className="mkModuleMini"
          data-mod={mod.slug}
          title={`Filter by ${mod.name}`}
          onClick={handleClick}
        >
          {mod.name}
        </button>
      ))}
      {extra > 0 && <span className="mkModuleOverflow">+{extra}</span>}
    </div>
  );
}

function CardEditorialBody({
  item,
  onTitleClick,
  onFilterModule,
}: {
  item: CatalogItemSummary;
  onTitleClick: () => void;
  onFilterModule: (slug: string) => void;
}) {
  const stats = buildItemStatPills(item);
  return (
    <div className="mkCardBody">
      <div className="mkCardHeading">
        <button type="button" className="mkTitleLink" onClick={onTitleClick}>
          {item.title}
        </button>
        <span className={item.isOfficial ? "mkAuthorBadge official" : "mkAuthorBadge"}>
          {item.isOfficial && <VerifiedIcon />}
          <span>{item.isOfficial ? "Voltaflora" : `@${item.authorHandle}`}</span>
        </span>
      </div>

      <p className="mkSummary">{item.summary || item.playHint || item.category}</p>

      <div className="mkStatsRow">
        {stats.slice(0, 3).map((pill) => (
          <span key={pill} className="mkStatPill">
            {pill}
          </span>
        ))}
      </div>

      <CardModuleRow modules={item.modules} onFilterModule={onFilterModule} />
    </div>
  );
}

function useCardPlayCallback(
  audio: MarketAudioController,
  item: CatalogItemSummary,
  previewKey: string,
  useHref: string
) {
  const authorLabel = item.isOfficial ? "Voltaflora Studio" : `@${item.authorHandle}`;
  return useCallback(() => {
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
}

export function MarketCard({
  item,
  audio,
  onOpenDetail,
  onToggleStar,
  onFilterModule,
  onFilterCategory,
}: MarketCardProps) {
  const previewKey = `item:${item.slug}`;
  const isPlaying = audio.playingKey === previewKey;
  const isLoading = audio.loadingKey === previewKey;
  const useHref = buildUseInVoltafloraUrl(item.slug);

  const handlePlay = useCardPlayCallback(audio, item, previewKey, useHref);
  const handleTitleClick = useCallback(() => onOpenDetail(item.slug), [item.slug, onOpenDetail]);
  const handleStarClick = useCallback(() => onToggleStar(item), [item, onToggleStar]);

  return (
    <article className={`mkCard ${isPlaying ? "is-playing" : ""}`} data-slug={item.slug}>
      <CardMediaStage
        item={item}
        isPlaying={isPlaying}
        isLoading={isLoading}
        onPlay={handlePlay}
        onStar={handleStarClick}
        onFilterCategory={onFilterCategory}
      />

      <CardEditorialBody
        item={item}
        onTitleClick={handleTitleClick}
        onFilterModule={onFilterModule}
      />

      <div className="mkCardFooter">
        <button type="button" className="mkBtn mkBtnSm" onClick={handleTitleClick}>
          Inspect
        </button>
        <UseStudioLink slug={item.slug} className="mkBtn mkBtnSm mkBtnPrimary">
          Use in Voltaflora ↗
        </UseStudioLink>
      </div>
    </article>
  );
}

export function MarketCardSkeleton() {
  return (
    <div className="mkSkeletonCard" aria-hidden="true">
      <div className="mkSkelMedia" />
      <div className="mkCardBody">
        <div className="mkSkelLine w70" />
        <div className="mkSkelLine w95" />
        <div className="mkSkelLine w55" />
      </div>
      <div className="mkCardFooter">
        <div className="mkSkelBtn" />
        <div className="mkSkelBtn wide" />
      </div>
    </div>
  );
}
