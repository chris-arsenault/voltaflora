import { useCallback, useState } from "react";
import type { CatalogItemDetail, CatalogTag } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { openImportSheet, openPinVersionModal, useMarketBridge } from "./seedbankBridge";
import { MyStudioPanel } from "./MyStudioPanel";
import { MarketCard, MarketCardSkeleton } from "./SeedbankCard";
import { SeedbankCategoryAdminModal } from "./SeedbankCategoryAdminModal";
import { MarketDepartments, MarketSpotlight } from "./SeedbankDepartments";
import { MarketDetail, MarketDetailSkeleton } from "./SeedbankDetail";
import { DrawerFilterStrip } from "./SeedbankDrawerFilters";
import { MarketResultsToolbar, MarketSidebar } from "./SeedbankFacets";
import { MarketHeader } from "./SeedbankHeader";
import { MarketPlayerDock } from "./SeedbankPlayerDock";
import { MarketPublishModal } from "./SeedbankPublishModal";
import { useMarketAudio, type MarketAudioController } from "./useSeedbankAudio";
import { useBrowseFilterHandlers, useCatalogTagMap } from "./useCatalogTaxonomy";
import { useMarketCatalog } from "./useSeedbankCatalog";

const SKELETON_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-5", "sk-6"];

export interface MarketAppProps {
  mode?: "drawer" | "full";
}

interface BrowseContentProps {
  mode: "drawer" | "full";
  cat: ReturnType<typeof useMarketCatalog>;
  audio: MarketAudioController;
  tagMap: Map<string, CatalogTag>;
  onToggleModule: (slug: string) => void;
}

function BrowseResultsGrid({
  cat,
  audio,
  tagMap,
  onToggleModule,
  onSelectCategory,
  onToggleTag,
  onClear,
}: Omit<BrowseContentProps, "mode"> & {
  onSelectCategory: (category: string) => void;
  onToggleTag: (slug: string) => void;
  onClear: () => void;
}) {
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
  const hasMore = cat.items.length < cat.total;
  return (
    <>
      <div className="mkGrid">
        {cat.items.map((item) => (
          <MarketCard
            key={item.id}
            item={item}
            audio={audio}
            tagMap={tagMap}
            onOpenDetail={cat.openDetail}
            onToggleStar={cat.handleStarItem}
            onFilterModule={onToggleModule}
            onFilterCategory={onSelectCategory}
            onFilterTag={onToggleTag}
          />
        ))}
      </div>
      {hasMore && (
        <div className="mkLoadMoreWrap">
          <button
            type="button"
            className="mkBtn"
            disabled={cat.isLoadingMore}
            onClick={() => void cat.loadMore()}
          >
            {cat.isLoadingMore
              ? "Loading more…"
              : `Load more (showing ${cat.items.length} of ${cat.total})`}
          </button>
        </div>
      )}
    </>
  );
}

function BrowseContent({ mode, cat, audio, tagMap, onToggleModule }: BrowseContentProps) {
  const { query, total, facets, showSpotlight, spotlight, updateQuery, openDetail } = cat;
  const f = useBrowseFilterHandlers(query, updateQuery);
  const activeCatDesc = query.category
    ? facets.categories.find((b) => b.value.toLowerCase() === query.category?.toLowerCase())
        ?.description
    : undefined;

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
            onToggleGenerator={f.handleToggleGen}
            onToggleControl={f.handleToggleCtrl}
            onSelectCategory={f.handleSelectCat}
            onToggleTag={f.handleToggleTag}
            onSelectModuleCategory={f.handleSelectModCat}
            onSelectModuleTag={f.handleSelectModTag}
            onClearFilters={f.handleClear}
          />
        )}

        <section className="mkResultsColumn" aria-label="Catalog items">
          <MarketResultsToolbar
            query={query}
            total={total}
            activeCategoryDescription={activeCatDesc}
            onUpdateQuery={updateQuery}
            onToggleModule={onToggleModule}
            onToggleGenerator={f.handleToggleGen}
            onToggleControl={f.handleToggleCtrl}
            onToggleTag={f.handleToggleTag}
            onClearFilters={f.handleClear}
          />
          {mode === "drawer" && (
            <DrawerFilterStrip
              query={query}
              facets={facets}
              onUpdateQuery={updateQuery}
              onSelectCategory={f.handleSelectCat}
              onToggleModule={onToggleModule}
              onToggleGenerator={f.handleToggleGen}
              onToggleControl={f.handleToggleCtrl}
              onHasControl={f.handleHasControl}
              onToggleTag={f.handleToggleTag}
              onSelectModuleCategory={f.handleSelectModCat}
              onSelectModuleTag={f.handleSelectModTag}
            />
          )}
          <BrowseResultsGrid
            cat={cat}
            audio={audio}
            tagMap={tagMap}
            onToggleModule={onToggleModule}
            onSelectCategory={f.handleSelectCat}
            onToggleTag={f.handleToggleTag}
            onClear={f.handleClear}
          />
        </section>
      </div>
    </>
  );
}

function useDetailCallbacks(cat: ReturnType<typeof useMarketCatalog>) {
  return {
    backToKind: useCallback(
      (kind: ShareDocumentKind) => cat.updateQuery({ kind, category: undefined, offset: 0 }),
      [cat]
    ),
    backToCategory: useCallback(
      (kind: ShareDocumentKind, category: string) => cat.updateQuery({ kind, category, offset: 0 }),
      [cat]
    ),
    filterTag: useCallback((slug: string) => cat.updateQuery({ tags: [slug], offset: 0 }), [cat]),
    filterModuleCategory: useCallback(
      (moduleCategory: string) => cat.updateQuery({ moduleCategory, offset: 0 }),
      [cat]
    ),
  };
}

function MarketMainBody({
  mode,
  cat,
  audio,
  tagMap,
  onToggleModule,
  onDetailStar,
  onDeleted,
}: {
  mode: "drawer" | "full";
  cat: ReturnType<typeof useMarketCatalog>;
  audio: MarketAudioController;
  tagMap: Map<string, CatalogTag>;
  onToggleModule: (slug: string) => void;
  onDetailStar: () => void;
  onDeleted: () => void;
}) {
  const dcb = useDetailCallbacks(cat);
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
            onBackToKind={dcb.backToKind}
            onBackToCategory={dcb.backToCategory}
            onOpenDetail={cat.openDetail}
            onFilterModule={onToggleModule}
            onFilterModuleCategory={dcb.filterModuleCategory}
            onFilterTag={dcb.filterTag}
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
      <BrowseContent
        mode={mode}
        cat={cat}
        audio={audio}
        tagMap={tagMap}
        onToggleModule={onToggleModule}
      />
    </main>
  );
}

function DrawerOrMarketContent({
  mode,
  isMyStudio,
  cat,
  audio,
  tagMap,
  drawerTarget,
  onToggleModule,
  onDetailStar,
  onDeleted,
}: {
  mode: "drawer" | "full";
  isMyStudio: boolean;
  cat: ReturnType<typeof useMarketCatalog>;
  audio: MarketAudioController;
  tagMap: Map<string, CatalogTag>;
  drawerTarget: ReturnType<typeof useMarketBridge>["drawerTarget"];
  onToggleModule: (slug: string) => void;
  onDetailStar: () => void;
  onDeleted: () => void;
}) {
  if (isMyStudio) {
    return (
      <main className="mkMain">
        <MyStudioPanel
          searchQuery={cat.query.q ?? ""}
          drawerTarget={drawerTarget}
          audio={audio}
          onOpenPin={openPinVersionModal}
          onOpenImport={openImportSheet}
        />
      </main>
    );
  }
  return (
    <>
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
        tagMap={tagMap}
        onToggleModule={onToggleModule}
        onDetailStar={onDetailStar}
        onDeleted={onDeleted}
      />
    </>
  );
}

function useMarketAppCallbacks(cat: ReturnType<typeof useMarketCatalog>) {
  const [publishOpen, setPublishOpen] = useState(false);
  const [categoriesOpen, setCategoriesOpen] = useState(false);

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

  return {
    publishOpen,
    categoriesOpen,
    handleSearch,
    handleToggleModule,
    handleDetailStar,
    handleOpenPublish: useCallback(() => setPublishOpen(true), []),
    handleClosePublish: useCallback(() => setPublishOpen(false), []),
    handleOpenCategories: useCallback(() => setCategoriesOpen(true), []),
    handleCloseCategories: useCallback(() => setCategoriesOpen(false), []),
    handlePublished,
    handleDeleted,
  };
}

export function MarketApp({ mode = "full" }: MarketAppProps) {
  const bridge = useMarketBridge();
  const audio = useMarketAudio();
  const cat = useMarketCatalog(audio, mode, bridge.drawerTarget, bridge.targetVersion);
  const tagMap = useCatalogTagMap();
  const cb = useMarketAppCallbacks(cat);
  const isMyStudio = mode === "drawer" && bridge.drawerTab === "studio";
  const adminInitialKind: ShareDocumentKind =
    cat.query.kind && cat.query.kind !== "all" ? cat.query.kind : "patch";

  return (
    <div className={mode === "drawer" ? "mkShell mkShell-drawer" : "mkShell mkShell-full"}>
      <MarketHeader
        mode={mode}
        drawerTab={bridge.drawerTab}
        studioBooted={bridge.studioBooted}
        activeSlug={cat.activeSlug}
        drawerTarget={bridge.drawerTarget}
        searchQuery={cat.query.q ?? ""}
        isFetching={cat.isFetchingList}
        onSearchChange={cb.handleSearch}
        onNavigateHome={cat.navigateHome}
        onOpenPublish={cb.handleOpenPublish}
        onOpenCategories={cb.handleOpenCategories}
      />
      <DrawerOrMarketContent
        mode={mode}
        isMyStudio={isMyStudio}
        cat={cat}
        audio={audio}
        tagMap={tagMap}
        drawerTarget={bridge.drawerTarget}
        onToggleModule={cb.handleToggleModule}
        onDetailStar={cb.handleDetailStar}
        onDeleted={cb.handleDeleted}
      />
      <MarketPlayerDock audio={audio} activeSlug={cat.activeSlug} onOpenDetail={cat.openDetail} />
      {cb.publishOpen && (
        <MarketPublishModal
          audio={audio}
          studioBooted={bridge.studioBooted}
          onClose={cb.handleClosePublish}
          onPublished={cb.handlePublished}
        />
      )}
      {cb.categoriesOpen && (
        <SeedbankCategoryAdminModal
          initialKind={adminInitialKind}
          onClose={cb.handleCloseCategories}
          onChanged={cat.bumpReload}
        />
      )}
    </div>
  );
}
