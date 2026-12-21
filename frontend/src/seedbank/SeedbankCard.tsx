import { queryClient } from "../catalog/queryClient";
import { useCallback } from "react";
import { catalogDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemSummary } from "../catalog/types";
import { buildItemStatPills, describeMatch, hasInternalControl, kindSingularLabel } from "./format";
import { PlayIcon, StarIcon, StopIcon, VerifiedIcon } from "./SeedbankIcons";
import { VariationBadge } from "./SeedbankVariations";
import { UseStudioLink } from "./UseStudioLink";
import { UnlistedPill } from "./UnlistedPill";
import type { MarketAudioController } from "./useSeedbankAudio";

export interface MarketCardProps {
  item: CatalogItemSummary;
  audio: MarketAudioController;
  variant?: "card" | "row";
  showKind?: boolean;
  onOpenDetail: (slug: string) => void;
  onToggleStar: (item: CatalogItemSummary) => void;
  onFilterCategory?: (category: string) => void;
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
        queryClient.fetchQuery(
          catalogDocument(item.slug, {
            version: item.updatedAt,
            title: item.title,
          })
        ),
      item.auditionNotes,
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
    item.auditionNotes,
    item.kind,
    item.updatedAt,
    item.slug,
    item.title,
    previewKey,
    useHref,
  ]);
}

function CardPlayButton({
  item,
  isPlaying,
  isLoading,
  onPlay,
}: {
  item: CatalogItemSummary;
  isPlaying: boolean;
  isLoading: boolean;
  onPlay: () => void;
}) {
  const cls = `mkPlayBtn mkRowPlay kind-${item.kind} ${isPlaying ? "playing" : ""} ${isLoading ? "loading" : ""}`;
  return (
    <button
      type="button"
      className={cls}
      aria-label={isPlaying ? `Stop ${item.title}` : `Preview ${item.title}`}
      onClick={onPlay}
    >
      {isPlaying ? <StopIcon /> : <PlayIcon />}
    </button>
  );
}

function CardCategoryChip({
  category,
  onFilterCategory,
}: {
  category: string;
  onFilterCategory?: (category: string) => void;
}) {
  const handleClick = useCallback(() => {
    if (category && onFilterCategory) onFilterCategory(category);
  }, [category, onFilterCategory]);
  if (!category) return null;
  if (!onFilterCategory) return <span className="mkCatInline">{category}</span>;
  return (
    <button
      type="button"
      className="mkCatInline mkCatInlineBtn"
      title={`Filter by ${category}`}
      onClick={handleClick}
    >
      {category}
    </button>
  );
}

function CardStatusBadges({
  item,
  onFilterCategory,
}: {
  item: CatalogItemSummary;
  onFilterCategory?: (category: string) => void;
}) {
  return (
    <>
      <span className={`mkKindBadge mkKindMini kind-${item.kind}`}>
        {kindSingularLabel(item.kind)}
      </span>
      <CardCategoryChip category={item.category} onFilterCategory={onFilterCategory} />
      {hasInternalControl(item) && (
        <span className="mkCapBadge cap-ctrl" title="Includes internal control or sequencing">
          CTRL
        </span>
      )}
      <ItemStatus item={item} />
    </>
  );
}

function ItemStatus({ item }: { item: CatalogItemSummary }) {
  return (
    <>
      <VariationBadge item={item} />
      {item.isTutorial && <span className="mkTutorialPill">Tutorial</span>}
      <UnlistedPill visibility={item.visibility} />
    </>
  );
}

function CardStarButton({
  item,
  onStarClick,
}: {
  item: CatalogItemSummary;
  onStarClick: () => void;
}) {
  return (
    <button
      type="button"
      className="mkStarBtn mkStarBtnCompact"
      aria-pressed={item.starred}
      aria-label={`Star ${item.title}`}
      onClick={onStarClick}
    >
      <StarIcon filled={item.starred} />
      {item.starCount > 0 && <span>{item.starCount}</span>}
    </button>
  );
}

interface BaseCardViewProps {
  item: CatalogItemSummary;
  isPlaying: boolean;
  isLoading: boolean;
  onPlay: () => void;
  onTitleClick: () => void;
  onStarClick: () => void;
  onFilterCategory?: (category: string) => void;
}

function DrawerRowCard(p: BaseCardViewProps) {
  const { item } = p;
  const subText =
    describeMatch(item) ||
    item.summary ||
    item.playHint ||
    item.modules
      .slice(0, 3)
      .map((m) => m.name)
      .join(" · ") ||
    buildItemStatPills(item).slice(0, 2).join(" · ");

  return (
    <article
      className={`mkCard mkCard-row ${p.isPlaying ? "is-playing" : ""}`}
      data-slug={item.slug}
    >
      <CardPlayButton
        item={item}
        isPlaying={p.isPlaying}
        isLoading={p.isLoading}
        onPlay={p.onPlay}
      />
      <div className="mkRowMain">
        <div className="mkRowTop">
          <button type="button" className="mkTitleLink mkRowTitle" onClick={p.onTitleClick}>
            {item.title}
          </button>
          <CardStatusBadges item={item} onFilterCategory={p.onFilterCategory} />
        </div>
        <div className="mkRowSub">
          <span className="mkRowSummary">{subText}</span>
        </div>
      </div>
      <div className="mkRowActions">
        <CardStarButton item={item} onStarClick={p.onStarClick} />
        <UseStudioLink slug={item.slug} className="mkBtn mkBtnXs mkBtnPrimary">
          Use
        </UseStudioLink>
      </div>
    </article>
  );
}

function SoundCard(p: BaseCardViewProps & { showKind?: boolean }) {
  const { item } = p;
  const description =
    describeMatch(item) || item.summary || item.playHint || buildItemStatPills(item).join(" · ");
  return (
    <article
      className={`mkCard mkSoundCard ${p.isPlaying ? "is-playing" : ""}`}
      data-slug={item.slug}
    >
      <CardPlayButton
        item={item}
        isPlaying={p.isPlaying}
        isLoading={p.isLoading}
        onPlay={p.onPlay}
      />
      <div className="mkSoundInfo">
        <div className="mkSoundTitle">
          <button type="button" className="mkTitleLink" onClick={p.onTitleClick}>
            {item.title}
          </button>
          {item.isOfficial ? (
            <VerifiedIcon />
          ) : (
            <span className="mkAuthorText">@{item.authorHandle}</span>
          )}
          {p.showKind && (
            <span className={`mkKindBadge mkKindMini kind-${item.kind}`}>
              {kindSingularLabel(item.kind)}
            </span>
          )}
          {p.onFilterCategory && (
            <CardCategoryChip category={item.category} onFilterCategory={p.onFilterCategory} />
          )}
          <ItemStatus item={item} />
        </div>
        <p>{description}</p>
      </div>
      <CardStarButton item={item} onStarClick={p.onStarClick} />
      <UseStudioLink slug={item.slug} className="mkBtn mkBtnSm mkBtnGhost">
        Use ↗
      </UseStudioLink>
    </article>
  );
}

export function MarketCard({
  item,
  audio,
  variant = "card",
  showKind,
  onOpenDetail,
  onToggleStar,
  onFilterCategory,
}: MarketCardProps) {
  const previewKey = `item:${item.slug}`;
  const isPlaying = audio.playingKey === previewKey;
  const isLoading = audio.loadingKey === previewKey;
  const useHref = buildUseInVoltafloraUrl(item.slug);

  const handlePlay = useCardPlayCallback(audio, item, previewKey, useHref);
  const handleTitleClick = useCallback(() => onOpenDetail(item.slug), [item.slug, onOpenDetail]);
  const handleStarClick = useCallback(() => onToggleStar(item), [item, onToggleStar]);

  const controls = {
    item,
    isPlaying,
    isLoading,
    onPlay: handlePlay,
    onTitleClick: handleTitleClick,
    onStarClick: handleStarClick,
    onFilterCategory,
  };
  return variant === "row" ? (
    <DrawerRowCard {...controls} />
  ) : (
    <SoundCard {...controls} showKind={showKind} />
  );
}

export function MarketCardSkeleton({ variant = "card" }: { variant?: "card" | "row" }) {
  if (variant === "row") {
    return (
      <div className="mkSkeletonRow" aria-hidden="true">
        <div className="mkSkelCircle" />
        <div className="mkRowMain">
          <div className="mkSkelLine w55" />
          <div className="mkSkelLine w95" />
        </div>
        <div className="mkSkelBtn" />
      </div>
    );
  }
  return (
    <div className="mkSkeletonCard mkSkeletonCard-compact" aria-hidden="true">
      <div className="mkCardTopLine">
        <div className="mkSkelCircle" />
        <div className="mkCardTitleStack">
          <div className="mkSkelLine w70" />
          <div className="mkSkelLine w55" />
        </div>
      </div>
      <div className="mkSkelLine w95" />
    </div>
  );
}
