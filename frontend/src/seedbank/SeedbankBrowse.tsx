import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { CatalogFacets, CatalogItemSummary } from "../catalog/types";
import { catalogBrowse } from "../catalog/client";
import { catalogTags } from "../catalog/taxonomyClient";
import { useCatalogAuth } from "../catalog/auth";
import { useMarketStore, updateQuery, toggleModule } from "./marketStore";
import type { MarketAudioController } from "./useSeedbankAudio";
import { useBrowseFilterHandlers } from "./useBrowseFilterHandlers";
import { MarketCard, MarketCardSkeleton } from "./SeedbankCard";
import { MarketDepartments } from "./SeedbankDepartments";
import { DrawerFilterStrip } from "./SeedbankDrawerFilters";
import { MarketResultsToolbar, MarketSidebar } from "./SeedbankFacets";
const EMPTY_FACETS: CatalogFacets = {
  kinds: [],
  categories: [],
  modules: [],
  generators: [],
  controls: [],
  tags: [],
  moduleCategories: [],
  moduleTags: [],
};

const SKELETON_KEYS = ["sk-1", "sk-2", "sk-3", "sk-4", "sk-5", "sk-6"];

interface BrowseContentProps {
  mode: "drawer" | "full";
  audio: MarketAudioController;
  openDetail: (slug: string) => void;
  toggleStar: (item: CatalogItemSummary) => void;
}

function BrowseResultsGrid({
  mode,
  items,
  openDetail,
  toggleStar,
  facets,
  isPending,
  audio,
  onSelectCategory,
  onToggleTag,
  onClear,
}: BrowseContentProps & {
  items: CatalogItemSummary[];
  facets: CatalogFacets;
  isPending: boolean;
  onSelectCategory: (category: string) => void;
  onToggleTag: (slug: string) => void;
  onClear: () => void;
}) {
  const missing =
    mode === "full" &&
    items.some((item) =>
      item.tags.slice(0, 2).some((slug) => !facets.tags.some((t) => t.value === slug))
    );
  const tags = useQuery({ ...catalogTags, enabled: missing });
  const variant = mode === "drawer" ? "row" : "card";
  const gridClass = mode === "drawer" ? "mkGrid mkGrid-rows" : "mkGrid";
  if (isPending && items.length === 0) {
    return (
      <div className={gridClass}>
        {SKELETON_KEYS.map((key) => (
          <MarketCardSkeleton key={key} variant={variant} />
        ))}
      </div>
    );
  }
  if (items.length === 0) {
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
    <div className={gridClass}>
      {items.map((item) => (
        <MarketCard
          key={item.id}
          item={item}
          audio={audio}
          variant={variant}
          tagLabels={missing && tags.data ? tags.data.tags : facets.tags}
          onOpenDetail={openDetail}
          onToggleStar={toggleStar}
          onFilterModule={toggleModule}
          onFilterCategory={onSelectCategory}
          onFilterTag={onToggleTag}
        />
      ))}
    </div>
  );
}

function ResultsFilters({
  mode,
  total,
  facets,
  f,
}: {
  mode: "drawer" | "full";
  total: number;
  facets: CatalogFacets;
  f: ReturnType<typeof useBrowseFilterHandlers>;
}) {
  const query = useMarketStore((s) => s.query);
  const activeCatDesc = query.category
    ? facets.categories.find((b) => b.value.toLowerCase() === query.category?.toLowerCase())
        ?.description
    : undefined;

  return (
    <>
      <MarketResultsToolbar
        mode={mode}
        query={query}
        total={total}
        activeCategoryDescription={activeCatDesc}
        onUpdateQuery={updateQuery}
        onToggleModule={toggleModule}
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
          onToggleModule={toggleModule}
          onToggleGenerator={f.handleToggleGen}
          onToggleControl={f.handleToggleCtrl}
          onHasControl={f.handleHasControl}
          onToggleTag={f.handleToggleTag}
          onSelectModuleCategory={f.handleSelectModCat}
          onSelectModuleTag={f.handleSelectModTag}
        />
      )}
    </>
  );
}
export function BrowseContent(props: BrowseContentProps) {
  const { mode } = props;
  const query = useMarketStore((s) => s.query);
  const viewer = useCatalogAuth((s) => s.sub);
  const browse = useInfiniteQuery(catalogBrowse(query, viewer));
  const { pages } = browse.data ?? { pages: [] };
  const facets = pages[0]?.facets ?? EMPTY_FACETS;
  const total = pages.length ? pages[pages.length - 1].total : 0;
  const items = pages.flatMap((page) => page.items);
  const f = useBrowseFilterHandlers(query, updateQuery);
  return (
    <>
      <MarketDepartments mode={mode} query={query} facets={facets} onUpdateQuery={updateQuery} />
      <main className="mkMain">
        <div
          className={mode === "drawer" ? "mkBrowseLayout mkBrowseLayout-drawer" : "mkBrowseLayout"}
        >
          {mode === "full" && (
            <MarketSidebar
              query={query}
              facets={facets}
              onUpdateQuery={updateQuery}
              onToggleModule={toggleModule}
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
            <ResultsFilters mode={mode} total={total} facets={facets} f={f} />
            {browse.error && <div className="mkEmptyState">{browse.error.message}</div>}
            {!browse.isLoadingError && (
              <BrowseResultsGrid
                {...props}
                items={items}
                facets={facets}
                isPending={browse.isPending}
                onSelectCategory={f.handleSelectCat}
                onToggleTag={f.handleToggleTag}
                onClear={f.handleClear}
              />
            )}
            <LoadMore
              count={items.length}
              total={total}
              hasNextPage={browse.hasNextPage}
              loading={browse.isFetchingNextPage}
              onLoad={browse.fetchNextPage}
            />
          </section>
        </div>
      </main>
    </>
  );
}

function LoadMore({
  count,
  total,
  hasNextPage,
  loading,
  onLoad,
}: {
  count: number;
  total: number;
  hasNextPage: boolean;
  loading: boolean;
  onLoad: () => Promise<unknown>;
}) {
  if (!hasNextPage) return null;
  return (
    <div className="mkLoadMoreWrap">
      <button type="button" className="mkBtn" disabled={loading} onClick={() => void onLoad()}>
        {loading ? "Loading more…" : `Load more (showing ${count} of ${total})`}
      </button>
    </div>
  );
}
