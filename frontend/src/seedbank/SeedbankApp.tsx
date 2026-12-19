import { useCallback, useState } from "react";
import type { CatalogItemDetail } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { useMarketBridge } from "./seedbankBridge";
import { MarketCard, MarketCardSkeleton } from "./SeedbankCard";
import { MarketDepartments, MarketSpotlight } from "./SeedbankDepartments";
import { MarketDetail, MarketDetailSkeleton } from "./SeedbankDetail";
import { MarketResultsToolbar, MarketSidebar } from "./SeedbankFacets";
import { MarketHeader } from "./SeedbankHeader";
import { MarketPlayerDock } from "./SeedbankPlayerDock";
import { MarketPublishModal } from "./SeedbankPublishModal";
import { useMarketAudio, type MarketAudioController } from "./useSeedbankAudio";
import { useMarketCatalog } from "./useSeedbankCatalog";

const SKELETON_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-5", "sk-6"];

export interface MarketAppProps {
  mode?: "drawer" | "full";
}

interface BrowseContentProps {
  mode: "drawer" | "full";
  cat: ReturnType<typeof useMarketCatalog>;
  audio: MarketAudioController;
  onToggleModule: (slug: string) => void;
}

function BrowseResultsGrid({
  cat,
  audio,
  onToggleModule,
  onClear,
}: Omit<BrowseContentProps, "mode"> & { onClear: () => void }) {
  if (cat.isInitialLoading && cat.items.length === 0) {
    return (
      <div className="mkGrid">
        {SKELETON_KEYS.map((key) => (
          <MarketCardSkeleton key={key} />
        ))}
      </div>
    );
  }
  if (cat.items.length === 0) {
    return (
      <div className="mkEmptyState">
        <strong>No matching soundware found</strong>
        <p>Try clearing a module, tag, or search filter to explore more of the catalog.</p>
        <button type="button" className="mkBtn mkBtnPrimary" onClick={onClear}>
          Reset all filters
        </button>
      </div>
    );
  }
  return (
    <div className="mkGrid">
      {cat.items.map((item) => (
        <MarketCard
          key={item.id}
          item={item}
          audio={audio}
          onOpenDetail={cat.openDetail}
          onToggleStar={cat.handleStarItem}
          onFilterModule={onToggleModule}
        />
      ))}
    </div>
  );
}

function BrowseContent({ mode, cat, audio, onToggleModule }: BrowseContentProps) {
  const { query, total, facets, showSpotlight, spotlight, updateQuery, openDetail } = cat;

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
        scope: "all",
        author: undefined,
        offset: 0,
      }),
    [updateQuery]
  );

  return (
    <>
      {showSpotlight && (
        <MarketSpotlight items={spotlight} audio={audio} onOpenDetail={openDetail} />
      )}

      <div
        className={mode === "drawer" ? "mkBrowseLayout mkBrowseLayout-drawer" : "mkBrowseLayout"}
      >
        {mode === "full" && (
          <MarketSidebar
            query={query}
            facets={facets}
            onUpdateQuery={updateQuery}
            onToggleModule={onToggleModule}
            onSelectCategory={handleSelectCat}
            onSelectTag={handleSelectTag}
            onClearFilters={handleClear}
          />
        )}

        <section className="mkResultsColumn" aria-label="Catalog items">
          <MarketResultsToolbar
            query={query}
            total={total}
            onUpdateQuery={updateQuery}
            onToggleModule={onToggleModule}
            onClearFilters={handleClear}
          />
          <BrowseResultsGrid
            cat={cat}
            audio={audio}
            onToggleModule={onToggleModule}
            onClear={handleClear}
          />
        </section>
      </div>
    </>
  );
}

function MarketMainBody({
  mode,
  cat,
  audio,
  onToggleModule,
  onDetailStar,
  onDeleted,
}: {
  mode: "drawer" | "full";
  cat: ReturnType<typeof useMarketCatalog>;
  audio: MarketAudioController;
  onToggleModule: (slug: string) => void;
  onDetailStar: () => void;
  onDeleted: () => void;
}) {
  const handleBackToKind = useCallback(
    (kind: ShareDocumentKind) => cat.updateQuery({ kind, category: undefined, offset: 0 }),
    [cat]
  );

  if (cat.errorText) {
    return (
      <main className="mkMain">
        <div className="mkEmptyState">{cat.errorText}</div>
      </main>
    );
  }
  if (cat.activeSlug) {
    return (
      <main className="mkMain">
        {cat.detail ? (
          <MarketDetail
            detail={cat.detail}
            audio={audio}
            onBack={cat.navigateHome}
            onBackToKind={handleBackToKind}
            onOpenDetail={cat.openDetail}
            onFilterModule={onToggleModule}
            onToggleStar={onDetailStar}
            onUpdated={cat.setDetail}
            onDeleted={onDeleted}
          />
        ) : (
          <MarketDetailSkeleton />
        )}
      </main>
    );
  }
  return (
    <main className="mkMain">
      <BrowseContent mode={mode} cat={cat} audio={audio} onToggleModule={onToggleModule} />
    </main>
  );
}

export function MarketApp({ mode = "full" }: MarketAppProps) {
  const bridge = useMarketBridge();
  const audio = useMarketAudio();
  const cat = useMarketCatalog(audio, mode, bridge.drawerTarget, bridge.targetVersion);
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
    <div className={mode === "drawer" ? "mkShell mkShell-drawer" : "mkShell mkShell-full"}>
      <MarketHeader
        mode={mode}
        studioBooted={bridge.studioBooted}
        activeSlug={cat.activeSlug}
        drawerTarget={bridge.drawerTarget}
        searchQuery={cat.query.q ?? ""}
        isFetching={cat.isFetchingList}
        onSearchChange={handleSearch}
        onNavigateHome={cat.navigateHome}
        onOpenPublish={handleOpenPublish}
      />
      {!cat.activeSlug && (
        <MarketDepartments
          mode={mode}
          query={cat.query}
          facets={cat.facets}
          onUpdateQuery={cat.updateQuery}
        />
      )}
      <MarketMainBody
        mode={mode}
        cat={cat}
        audio={audio}
        onToggleModule={handleToggleModule}
        onDetailStar={handleDetailStar}
        onDeleted={handleDeleted}
      />
      <MarketPlayerDock audio={audio} activeSlug={cat.activeSlug} onOpenDetail={cat.openDetail} />
      {publishOpen && (
        <MarketPublishModal
          audio={audio}
          studioBooted={bridge.studioBooted}
          onClose={handleClosePublish}
          onPublished={handlePublished}
        />
      )}
    </div>
  );
}
