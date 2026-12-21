import { useCallback, type MouseEvent } from "react";
import { fetchCatalogItemDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemSummary, FacetBucket, ModuleBadge } from "../catalog/types";
import { buildItemStatPills, kindSingularLabel } from "./format";
import { PlayIcon, StarIcon, StopIcon, VerifiedIcon } from "./SeedbankIcons";
import { UseStudioLink } from "./UseStudioLink";
import { UnlistedPill } from "./UnlistedPill";
import type { MarketAudioController } from "./useSeedbankAudio";

type CardTags = ReadonlyMap<string, Pick<FacetBucket, "label" | "description" | "group">>;

export interface MarketCardProps {
  item: CatalogItemSummary;
  audio: MarketAudioController;
  variant?: "card" | "row";
  tagMap?: CardTags;
  onOpenDetail: (slug: string) => void;
  onToggleStar: (item: CatalogItemSummary) => void;
  onFilterModule: (slug: string) => void;
  onFilterCategory?: (category: string) => void;
  onFilterTag?: (slug: string) => void;
}

function moduleToneClass(mod: ModuleBadge): string {
  if (mod.capabilities?.isControl) return "mkModuleMini is-ctrl";
  if (mod.capabilities?.isGenerator) return "mkModuleMini is-gen";
  return "mkModuleMini";
}

function hasInternalControl(item: CatalogItemSummary): boolean {
  return (
    (item.kind === "patch" || item.kind === "project") &&
    item.modules.some((m) => m.capabilities?.isControl)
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
    item.rootSha256,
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

function CardInlinePills({
  item,
  tagMap,
  onFilterModule,
  onFilterTag,
}: {
  item: CatalogItemSummary;
  tagMap?: CardTags;
  onFilterModule: (slug: string) => void;
  onFilterTag?: (slug: string) => void;
}) {
  const handleMod = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const slug = e.currentTarget.dataset.mod;
      if (slug) onFilterModule(slug);
    },
    [onFilterModule]
  );
  const handleTag = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const slug = e.currentTarget.dataset.tag;
      if (slug && onFilterTag) onFilterTag(slug);
    },
    [onFilterTag]
  );
  const mods = item.modules.slice(0, 3);
  const tags = item.tags.slice(0, 2);
  if (mods.length === 0 && tags.length === 0) return null;

  return (
    <div className="mkCompactChips">
      {mods.map((mod) => (
        <button
          key={mod.slug}
          type="button"
          className={moduleToneClass(mod)}
          data-mod={mod.slug}
          title={`Filter by ${mod.name} (${mod.family})`}
          onClick={handleMod}
        >
          {mod.name}
        </button>
      ))}
      {tags.map((slug) => {
        const meta = tagMap?.get(slug);
        const label = meta?.label ?? slug;
        const tip = meta?.description
          ? `${meta.group}: ${meta.description}`
          : `Filter by #${label}`;
        return (
          <button
            key={slug}
            type="button"
            className="mkTagInlineBtn"
            data-tag={slug}
            title={tip}
            onClick={handleTag}
          >
            #{label}
          </button>
        );
      })}
    </div>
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
      <span>{item.starCount}</span>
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

function FullCompactCard(
  p: BaseCardViewProps & Pick<MarketCardProps, "tagMap" | "onFilterModule" | "onFilterTag">
) {
  const { item } = p;
  const summary =
    item.summary ||
    item.playHint ||
    buildItemStatPills(item).slice(0, 2).join(" · ") ||
    item.category;

  return (
    <article
      className={`mkCard mkCard-compact ${p.isPlaying ? "is-playing" : ""}`}
      data-slug={item.slug}
    >
      <div className="mkCardTopLine">
        <CardPlayButton
          item={item}
          isPlaying={p.isPlaying}
          isLoading={p.isLoading}
          onPlay={p.onPlay}
        />
        <div className="mkCardTitleStack">
          <button type="button" className="mkTitleLink mkCompactTitle" onClick={p.onTitleClick}>
            {item.title}
          </button>
          <div className="mkCardMetaLine">
            <CardStatusBadges item={item} onFilterCategory={p.onFilterCategory} />
            <span className={item.isOfficial ? "mkAuthorBadge official" : "mkAuthorBadge"}>
              {item.isOfficial && <VerifiedIcon />}
              <span>{item.isOfficial ? "Voltaflora" : `@${item.authorHandle}`}</span>
            </span>
          </div>
        </div>
        <CardStarButton item={item} onStarClick={p.onStarClick} />
      </div>
      <p className="mkCompactSummary">{summary}</p>
      <div className="mkCardBottomBar">
        <CardInlinePills
          item={item}
          tagMap={p.tagMap}
          onFilterModule={p.onFilterModule}
          onFilterTag={p.onFilterTag}
        />
        <div className="mkCardBottomActions">
          <button type="button" className="mkBtn mkBtnXs mkBtnGhost" onClick={p.onTitleClick}>
            Inspect
          </button>
          <UseStudioLink slug={item.slug} className="mkBtn mkBtnXs mkBtnPrimary">
            Use ↗
          </UseStudioLink>
        </div>
      </div>
    </article>
  );
}

export function MarketCard({
  item,
  audio,
  variant = "card",
  tagMap,
  onOpenDetail,
  onToggleStar,
  onFilterModule,
  onFilterCategory,
  onFilterTag,
}: MarketCardProps) {
  const previewKey = `item:${item.slug}`;
  const isPlaying = audio.playingKey === previewKey;
  const isLoading = audio.loadingKey === previewKey;
  const useHref = buildUseInVoltafloraUrl(item.slug);

  const handlePlay = useCardPlayCallback(audio, item, previewKey, useHref);
  const handleTitleClick = useCallback(() => onOpenDetail(item.slug), [item.slug, onOpenDetail]);
  const handleStarClick = useCallback(() => onToggleStar(item), [item, onToggleStar]);

  if (variant === "row") {
    return (
      <DrawerRowCard
        item={item}
        isPlaying={isPlaying}
        isLoading={isLoading}
        onPlay={handlePlay}
        onTitleClick={handleTitleClick}
        onStarClick={handleStarClick}
        onFilterCategory={onFilterCategory}
      />
    );
  }

  return (
    <FullCompactCard
      item={item}
      tagMap={tagMap}
      isPlaying={isPlaying}
      isLoading={isLoading}
      onPlay={handlePlay}
      onTitleClick={handleTitleClick}
      onStarClick={handleStarClick}
      onFilterModule={onFilterModule}
      onFilterCategory={onFilterCategory}
      onFilterTag={onFilterTag}
    />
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
