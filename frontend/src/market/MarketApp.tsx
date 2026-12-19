import { useCallback, useState } from "react";
import type { CatalogItemDetail } from "../catalog/types";
import { MarketCard } from "./MarketCard";
import { MarketDetail } from "./MarketDetail";
import { MarketKindBar, MarketSidebar } from "./MarketFacets";
import { MarketHeader } from "./MarketHeader";
import { MarketPublishModal } from "./MarketPublishModal";
import { useMarketAudio, type MarketAudioController } from "./useMarketAudio";
import { useMarketCatalog } from "./useMarketCatalog";

interface BrowseContentProps {
  cat: ReturnType<typeof useMarketCatalog>;
  audio: MarketAudioController;
  onToggleModule: (slug: string) => void;
}

function BrowseContent({ cat, audio, onToggleModule }: BrowseContentProps) {
  const { query, items, total, facets, updateQuery, openDetail, handleStarItem } = cat;

  const handleSelectCat = useCallback(
    (c: string) => {
      const same = query.category?.toLowerCase() === c.toLowerCase();
      updateQuery({ category: same ? undefined : c, offset: 0 });
    },
    [query.category, updateQuery]
  );

  const handleSelectTag = useCallback(
    (t: string) => updateQuery({ tag: query.tag === t ? undefined : t, offset: 0 }),
    [query.tag, updateQuery]
  );

  const handleClear = useCallback(
    () =>
      updateQuery({
        q: "",
        kind: "all",
        category: undefined,
        tag: undefined,
        modules: [],
        author: undefined,
        offset: 0,
      }),
    [updateQuery]
  );

  return (
    <div className="mkBrowseLayout">
      <MarketSidebar
        query={query}
        facets={facets}
        onToggleModule={onToggleModule}
        onSelectCategory={handleSelectCat}
        onSelectTag={handleSelectTag}
        onClearFilters={handleClear}
      />

      <section aria-label="Catalog items">
        <div className="mkResultsHeader">
          <span>
            {total} {total === 1 ? "item" : "items"}
          </span>
        </div>

        {items.length > 0 ? (
          <div className="mkGrid">
            {items.map((item) => (
              <MarketCard
                key={item.id}
                item={item}
                audio={audio}
                onOpenDetail={openDetail}
                onToggleStar={handleStarItem}
                onFilterModule={onToggleModule}
              />
            ))}
          </div>
        ) : (
          <div className="mkEmptyState">
            No matching items found. Try clearing a module or search filter.
          </div>
        )}
      </section>
    </div>
  );
}

function AudioStatusBanner({ audio }: { audio: MarketAudioController }) {
  if (!audio.statusMessage) return null;
  return (
    <div className={audio.isError ? "mkAudioBanner error" : "mkAudioBanner"} role="status">
      <span>{audio.statusMessage}</span>
      {audio.playingKey && (
        <button type="button" className="mkBtn mkBtnSm" onClick={audio.stop}>
          Stop Audio
        </button>
      )}
    </div>
  );
}

function MarketMainBody({
  cat,
  audio,
  onToggleModule,
  onDetailStar,
  onDeleted,
}: {
  cat: ReturnType<typeof useMarketCatalog>;
  audio: MarketAudioController;
  onToggleModule: (slug: string) => void;
  onDetailStar: () => void;
  onDeleted: () => void;
}) {
  return (
    <main className="mkMain">
      {cat.errorText && <div className="mkEmptyState">{cat.errorText}</div>}
      {cat.activeSlug && cat.detail && (
        <MarketDetail
          detail={cat.detail}
          audio={audio}
          onBack={cat.navigateHome}
          onOpenDetail={cat.openDetail}
          onFilterModule={onToggleModule}
          onToggleStar={onDetailStar}
          onUpdated={cat.setDetail}
          onDeleted={onDeleted}
        />
      )}
      {!cat.activeSlug && !cat.errorText && (
        <BrowseContent cat={cat} audio={audio} onToggleModule={onToggleModule} />
      )}
    </main>
  );
}

export function MarketApp() {
  const audio = useMarketAudio();
  const cat = useMarketCatalog(audio);
  const [publishOpen, setPublishOpen] = useState(false);

  const handleSearch = useCallback((q: string) => cat.updateQuery({ q, offset: 0 }), [cat]);

  const handleToggleModule = useCallback(
    (slug: string) => {
      const cur = new Set(cat.query.modules ?? []);
      if (cur.has(slug)) cur.delete(slug);
      else cur.add(slug);
      cat.updateQuery({ modules: [...cur], offset: 0 });
    },
    [cat]
  );

  const handleDetailStar = useCallback(() => {
    if (cat.detail) void cat.handleStarItem(cat.detail.item);
  }, [cat]);

  const handleOpenPublish = useCallback(() => setPublishOpen(true), []);
  const handleClosePublish = useCallback(() => setPublishOpen(false), []);

  const handlePublished = useCallback(
    (created: CatalogItemDetail) => {
      setPublishOpen(false);
      cat.bumpReload();
      cat.openDetail(created.item.slug);
    },
    [cat]
  );

  const handleDeleted = useCallback(() => {
    cat.bumpReload();
    cat.navigateHome();
  }, [cat]);

  return (
    <div className="mkShell">
      <MarketHeader
        searchQuery={cat.query.q ?? ""}
        onSearchChange={handleSearch}
        onNavigateHome={cat.navigateHome}
        onOpenPublish={handleOpenPublish}
      />
      <AudioStatusBanner audio={audio} />
      {!cat.activeSlug && (
        <MarketKindBar query={cat.query} facets={cat.facets} onUpdateQuery={cat.updateQuery} />
      )}
      <MarketMainBody
        cat={cat}
        audio={audio}
        onToggleModule={handleToggleModule}
        onDetailStar={handleDetailStar}
        onDeleted={handleDeleted}
      />
      {publishOpen && (
        <MarketPublishModal
          audio={audio}
          onClose={handleClosePublish}
          onPublished={handlePublished}
        />
      )}
    </div>
  );
}
