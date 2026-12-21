import { useInfiniteQuery } from "@tanstack/react-query";
import type { CatalogFacets, CatalogItemSummary } from "../catalog/types";
import { catalogBrowse } from "../catalog/client";
import { offersCategoryGrouping } from "./format";
import { categoryTone } from "./artworkData";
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

function groupPatches(items: CatalogItemSummary[], categories: CatalogFacets["categories"]) {
  // Use the administrator's category order, retaining featured order within each group.
  // Include categories outside the facet limit and patches without a category.
  const groups = new Map(categories.map((b) => [b.value, [] as CatalogItemSummary[]]));
  for (const item of items) {
    const group = groups.get(item.category);
    if (group) group.push(item);
    else groups.set(item.category, [item]);
  }
  return groups;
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
  onClear,
}: BrowseContentProps & {
  items: CatalogItemSummary[];
  facets: CatalogFacets;
  isPending: boolean;
  onSelectCategory: (category: string) => void;
  onClear: () => void;
}) {
  const query = useMarketStore((s) => s.query);
  const grouped = offersCategoryGrouping(mode, query) && query.sort === "featured";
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

  const renderItem = (item: CatalogItemSummary) => (
    <MarketCard
      key={item.id}
      item={item}
      audio={audio}
      variant={variant}
      showKind={!query.kind || query.kind === "all"}
      onOpenDetail={openDetail}
      onToggleStar={toggleStar}
      onFilterCategory={grouped ? undefined : onSelectCategory}
    />
  );
  if (!grouped) return <div className={gridClass}>{items.map(renderItem)}</div>;

  const groups = groupPatches(items, facets.categories);
  return (
    <div className="mkSoundGroups">
      {Array.from(
        groups,
        ([category, patches], index) =>
          patches.length > 0 && (
            <section key={category} className={`mkSoundGroup ${categoryTone(index)}`}>
              <h3>{category || "Uncategorized"}</h3>
              <div className="mkGrid">{patches.map(renderItem)}</div>
            </section>
          )
      )}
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
