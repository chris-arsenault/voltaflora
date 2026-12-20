import { useCallback, type MouseEvent } from "react";
import type { CatalogFacets, CatalogQuery } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { DEPARTMENTS, type DepartmentSpec } from "./artworkData";

function DeptIcon({ kind }: { kind: ShareDocumentKind | "all" }) {
  if (kind === "project") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 6h10M4 12h16M4 18h12M18 4v4M14 10v4M19 16v4" />
      </svg>
    );
  }
  if (kind === "patch") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M3 12c2.5-6 5.5-6 8 0s5.5 6 8 0" />
        <circle cx="5" cy="18" r="2" />
        <circle cx="19" cy="18" r="2" />
        <path d="M7 18c3 3 7 3 10 0" />
      </svg>
    );
  }
  if (kind === "fx") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <circle cx="12" cy="12" r="7" strokeDasharray="3 3" />
        <path d="M2 12h3M19 12h3" />
      </svg>
    );
  }
  if (kind === "kit") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
        <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
        <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
      </svg>
    );
  }
  if (kind === "sketch") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3" y="5" width="9" height="3.5" rx="1" />
        <rect x="10" y="10.5" width="11" height="3.5" rx="1" />
        <rect x="5" y="16" width="10" height="3.5" rx="1" />
      </svg>
    );
  }
  if (kind === "notes") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 18V6l10-2v12" />
        <circle cx="6.5" cy="18" r="2.5" />
        <circle cx="16.5" cy="16" r="2.5" />
      </svg>
    );
  }
  if (kind === "drums") {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 8h3M10.5 8h3M17 8h3M4 13h3M17 13h3M4 18h3M10.5 18h3" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.8" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.8" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.8" />
    </svg>
  );
}

export interface MarketDepartmentsProps {
  mode?: "drawer" | "full";
  query: CatalogQuery;
  facets: CatalogFacets;
  onUpdateQuery: (patch: Partial<CatalogQuery>) => void;
}

export function MarketDepartments({
  mode = "full",
  query,
  facets,
  onUpdateQuery,
}: MarketDepartmentsProps) {
  const activeKind = query.kind ?? "all";
  const countMap = new Map(facets.kinds.map((b) => [b.value, b.count]));
  const totalKinds = facets.kinds.reduce((acc, b) => acc + b.count, 0);

  const handleSelect = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      const k = e.currentTarget.dataset.kind as ShareDocumentKind | "all";
      onUpdateQuery({ kind: k, category: undefined, offset: 0 });
    },
    [onUpdateQuery]
  );

  return (
    <section
      className={mode === "drawer" ? "mkDeptSection mkDeptSection-drawer" : "mkDeptSection"}
      aria-label="Seedbank departments"
    >
      <div className="mkContainer">
        <div className="mkDeptBar" role="group" aria-label="Document kinds">
          {DEPARTMENTS.map((dept: DepartmentSpec) => {
            const count = dept.value === "all" ? totalKinds : (countMap.get(dept.value) ?? 0);
            const selected = activeKind === dept.value;
            return (
              <button
                key={dept.value}
                type="button"
                className={`mkDeptTab mkKindTab accent-${dept.accent}`}
                data-kind={dept.value}
                aria-pressed={selected}
                title={dept.subtitle}
                onClick={handleSelect}
              >
                {mode === "full" && (
                  <span className="mkDeptTabIcon">
                    <DeptIcon kind={dept.value} />
                  </span>
                )}
                <span className="mkDeptLabel">{dept.label}</span>
                <small className="mkDeptCount">{count}</small>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
