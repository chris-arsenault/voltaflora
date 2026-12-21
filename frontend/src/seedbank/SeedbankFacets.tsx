import { useCallback, useMemo, type ChangeEvent, type MouseEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import type { CatalogFacets, CatalogQuery, FacetBucket } from "../catalog/types";
import { DEPARTMENTS } from "./artworkData";
import { hasAnyFilter, hasRefinementTokens, supportsInternalControlFilter } from "./format";
import {
  ActiveFilterTokens,
  ControlPresenceSection,
  GroupedTagFacetSection,
  TutorialFilterSection,
} from "./SeedbankCapabilityFacets";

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
              title={b.description || undefined}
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
            title={b.description || undefined}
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
  onToggleGenerator: (slug: string) => void;
  onToggleControl: (slug: string) => void;
  onSelectCategory: (category: string) => void;
  onToggleTag: (tag: string) => void;
  onSelectModuleCategory: (category: string) => void;
  onSelectModuleTag: (tag: string) => void;
  onClearFilters: () => void;
}

const EMPTY_VALUES: string[] = [];

function useSidebarSelections(query: CatalogQuery) {
  const selectedModules = useMemo(() => new Set(query.modules ?? EMPTY_VALUES), [query.modules]);
  const selectedGenerators = useMemo(
    () => new Set(query.generators ?? EMPTY_VALUES),
    [query.generators]
  );
  const selectedControls = useMemo(() => new Set(query.controls ?? EMPTY_VALUES), [query.controls]);
  const selectedTags = useMemo(() => new Set(query.tags ?? EMPTY_VALUES), [query.tags]);
  const modCatLower = query.moduleCategory?.toLowerCase();
  const modTagLower = query.moduleTag?.toLowerCase();
  return {
    selectedTags,
    isModSelected: useCallback((v: string) => selectedModules.has(v), [selectedModules]),
    isGenSelected: useCallback((v: string) => selectedGenerators.has(v), [selectedGenerators]),
    isCtrlSelected: useCallback((v: string) => selectedControls.has(v), [selectedControls]),
    isModCatSelected: useCallback(
      (v: string) => Boolean(modCatLower && v.toLowerCase() === modCatLower),
      [modCatLower]
    ),
    isModTagSelected: useCallback(
      (v: string) => Boolean(modTagLower && v.toLowerCase() === modTagLower),
      [modTagLower]
    ),
  };
}

function SidebarModuleFacets({
  query,
  facets,
  sel,
  onToggleGenerator,
  onToggleControl,
  onToggleModule,
  onSelectModuleCategory,
  onSelectModuleTag,
  onHasControl,
}: {
  query: CatalogQuery;
  facets: CatalogFacets;
  sel: ReturnType<typeof useSidebarSelections>;
  onToggleGenerator: (slug: string) => void;
  onToggleControl: (slug: string) => void;
  onToggleModule: (slug: string) => void;
  onSelectModuleCategory: (category: string) => void;
  onSelectModuleTag: (tag: string) => void;
  onHasControl: (next: boolean | undefined) => void;
}) {
  return (
    <>
      <FacetChipSection
        title="Generators"
        buckets={facets.generators.slice(0, 18)}
        isSelected={sel.isGenSelected}
        onSelect={onToggleGenerator}
      />
      {supportsInternalControlFilter(query.kind) && (
        <ControlPresenceSection hasControl={query.hasControl} onChange={onHasControl} />
      )}
      <FacetChipSection
        title="Control Modules"
        buckets={facets.controls.slice(0, 16)}
        isSelected={sel.isCtrlSelected}
        onSelect={onToggleControl}
      />
      <FacetChipSection
        title="Module Types"
        buckets={facets.moduleCategories.slice(0, 16)}
        isSelected={sel.isModCatSelected}
        onSelect={onSelectModuleCategory}
      />
      <FacetChipSection
        title="Module Traits"
        prefix="#"
        buckets={facets.moduleTags.slice(0, 16)}
        isSelected={sel.isModTagSelected}
        onSelect={onSelectModuleTag}
      />
      <FacetChipSection
        title="All Modules"
        buckets={facets.modules.slice(0, 16)}
        isSelected={sel.isModSelected}
        onSelect={onToggleModule}
      />
    </>
  );
}

export function MarketSidebar(p: MarketSidebarProps) {
  const authenticated = useCatalogAuth((s) => s.authenticated);
  const sel = useSidebarSelections(p.query);
  const handleSelectScope = useCallback(
    (scope: NonNullable<CatalogQuery["scope"]>) => p.onUpdateQuery({ scope, offset: 0 }),
    [p]
  );
  const handleHasControl = useCallback(
    (hasControl: boolean | undefined) => p.onUpdateQuery({ hasControl, offset: 0 }),
    [p]
  );

  return (
    <aside className="mkSidebar" aria-label="Catalog filters">
      <div className="mkSidebarTop">
        <span className="mkSidebarHeading">Refine Soundware</span>
        {hasAnyFilter(p.query) && (
          <button type="button" className="mkResetLink" onClick={p.onClearFilters}>
            Reset all
          </button>
        )}
      </div>

      <ScopeDirectory
        scope={p.query.scope ?? "all"}
        authenticated={authenticated}
        onSelectScope={handleSelectScope}
      />
      <TutorialFilterSection
        isTutorial={p.query.isTutorial}
        includeTutorials={p.query.includeTutorials}
        onUpdateQuery={p.onUpdateQuery}
      />
      <CategoryDirectory
        buckets={p.facets.categories}
        activeCategory={p.query.category}
        onSelect={p.onSelectCategory}
      />
      <SidebarModuleFacets
        query={p.query}
        facets={p.facets}
        sel={sel}
        onToggleGenerator={p.onToggleGenerator}
        onToggleControl={p.onToggleControl}
        onToggleModule={p.onToggleModule}
        onSelectModuleCategory={p.onSelectModuleCategory}
        onSelectModuleTag={p.onSelectModuleTag}
        onHasControl={handleHasControl}
      />
      <GroupedTagFacetSection
        buckets={p.facets.tags.slice(0, 32)}
        selectedTags={sel.selectedTags}
        onToggleTag={p.onToggleTag}
      />
    </aside>
  );
}

export interface MarketResultsToolbarProps {
  mode?: "drawer" | "full";
  query: CatalogQuery;
  total: number;
  activeCategoryDescription?: string;
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
  onToggleModule: (slug: string) => void;
  onToggleGenerator: (slug: string) => void;
  onToggleControl: (slug: string) => void;
  onToggleTag: (slug: string) => void;
  onClearFilters: () => void;
}

function ResultsScopeSortSelects({
  scope,
  sort,
  authenticated,
  onUpdateQuery,
}: {
  scope: CatalogQuery["scope"];
  sort: CatalogQuery["sort"];
  authenticated: boolean;
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
}) {
  const handleScope = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      onUpdateQuery({ scope: e.target.value as CatalogQuery["scope"], offset: 0 });
    },
    [onUpdateQuery]
  );
  const handleSort = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      onUpdateQuery({ sort: e.target.value as CatalogQuery["sort"], offset: 0 });
    },
    [onUpdateQuery]
  );

  return (
    <div className="mkScopeSort">
      <select aria-label="Catalog scope" value={scope ?? "all"} onChange={handleScope}>
        <option value="all">All shared</option>
        <option value="official">Official Voltaflora</option>
        <option value="community">Community shared</option>
        {authenticated && <option value="mine">My saved (private &amp; shared)</option>}
        {authenticated && <option value="starred">Starred favorites</option>}
      </select>
      <select aria-label="Sort order" value={sort ?? "featured"} onChange={handleSort}>
        <option value="featured">Sort: Featured</option>
        <option value="popular">Sort: Most starred</option>
        <option value="newest">Sort: Newest</option>
        <option value="title">Sort: Title (A–Z)</option>
      </select>
    </div>
  );
}

export function MarketResultsToolbar(p: MarketResultsToolbarProps) {
  const authenticated = useCatalogAuth((s) => s.authenticated);
  const activeDept = DEPARTMENTS.find((d) => d.value === (p.query.kind ?? "all")) ?? DEPARTMENTS[0];

  return (
    <div className="mkToolbarWrap">
      <div className="mkResultsHeader">
        <div className="mkResultsHeading">
          {(p.mode ?? "full") === "full" && <h2>{activeDept.headline}</h2>}
          <span className="mkResultsCount">
            {p.total} {p.total === 1 ? "item" : "items"}
          </span>
        </div>
        <ResultsScopeSortSelects
          scope={p.query.scope}
          sort={p.query.sort}
          authenticated={authenticated}
          onUpdateQuery={p.onUpdateQuery}
        />
      </div>
      {p.activeCategoryDescription && (
        <p className="mkCategoryDescBanner">{p.activeCategoryDescription}</p>
      )}
      {hasRefinementTokens(p.query) && (
        <ActiveFilterTokens
          query={p.query}
          onUpdateQuery={p.onUpdateQuery}
          onToggleModule={p.onToggleModule}
          onToggleGenerator={p.onToggleGenerator}
          onToggleControl={p.onToggleControl}
          onToggleTag={p.onToggleTag}
          onClearFilters={p.onClearFilters}
        />
      )}
    </div>
  );
}
