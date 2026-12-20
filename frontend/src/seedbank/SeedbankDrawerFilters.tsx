import { useCallback, useMemo, useState, type MouseEvent } from "react";
import type { CatalogFacets, CatalogQuery } from "../catalog/types";
import { FacetChipSection } from "./SeedbankFacets";

export interface DrawerFilterStripProps {
  query: CatalogQuery;
  facets: CatalogFacets;
  onSelectCategory: (category: string) => void;
  onToggleModule: (slug: string) => void;
  onSelectTag: (tag: string) => void;
}

export function DrawerFilterStrip({
  query,
  facets,
  onSelectCategory,
  onToggleModule,
  onSelectTag,
}: DrawerFilterStripProps) {
  const [expanded, setExpanded] = useState(false);
  const selectedModules = useMemo(() => new Set(query.modules ?? []), [query.modules]);
  const isModSelected = useCallback((val: string) => selectedModules.has(val), [selectedModules]);
  const isTagSelected = useCallback((val: string) => query.tag === val, [query.tag]);
  const handleToggleMore = useCallback(() => setExpanded((prev) => !prev), []);

  const handleCatClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const val = e.currentTarget.dataset.val;
      if (val) onSelectCategory(val);
    },
    [onSelectCategory]
  );

  const hasMoreFacets = facets.modules.length > 0 || facets.tags.length > 0;
  if (facets.categories.length === 0 && !hasMoreFacets) return null;

  return (
    <div className="mkDrawerFilters" aria-label="Quick filters">
      <div className="mkDrawerCatRow">
        {facets.categories.map((b) => {
          const selected = query.category?.toLowerCase() === b.value.toLowerCase();
          return (
            <button
              key={b.value}
              type="button"
              className="mkChip"
              data-val={b.value}
              aria-pressed={selected}
              onClick={handleCatClick}
            >
              <span>{b.label}</span>
              <small>{b.count}</small>
            </button>
          );
        })}
        {hasMoreFacets && (
          <button
            type="button"
            className="mkChip mkDrawerMoreBtn"
            aria-expanded={expanded}
            onClick={handleToggleMore}
          >
            {expanded ? "Hide modules & tags" : "Modules & tags"}
          </button>
        )}
      </div>
      {expanded && (
        <div className="mkDrawerFacetTray">
          <FacetChipSection
            title="Modules Inside"
            buckets={facets.modules.slice(0, 16)}
            isSelected={isModSelected}
            onSelect={onToggleModule}
          />
          <FacetChipSection
            title="Sound Tags"
            buckets={facets.tags.slice(0, 14)}
            prefix="#"
            isSelected={isTagSelected}
            onSelect={onSelectTag}
          />
        </div>
      )}
    </div>
  );
}
