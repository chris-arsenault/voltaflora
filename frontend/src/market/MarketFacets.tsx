import { useCallback, useMemo, type ChangeEvent, type MouseEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import type { CatalogFacets, CatalogQuery, FacetBucket } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/shareRegistry";
import { KIND_TABS } from "./format";

export interface MarketKindBarProps {
  query: CatalogQuery;
  facets: CatalogFacets;
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
}

export function MarketKindBar({ query, facets, onUpdateQuery }: MarketKindBarProps) {
  const auth = useCatalogAuth();
  const activeKind = query.kind ?? "all";
  const countMap = new Map(facets.kinds.map((b) => [b.value, b.count]));
  const totalKinds = facets.kinds.reduce((acc, b) => acc + b.count, 0);

  const handleKindClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const k = e.currentTarget.dataset.kind as ShareDocumentKind | "all";
      onUpdateQuery({ kind: k, category: undefined, offset: 0 });
    },
    [onUpdateQuery]
  );

  const handleScopeChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      onUpdateQuery({ scope: e.target.value as CatalogQuery["scope"], offset: 0 });
    },
    [onUpdateQuery]
  );

  const handleSortChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      onUpdateQuery({ sort: e.target.value as CatalogQuery["sort"], offset: 0 });
    },
    [onUpdateQuery]
  );

  return (
    <div className="mkKindBar">
      <div className="mkKindTabs" role="group" aria-label="Document kinds">
        {KIND_TABS.map((tab) => {
          const count = tab.value === "all" ? totalKinds : (countMap.get(tab.value) ?? 0);
          return (
            <button
              key={tab.value}
              type="button"
              className="mkKindTab"
              data-kind={tab.value}
              aria-pressed={activeKind === tab.value}
              onClick={handleKindClick}
            >
              <span>{tab.label}</span>
              <small>{count}</small>
            </button>
          );
        })}
      </div>

      <div className="mkScopeSort">
        <select
          aria-label="Catalog scope"
          value={query.scope ?? "all"}
          onChange={handleScopeChange}
        >
          <option value="all">All shared</option>
          <option value="official">Official Voltaflora</option>
          <option value="community">Community shared</option>
          {auth.authenticated && <option value="mine">My saved (private &amp; shared)</option>}
          {auth.authenticated && <option value="starred">Starred favorites</option>}
        </select>

        <select
          aria-label="Sort order"
          value={query.sort ?? "featured"}
          onChange={handleSortChange}
        >
          <option value="featured">Sort: Featured</option>
          <option value="popular">Sort: Most starred</option>
          <option value="newest">Sort: Newest</option>
          <option value="title">Sort: Title (A–Z)</option>
        </select>
      </div>
    </div>
  );
}

interface FacetChipSectionProps {
  title: string;
  buckets: FacetBucket[];
  prefix?: string;
  isSelected: (value: string) => boolean;
  onSelect: (value: string) => void;
}

function FacetChipSection({
  title,
  buckets,
  prefix = "",
  isSelected,
  onSelect,
}: FacetChipSectionProps) {
  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const val = e.currentTarget.dataset.val;
      if (val) onSelect(val);
    },
    [onSelect]
  );
  if (buckets.length === 0) return null;
  return (
    <div className="mkFacetGroup">
      <p className="mkFacetTitle">{title}</p>
      <div className="mkFacetList">
        {buckets.map((b) => (
          <button
            key={b.value}
            type="button"
            className="mkChip"
            data-val={b.value}
            aria-pressed={isSelected(b.value)}
            onClick={handleClick}
          >
            <span>
              {prefix}
              {b.label}
            </span>
            <small>{b.count}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

export interface MarketSidebarProps {
  query: CatalogQuery;
  facets: CatalogFacets;
  onToggleModule: (slug: string) => void;
  onSelectCategory: (category: string) => void;
  onSelectTag: (tag: string) => void;
  onClearFilters: () => void;
}

function hasAnyFilter(q: CatalogQuery): boolean {
  if (q.q || q.category || q.tag || q.author) return true;
  if (q.kind && q.kind !== "all") return true;
  return Boolean(q.modules && q.modules.length > 0);
}

export function MarketSidebar({
  query,
  facets,
  onToggleModule,
  onSelectCategory,
  onSelectTag,
  onClearFilters,
}: MarketSidebarProps) {
  const selectedModules = useMemo(() => new Set(query.modules ?? []), [query.modules]);
  const isCatSelected = useCallback(
    (val: string) => query.category?.toLowerCase() === val.toLowerCase(),
    [query.category]
  );
  const isModSelected = useCallback((val: string) => selectedModules.has(val), [selectedModules]);
  const isTagSelected = useCallback((val: string) => query.tag === val, [query.tag]);

  return (
    <aside className="mkSidebar" aria-label="Catalog filters">
      {hasAnyFilter(query) && (
        <button type="button" className="mkBtn mkBtnSm" onClick={onClearFilters}>
          Reset filters
        </button>
      )}
      <FacetChipSection
        title="Categories"
        buckets={facets.categories}
        isSelected={isCatSelected}
        onSelect={onSelectCategory}
      />
      <FacetChipSection
        title="Modules inside"
        buckets={facets.modules.slice(0, 20)}
        isSelected={isModSelected}
        onSelect={onToggleModule}
      />
      <FacetChipSection
        title="Tags"
        buckets={facets.tags.slice(0, 18)}
        prefix="#"
        isSelected={isTagSelected}
        onSelect={onSelectTag}
      />
    </aside>
  );
}
