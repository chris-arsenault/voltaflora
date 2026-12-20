import { useCallback, useMemo, type MouseEvent } from "react";
import type { FacetBucket } from "../catalog/types";

export function ControlPresenceSection({
  hasControl,
  onChange,
}: {
  hasControl: boolean | undefined;
  onChange: (next: boolean | undefined) => void;
}) {
  const setAny = useCallback(() => onChange(undefined), [onChange]);
  const setYes = useCallback(
    () => onChange(hasControl === true ? undefined : true),
    [hasControl, onChange]
  );
  const setNo = useCallback(
    () => onChange(hasControl === false ? undefined : false),
    [hasControl, onChange]
  );

  return (
    <div className="mkFacetGroup">
      <p className="mkFacetTitle">Internal Control</p>
      <div className="mkFacetList">
        <button
          type="button"
          className="mkChip"
          aria-pressed={hasControl === undefined}
          onClick={setAny}
        >
          <span>Any</span>
        </button>
        <button
          type="button"
          className="mkChip"
          aria-pressed={hasControl === true}
          onClick={setYes}
        >
          <span>Has control</span>
        </button>
        <button
          type="button"
          className="mkChip"
          aria-pressed={hasControl === false}
          onClick={setNo}
        >
          <span>Playable only</span>
        </button>
      </div>
    </div>
  );
}

export function GroupedTagFacetSection({
  buckets,
  selectedTags,
  onToggleTag,
}: {
  buckets: FacetBucket[];
  selectedTags: Set<string>;
  onToggleTag: (slug: string) => void;
}) {
  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const val = e.currentTarget.dataset.val;
      if (val) onToggleTag(val);
    },
    [onToggleTag]
  );

  const grouped = useMemo(() => {
    const map = new Map<string, FacetBucket[]>();
    for (const b of buckets) {
      const key = b.group || "Tags";
      const list = map.get(key) ?? [];
      list.push(b);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [buckets]);

  if (buckets.length === 0) return null;

  return (
    <div className="mkFacetGroup">
      <p className="mkFacetTitle">Sound Tags</p>
      <div className="mkTagFacetGroups">
        {grouped.map(([groupName, list]) => (
          <div key={groupName} className="mkTagFacetSubgroup">
            <span className="mkTagGroupLabel">{groupName}</span>
            <div className="mkFacetList">
              {list.map((b) => (
                <button
                  key={b.value}
                  type="button"
                  className="mkChip"
                  data-val={b.value}
                  aria-pressed={selectedTags.has(b.value)}
                  onClick={handleClick}
                >
                  <span>#{b.label}</span>
                  <small>{b.count}</small>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const EMPTY_TOKEN_VALUES: string[] = [];

function SingleToken({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="mkToken" onClick={onClick}>
      <span>{label}</span>
      <span aria-hidden="true">×</span>
    </button>
  );
}

function TokenList({
  values,
  prefix,
  onRemove,
}: {
  values: string[];
  prefix: string;
  onRemove: (val: string) => void;
}) {
  const handleClick = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const v = e.currentTarget.dataset.v;
      if (v) onRemove(v);
    },
    [onRemove]
  );
  return (
    <>
      {values.map((v) => (
        <button
          key={`${prefix}:${v}`}
          type="button"
          className="mkToken"
          data-v={v}
          onClick={handleClick}
        >
          <span>
            {prefix}
            {v}
          </span>
          <span aria-hidden="true">×</span>
        </button>
      ))}
    </>
  );
}

export interface ActiveFilterTokensProps {
  query: import("../catalog/types").CatalogQuery;
  onUpdateQuery: (patch: Partial<import("../catalog/types").CatalogQuery>) => void;
  onToggleModule: (slug: string) => void;
  onToggleGenerator: (slug: string) => void;
  onToggleControl: (slug: string) => void;
  onToggleTag: (slug: string) => void;
  onClearFilters: () => void;
}

function ScalarFilterTokens({
  query,
  onUpdateQuery,
}: Pick<ActiveFilterTokensProps, "query" | "onUpdateQuery">) {
  const clearSearch = useCallback(() => onUpdateQuery({ q: "", offset: 0 }), [onUpdateQuery]);
  const clearCat = useCallback(
    () => onUpdateQuery({ category: undefined, offset: 0 }),
    [onUpdateQuery]
  );
  const clearHasCtrl = useCallback(
    () => onUpdateQuery({ hasControl: undefined, offset: 0 }),
    [onUpdateQuery]
  );
  const searchText = query.q?.trim();
  const ctrlLabel = query.hasControl ? "Has control" : "Playable only";

  return (
    <>
      {searchText && <SingleToken label={`“${searchText}”`} onClick={clearSearch} />}
      {query.category && <SingleToken label={`Category: ${query.category}`} onClick={clearCat} />}
      {query.hasControl !== undefined && <SingleToken label={ctrlLabel} onClick={clearHasCtrl} />}
    </>
  );
}

export function ActiveFilterTokens({
  query,
  onUpdateQuery,
  onToggleModule,
  onToggleGenerator,
  onToggleControl,
  onToggleTag,
  onClearFilters,
}: ActiveFilterTokensProps) {
  return (
    <div className="mkActiveTokens">
      <ScalarFilterTokens query={query} onUpdateQuery={onUpdateQuery} />
      <TokenList
        values={query.generators ?? EMPTY_TOKEN_VALUES}
        prefix="Generator: "
        onRemove={onToggleGenerator}
      />
      <TokenList
        values={query.controls ?? EMPTY_TOKEN_VALUES}
        prefix="Control: "
        onRemove={onToggleControl}
      />
      <TokenList
        values={query.modules ?? EMPTY_TOKEN_VALUES}
        prefix="Module: "
        onRemove={onToggleModule}
      />
      <TokenList values={query.tags ?? EMPTY_TOKEN_VALUES} prefix="#" onRemove={onToggleTag} />
      <button type="button" className="mkResetLink" onClick={onClearFilters}>
        Clear filters
      </button>
    </div>
  );
}
