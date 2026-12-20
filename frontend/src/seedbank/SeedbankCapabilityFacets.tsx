import { useCallback, useMemo, type MouseEvent } from "react";
import type { FacetBucket, ModuleCapabilities } from "../catalog/types";

const CAP_META: ReadonlyArray<[keyof ModuleCapabilities, string, string]> = [
  ["isGenerator", "GEN", "Sound generator"],
  ["isControl", "CTRL", "Internal control / sequencer"],
  ["isModulator", "MOD", "Modulator"],
  ["isProcessor", "PROC", "Signal processor / effect"],
  ["isUtility", "UTIL", "Utility / routing"],
];

export function ModuleCapabilityBadges({
  capabilities,
  compact = false,
}: {
  capabilities?: ModuleCapabilities;
  compact?: boolean;
}) {
  if (!capabilities) return null;
  const active = CAP_META.filter(([key]) => capabilities[key]);
  if (active.length === 0) return null;
  return (
    <span className={compact ? "mkCapBadges mkCapBadgesCompact" : "mkCapBadges"}>
      {active.map(([key, label, desc]) => (
        <span key={key} className={`mkCapBadge cap-${label.toLowerCase()}`} title={desc}>
          {label}
        </span>
      ))}
    </span>
  );
}

export function TutorialFilterSection({
  isTutorial,
  includeTutorials,
  onUpdateQuery,
}: {
  isTutorial: boolean | undefined;
  includeTutorials: boolean | undefined;
  onUpdateQuery: (patch: Partial<import("../catalog/types").CatalogQuery>) => void;
}) {
  const setHide = useCallback(
    () => onUpdateQuery({ isTutorial: undefined, includeTutorials: undefined, offset: 0 }),
    [onUpdateQuery]
  );
  const setInclude = useCallback(
    () =>
      onUpdateQuery({
        isTutorial: undefined,
        includeTutorials: includeTutorials ? undefined : true,
        offset: 0,
      }),
    [includeTutorials, onUpdateQuery]
  );
  const setOnly = useCallback(
    () =>
      onUpdateQuery({
        isTutorial: isTutorial === true ? undefined : true,
        includeTutorials: undefined,
        offset: 0,
      }),
    [isTutorial, onUpdateQuery]
  );
  const isHide = isTutorial !== true && !includeTutorials;

  return (
    <div className="mkFacetGroup">
      <p className="mkFacetTitle">Tutorials</p>
      <div className="mkFacetList">
        <button type="button" className="mkChip" aria-pressed={isHide} onClick={setHide}>
          <span>Hidden</span>
        </button>
        <button
          type="button"
          className="mkChip"
          aria-pressed={Boolean(includeTutorials && isTutorial !== true)}
          onClick={setInclude}
        >
          <span>Include</span>
        </button>
        <button
          type="button"
          className="mkChip"
          aria-pressed={isTutorial === true}
          onClick={setOnly}
        >
          <span>Only</span>
        </button>
      </div>
    </div>
  );
}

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
                  title={b.description || undefined}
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

function formatTutorialToken(isTutorial?: boolean, includeTutorials?: boolean): string {
  if (isTutorial === true) return "Tutorials only";
  if (includeTutorials) return "Include tutorials";
  return "";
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
  const clearModCat = useCallback(
    () => onUpdateQuery({ moduleCategory: undefined, offset: 0 }),
    [onUpdateQuery]
  );
  const clearModTag = useCallback(
    () => onUpdateQuery({ moduleTag: undefined, offset: 0 }),
    [onUpdateQuery]
  );
  const clearTutorials = useCallback(
    () => onUpdateQuery({ isTutorial: undefined, includeTutorials: undefined, offset: 0 }),
    [onUpdateQuery]
  );
  const searchText = query.q?.trim();
  const ctrlLabel = query.hasControl ? "Has control" : "Playable only";
  const tutorialLabel = formatTutorialToken(query.isTutorial, query.includeTutorials);

  return (
    <>
      {searchText && <SingleToken label={`“${searchText}”`} onClick={clearSearch} />}
      {query.category && <SingleToken label={`Category: ${query.category}`} onClick={clearCat} />}
      {query.hasControl !== undefined && <SingleToken label={ctrlLabel} onClick={clearHasCtrl} />}
      {tutorialLabel && <SingleToken label={tutorialLabel} onClick={clearTutorials} />}
      {query.moduleCategory && (
        <SingleToken label={`Module type: ${query.moduleCategory}`} onClick={clearModCat} />
      )}
      {query.moduleTag && (
        <SingleToken label={`Module tag: #${query.moduleTag}`} onClick={clearModTag} />
      )}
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
