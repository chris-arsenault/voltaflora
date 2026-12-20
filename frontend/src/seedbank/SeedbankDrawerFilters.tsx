import { useCallback, useMemo, useState, type MouseEvent } from "react";
import type { CatalogFacets, CatalogQuery } from "../catalog/types";
import { supportsInternalControlFilter } from "./format";
import {
  ControlPresenceSection,
  GroupedTagFacetSection,
  TutorialFilterSection,
} from "./SeedbankCapabilityFacets";
import { FacetChipSection } from "./SeedbankFacets";

export interface DrawerFilterStripProps {
  query: CatalogQuery;
  facets: CatalogFacets;
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
  onSelectCategory: (category: string) => void;
  onToggleModule: (slug: string) => void;
  onToggleGenerator: (slug: string) => void;
  onToggleControl: (slug: string) => void;
  onHasControl: (next: boolean | undefined) => void;
  onToggleTag: (tag: string) => void;
  onSelectModuleCategory: (category: string) => void;
  onSelectModuleTag: (tag: string) => void;
}

function countActiveTrayFilters(query: CatalogQuery): number {
  const lists = [query.generators, query.controls, query.modules, query.tags];
  const listTotal = lists.reduce((acc, arr) => acc + (arr?.length ?? 0), 0);
  const scalars = [
    query.hasControl !== undefined,
    Boolean(query.moduleCategory),
    Boolean(query.moduleTag),
    query.isTutorial === true || query.includeTutorials === true,
  ];
  return listTotal + scalars.filter(Boolean).length;
}

function hasDrawerMoreFacets(facets: CatalogFacets): boolean {
  return [
    facets.generators,
    facets.controls,
    facets.moduleCategories,
    facets.moduleTags,
    facets.modules,
    facets.tags,
  ].some((arr) => arr.length > 0);
}

function formatDrawerMoreLabel(expanded: boolean, activeCount: number): string {
  if (expanded) return "Hide filters";
  if (activeCount > 0) return `Filters (${activeCount})`;
  return "Filters";
}

function DrawerExpandedTray(p: Omit<DrawerFilterStripProps, "onSelectCategory">) {
  const selectedModules = useMemo(() => new Set(p.query.modules ?? []), [p.query.modules]);
  const selectedGenerators = useMemo(() => new Set(p.query.generators ?? []), [p.query.generators]);
  const selectedControls = useMemo(() => new Set(p.query.controls ?? []), [p.query.controls]);
  const selectedTags = useMemo(() => new Set(p.query.tags ?? []), [p.query.tags]);
  const modCatLower = p.query.moduleCategory?.toLowerCase();
  const modTagLower = p.query.moduleTag?.toLowerCase();
  const isModSelected = useCallback((val: string) => selectedModules.has(val), [selectedModules]);
  const isGenSelected = useCallback(
    (val: string) => selectedGenerators.has(val),
    [selectedGenerators]
  );
  const isCtrlSelected = useCallback(
    (val: string) => selectedControls.has(val),
    [selectedControls]
  );
  const isModCatSelected = useCallback(
    (val: string) => Boolean(modCatLower && val.toLowerCase() === modCatLower),
    [modCatLower]
  );
  const isModTagSelected = useCallback(
    (val: string) => Boolean(modTagLower && val.toLowerCase() === modTagLower),
    [modTagLower]
  );

  return (
    <div className="mkDrawerFacetTray">
      <TutorialFilterSection
        isTutorial={p.query.isTutorial}
        includeTutorials={p.query.includeTutorials}
        onUpdateQuery={p.onUpdateQuery}
      />
      <FacetChipSection
        title="Generators"
        buckets={p.facets.generators.slice(0, 14)}
        isSelected={isGenSelected}
        onSelect={p.onToggleGenerator}
      />
      {supportsInternalControlFilter(p.query.kind) && (
        <ControlPresenceSection hasControl={p.query.hasControl} onChange={p.onHasControl} />
      )}
      <FacetChipSection
        title="Control Modules"
        buckets={p.facets.controls.slice(0, 12)}
        isSelected={isCtrlSelected}
        onSelect={p.onToggleControl}
      />
      <FacetChipSection
        title="Module Types"
        buckets={p.facets.moduleCategories.slice(0, 12)}
        isSelected={isModCatSelected}
        onSelect={p.onSelectModuleCategory}
      />
      <FacetChipSection
        title="Module Traits"
        prefix="#"
        buckets={p.facets.moduleTags.slice(0, 12)}
        isSelected={isModTagSelected}
        onSelect={p.onSelectModuleTag}
      />
      <FacetChipSection
        title="All Modules"
        buckets={p.facets.modules.slice(0, 14)}
        isSelected={isModSelected}
        onSelect={p.onToggleModule}
      />
      <GroupedTagFacetSection
        buckets={p.facets.tags.slice(0, 20)}
        selectedTags={selectedTags}
        onToggleTag={p.onToggleTag}
      />
    </div>
  );
}

export function DrawerFilterStrip(p: DrawerFilterStripProps) {
  const [expanded, setExpanded] = useState(false);
  const handleToggleMore = useCallback(() => setExpanded((prev) => !prev), []);
  const handleCatClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const val = e.currentTarget.dataset.val;
      if (val) p.onSelectCategory(val);
    },
    [p]
  );

  const hasMoreFacets = hasDrawerMoreFacets(p.facets);
  if (p.facets.categories.length === 0 && !hasMoreFacets) return null;

  const moreLabel = formatDrawerMoreLabel(expanded, countActiveTrayFilters(p.query));

  return (
    <div className="mkDrawerFilters" aria-label="Quick filters">
      <div className="mkDrawerCatBar">
        <div className="mkDrawerCatRow">
          {p.facets.categories.map((b) => (
            <button
              key={b.value}
              type="button"
              className="mkChip"
              data-val={b.value}
              title={b.description || undefined}
              aria-pressed={p.query.category?.toLowerCase() === b.value.toLowerCase()}
              onClick={handleCatClick}
            >
              <span>{b.label}</span>
              <small>{b.count}</small>
            </button>
          ))}
        </div>
        {hasMoreFacets && (
          <button
            type="button"
            className="mkChip mkDrawerMoreBtn"
            aria-expanded={expanded}
            onClick={handleToggleMore}
          >
            {moreLabel}
          </button>
        )}
      </div>
      {expanded && (
        <DrawerExpandedTray
          query={p.query}
          facets={p.facets}
          onUpdateQuery={p.onUpdateQuery}
          onToggleModule={p.onToggleModule}
          onToggleGenerator={p.onToggleGenerator}
          onToggleControl={p.onToggleControl}
          onHasControl={p.onHasControl}
          onToggleTag={p.onToggleTag}
          onSelectModuleCategory={p.onSelectModuleCategory}
          onSelectModuleTag={p.onSelectModuleTag}
        />
      )}
    </div>
  );
}
