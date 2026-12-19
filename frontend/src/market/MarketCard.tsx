import { useCallback, type MouseEvent } from "react";
import { fetchCatalogItemDocument } from "../catalog/client";
import { buildUseInVoltafloraUrl } from "../catalog/config";
import type { CatalogItemSummary, ModuleBadge } from "../catalog/types";
import { buildItemStatPills, kindSingularLabel } from "./format";
import type { MarketAudioController } from "./useMarketAudio";

export interface MarketCardProps {
  item: CatalogItemSummary;
  audio: MarketAudioController;
  onOpenDetail: (slug: string) => void;
  onToggleStar: (item: CatalogItemSummary) => void;
  onFilterModule: (slug: string) => void;
}

function CardHeaderRow({ item, onStar }: { item: CatalogItemSummary; onStar: () => void }) {
  return (
    <div className="mkCardTop">
      <div className="mkBadgeRow">
        <span className={`mkKindBadge kind-${item.kind}`}>{kindSingularLabel(item.kind)}</span>
        <span className="mkAuthorText">
          {item.isOfficial ? "Voltaflora" : `@${item.authorHandle}`}
        </span>
        {item.visibility === "private" && <span className="mkPrivatePill">Private</span>}
      </div>
      <button
        type="button"
        className="mkStarBtn"
        aria-pressed={item.starred}
        aria-label={`Star ${item.title}`}
        onClick={onStar}
      >
        <span>★</span>
        <span>{item.starCount}</span>
      </button>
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
  return (
    <div className="mkModuleChips">
      {modules.slice(0, 5).map((mod) => (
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
    </div>
  );
}

export function MarketCard({
  item,
  audio,
  onOpenDetail,
  onToggleStar,
  onFilterModule,
}: MarketCardProps) {
  const previewKey = `item:${item.slug}`;
  const isPlaying = audio.playingKey === previewKey;
  const stats = buildItemStatPills(item);
  const useHref = buildUseInVoltafloraUrl(item.slug);

  const handlePlay = useCallback(() => {
    audio.toggle(
      previewKey,
      item.title,
      () =>
        fetchCatalogItemDocument(item.slug, {
          expectedSha256: item.rootSha256,
          titleOverride: item.title,
        }),
      item.auditionStyle || "Keys"
    );
  }, [audio, item.auditionStyle, item.rootSha256, item.slug, item.title, previewKey]);

  const handleTitleClick = useCallback(() => onOpenDetail(item.slug), [item.slug, onOpenDetail]);
  const handleStarClick = useCallback(() => onToggleStar(item), [item, onToggleStar]);

  return (
    <article className="mkCard" data-slug={item.slug}>
      <CardHeaderRow item={item} onStar={handleStarClick} />

      <div className="mkCardTitleRow">
        <button
          type="button"
          className={isPlaying ? "mkPlayBtn playing" : "mkPlayBtn"}
          aria-label={isPlaying ? `Stop ${item.title}` : `Preview ${item.title}`}
          onClick={handlePlay}
        >
          {isPlaying ? "■" : "▶"}
        </button>
        <button type="button" className="mkTitleLink" onClick={handleTitleClick}>
          {item.title}
        </button>
      </div>

      <p className="mkSummary">{item.summary || item.playHint || item.category}</p>

      <div className="mkStatsRow">
        {stats.slice(0, 4).map((pill) => (
          <span key={pill} className="mkStatPill">
            {pill}
          </span>
        ))}
      </div>

      <CardModuleRow modules={item.modules} onFilterModule={onFilterModule} />

      <div className="mkCardFooter">
        <button type="button" className="mkBtn mkBtnSm" onClick={handleTitleClick}>
          Inspect
        </button>
        <a className="mkBtn mkBtnSm mkBtnPrimary" href={useHref}>
          Use in Voltaflora
        </a>
      </div>
    </article>
  );
}
