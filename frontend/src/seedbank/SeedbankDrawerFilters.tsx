import { useCallback, useMemo, useState, type MouseEvent } from "react";
import type { CatalogFacets, CatalogQuery } from "../catalog/types";
import { ControlPresenceSection, GroupedTagFacetSection } from "./SeedbankCapabilityFacets";
import { FacetChipSection } from "./SeedbankFacets";

export interface DrawerFilterStripProps {
  query: CatalogQuery;
  facets: CatalogFacets;
  onSelectCategory: (category: string) => void;
  onToggleModule: (slug: string) => void;
  onToggleGenerator: (slug: string) => void;
  onToggleControl: (slug: string) => void;
  onHasControl: (next: boolean | undefined) => void;
  onToggleTag: (tag: string) => void;
}

function DrawerExpandedTray(p: Omit<DrawerFilterStripProps, "onSelectCategory">) {
  const selectedModules = useMemo(() => new Set(p.query.modules ?? []), [p.query.modules]);
  const selectedGenerators = useMemo(() => new Set(p.query.generators ?? []), [p.query.generators]);
  const selectedControls = useMemo(() => new Set(p.query.controls ?? []), [p.query.controls]);
  const selectedTags = useMemo(() => new Set(p.query.tags ?? []), [p.query.tags]);
  const isModSelected = useCallback((val: string) => selectedModules.has(val), [selectedModules]);
  const isGenSelected = useCallback(
    (val: string) => selectedGenerators.has(val),
    [selectedGenerators]
  );
  const isCtrlSelected = useCallback(
    (val: string) => selectedControls.has(val),
    [selectedControls]
  );

  return (
    <div className="mkDrawerFacetTray">
      <FacetChipSection
        title="Generators"
        buckets={p.facets.generators.slice(0, 14)}
        isSelected={isGenSelected}
        onSelect={p.onToggleGenerator}
      />
      <ControlPresenceSection hasControl={p.query.hasControl} onChange={p.onHasControl} />
      <FacetChipSection
        title="Control Modules"
        buckets={p.facets.controls.slice(0, 12)}
        isSelected={isCtrlSelected}
        onSelect={p.onToggleControl}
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

  const hasMoreFacets =
    p.facets.generators.length > 0 ||
    p.facets.controls.length > 0 ||
    p.facets.modules.length > 0 ||
    p.facets.tags.length > 0;
  if (p.facets.categories.length === 0 && !hasMoreFacets) return null;

  return (
    <div className="mkDrawerFilters" aria-label="Quick filters">
      <div className="mkDrawerCatRow">
        {p.facets.categories.map((b) => (
          <button
            key={b.value}
            type="button"
            className="mkChip"
            data-val={b.value}
            aria-pressed={p.query.category?.toLowerCase() === b.value.toLowerCase()}
            onClick={handleCatClick}
          >
            <span>{b.label}</span>
            <small>{b.count}</small>
          </button>
        ))}
        {hasMoreFacets && (
          <button
            type="button"
            className="mkChip mkDrawerMoreBtn"
            aria-expanded={expanded}
            onClick={handleToggleMore}
          >
            {expanded ? "Hide filters" : "Generators, control & tags"}
          </button>
        )}
      </div>
      {expanded && (
        <DrawerExpandedTray
          query={p.query}
          facets={p.facets}
          onToggleModule={p.onToggleModule}
          onToggleGenerator={p.onToggleGenerator}
          onToggleControl={p.onToggleControl}
          onHasControl={p.onHasControl}
          onToggleTag={p.onToggleTag}
        />
      )}
    </div>
  );
}
