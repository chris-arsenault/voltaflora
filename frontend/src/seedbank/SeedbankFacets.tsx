import { useCallback, useMemo, type ChangeEvent, type MouseEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import type { CatalogFacets, CatalogQuery, FacetBucket } from "../catalog/types";
import { DEPARTMENTS } from "./artworkData";
import { hasAnyFilter, hasRefinementTokens } from "./format";

interface ScopeEntry {
  value: NonNullable<CatalogQuery["scope"]>;
  label: string;
  authOnly?: boolean;
}

const SCOPE_ENTRIES: ScopeEntry[] = [
  { value: "all", label: "All Shared Soundware" },
  { value: "official", label: "Official Voltaflora" },
  { value: "community", label: "Community Creations" },
  { value: "mine", label: "My Saved Library", authOnly: true },
  { value: "starred", label: "Starred Favorites", authOnly: true },
];

function ScopeDirectory({
  scope,
  authenticated,
  onSelectScope,
}: {
  scope: NonNullable<CatalogQuery["scope"]>;
  authenticated: boolean;
  onSelectScope: (next: NonNullable<CatalogQuery["scope"]>) => void;
}) {
  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const val = e.currentTarget.dataset.scope as NonNullable<CatalogQuery["scope"]>;
      if (val) onSelectScope(val);
    },
    [onSelectScope]
  );

  return (
    <div className="mkFacetGroup">
      <p className="mkFacetTitle">Collections</p>
      <div className="mkDirList">
        {SCOPE_ENTRIES.filter((entry) => !entry.authOnly || authenticated).map((entry) => (
          <button
            key={entry.value}
            type="button"
            className="mkDirItem"
            data-scope={entry.value}
            aria-pressed={scope === entry.value}
            onClick={handleClick}
          >
            <span>{entry.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function CategoryDirectory({
  buckets,
  activeCategory,
  onSelect,
}: {
  buckets: FacetBucket[];
  activeCategory?: string;
  onSelect: (value: string) => void;
}) {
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
      <p className="mkFacetTitle">Categories</p>
      <div className="mkDirList">
        {buckets.map((b) => {
          const selected = activeCategory?.toLowerCase() === b.value.toLowerCase();
          return (
            <button
              key={b.value}
              type="button"
              className="mkDirItem mkChip"
              data-val={b.value}
              aria-pressed={selected}
              onClick={handleClick}
            >
              <span>{b.label}</span>
              <small>{b.count}</small>
            </button>
          );
        })}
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

export function FacetChipSection({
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
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
  onToggleModule: (slug: string) => void;
  onSelectCategory: (category: string) => void;
  onSelectTag: (tag: string) => void;
  onClearFilters: () => void;
}

export function MarketSidebar({
  query,
  facets,
  onUpdateQuery,
  onToggleModule,
  onSelectCategory,
  onSelectTag,
  onClearFilters,
}: MarketSidebarProps) {
  const auth = useCatalogAuth();
  const selectedModules = useMemo(() => new Set(query.modules ?? []), [query.modules]);
  const isModSelected = useCallback((val: string) => selectedModules.has(val), [selectedModules]);
  const isTagSelected = useCallback((val: string) => query.tag === val, [query.tag]);
  const handleSelectScope = useCallback(
    (scope: NonNullable<CatalogQuery["scope"]>) => onUpdateQuery({ scope, offset: 0 }),
    [onUpdateQuery]
  );

  return (
    <aside className="mkSidebar" aria-label="Catalog filters">
      <div className="mkSidebarTop">
        <span className="mkSidebarHeading">Refine Soundware</span>
        {hasAnyFilter(query) && (
          <button type="button" className="mkResetLink" onClick={onClearFilters}>
            Reset all
          </button>
        )}
      </div>

      <ScopeDirectory
        scope={query.scope ?? "all"}
        authenticated={auth.authenticated}
        onSelectScope={handleSelectScope}
      />

      <CategoryDirectory
        buckets={facets.categories}
        activeCategory={query.category}
        onSelect={onSelectCategory}
      />

      <FacetChipSection
        title="Modules Inside"
        buckets={facets.modules.slice(0, 20)}
        isSelected={isModSelected}
        onSelect={onToggleModule}
      />

      <FacetChipSection
        title="Sound Tags"
        buckets={facets.tags.slice(0, 18)}
        prefix="#"
        isSelected={isTagSelected}
        onSelect={onSelectTag}
      />
    </aside>
  );
}

export interface MarketResultsToolbarProps {
  query: CatalogQuery;
  total: number;
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
  onToggleModule: (slug: string) => void;
  onClearFilters: () => void;
}

function ActiveFilterTokens({
  query,
  onUpdateQuery,
  onToggleModule,
  onClearFilters,
}: Omit<MarketResultsToolbarProps, "total">) {
  const clearSearch = useCallback(() => onUpdateQuery({ q: "", offset: 0 }), [onUpdateQuery]);
  const clearCat = useCallback(
    () => onUpdateQuery({ category: undefined, offset: 0 }),
    [onUpdateQuery]
  );
  const clearTag = useCallback(() => onUpdateQuery({ tag: undefined, offset: 0 }), [onUpdateQuery]);
  const handleRemoveMod = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const mod = e.currentTarget.dataset.mod;
      if (mod) onToggleModule(mod);
    },
    [onToggleModule]
  );

  if (!hasRefinementTokens(query)) return null;

  return (
    <div className="mkActiveTokens">
      {query.q?.trim() && (
        <button type="button" className="mkToken" onClick={clearSearch}>
          <span>“{query.q.trim()}”</span>
          <span aria-hidden="true">×</span>
        </button>
      )}
      {query.category && (
        <button type="button" className="mkToken" onClick={clearCat}>
          <span>Category: {query.category}</span>
          <span aria-hidden="true">×</span>
        </button>
      )}
      {(query.modules ?? []).map((mod) => (
        <button
          key={mod}
          type="button"
          className="mkToken"
          data-mod={mod}
          onClick={handleRemoveMod}
        >
          <span>Module: {mod}</span>
          <span aria-hidden="true">×</span>
        </button>
      ))}
      {query.tag && (
        <button type="button" className="mkToken" onClick={clearTag}>
          <span>#{query.tag}</span>
          <span aria-hidden="true">×</span>
        </button>
      )}
      <button type="button" className="mkResetLink" onClick={onClearFilters}>
        Clear filters
      </button>
    </div>
  );
}

export function MarketResultsToolbar({
  query,
  total,
  onUpdateQuery,
  onToggleModule,
  onClearFilters,
}: MarketResultsToolbarProps) {
  const auth = useCatalogAuth();
  const activeDept = DEPARTMENTS.find((d) => d.value === (query.kind ?? "all")) ?? DEPARTMENTS[0];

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
    <div className="mkToolbarWrap">
      <div className="mkResultsHeader">
        <div className="mkResultsHeading">
          <h2>{activeDept.headline}</h2>
          <span className="mkResultsCount">
            {total} {total === 1 ? "item" : "items"}
          </span>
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

      <ActiveFilterTokens
        query={query}
        onUpdateQuery={onUpdateQuery}
        onToggleModule={onToggleModule}
        onClearFilters={onClearFilters}
      />
    </div>
  );
}
