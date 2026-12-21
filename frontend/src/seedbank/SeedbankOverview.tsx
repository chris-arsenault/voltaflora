import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { useCatalogAuth } from "../catalog/auth";
import { catalogPage } from "../catalog/client";
import { DEPARTMENTS, type DepartmentSpec } from "./artworkData";
import { updateQuery } from "./marketStore";
import { DeptIcon } from "./SeedbankDepartments";

function TypeIllustration({ kind }: { kind: DepartmentSpec["value"] }) {
  if (kind === "project") {
    return (
      <svg viewBox="0 0 180 88" aria-hidden="true">
        <g strokeWidth="9" strokeLinecap="round">
          <path d="M12 16h52m19 0h19M29 54h22m19 0h77M96 73h64" opacity=".35" />
          <path d="M12 35h21m18 0h72m18 0h27M121 16h26M12 73h65" />
        </g>
        <path d="M89 4v81" stroke="white" />
      </svg>
    );
  }
  if (kind === "patch") {
    return (
      <svg viewBox="0 0 180 88" aria-hidden="true">
        {Array.from({ length: 13 }, (_, n) => (
          <path
            key={n}
            d={`M2 44C34 44 48 ${-48 + 7.5 * n} 90 44S146 44 178 44`}
            opacity={1 - n / 16}
          />
        ))}
      </svg>
    );
  }
  if (kind === "fx") {
    return (
      <svg viewBox="0 0 180 88" aria-hidden="true">
        {Array.from({ length: 14 }, (_, n) => (
          <ellipse
            key={n}
            cx={29 + 9 * n}
            cy="44"
            rx={18 + n}
            ry={14 + n * 2}
            opacity={1 - n / 17}
          />
        ))}
      </svg>
    );
  }
  return <DeptIcon kind={kind} />;
}

function TypeButton({ dept, count }: { dept: DepartmentSpec; count?: number }) {
  const select = useCallback(() => updateQuery({ kind: dept.value, offset: 0 }), [dept.value]);
  return (
    <button
      type="button"
      className={`mkTypeButton accent-${dept.accent}`}
      data-kind={dept.value}
      onClick={select}
    >
      <TypeIllustration kind={dept.value} />
      <span className="mkTypeCopy">
        <strong>
          {dept.label}
          <small>{count}</small>
        </strong>
        <span>{dept.subtitle}</span>
      </span>
      <span className="mkTypeArrow" aria-hidden="true">
        →
      </span>
    </button>
  );
}

export function SeedbankOverview() {
  const viewer = useCatalogAuth((s) => s.sub);
  // Facets cover the whole catalog even on the smallest page.
  const { data, error } = useQuery(catalogPage({ limit: 1, scope: "all" }, viewer));
  const counts = new Map(data?.facets.kinds.map((bucket) => [bucket.value, bucket.count]));
  return (
    <main className="mkMain mkOverview">
      <div className="mkSplash">
        <h1>Seedbank</h1>
        <p>
          The shared sound library for Voltaflora, a modular synth and sequencer that runs in your
          browser.
        </p>
        <p>
          Preview a project, open it in Studio to see how it’s built, or use just the bass patch in
          your own track.
        </p>
      </div>
      <nav className="mkTypes" aria-label="Browse by type">
        {DEPARTMENTS.map((dept) => (
          <TypeButton
            key={dept.value}
            dept={dept}
            count={data ? (counts.get(dept.value) ?? 0) : undefined}
          />
        ))}
      </nav>
      {error && <p role="status">Item counts are unavailable.</p>}
    </main>
  );
}
