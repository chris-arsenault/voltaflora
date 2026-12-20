import { useCallback, useEffect, useState } from "react";
import { listCatalogCategories } from "../catalog/client";
import type { CatalogCategory } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";

export const AUDITION_STYLES: readonly string[] = [
  "",
  "Keys",
  "Chord",
  "Bass",
  "Lead",
  "Plucks",
  "Pads",
  "Arp",
  "Rack",
  "Sequence",
  "Groove",
  "Hit",
  "Project",
];

interface CategoriesLoadState {
  key: string;
  rows: CatalogCategory[];
  error: string;
}

export function useCatalogCategories(kind?: ShareDocumentKind) {
  const [nonce, setNonce] = useState(0);
  const requestKey = `${kind ?? "all"}:${nonce}`;
  const [state, setState] = useState<CategoriesLoadState>({
    key: "",
    rows: [],
    error: "",
  });

  useEffect(() => {
    let cancelled = false;
    void listCatalogCategories(kind, nonce > 0)
      .then((rows) => {
        if (!cancelled) setState({ key: requestKey, rows, error: "" });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            key: requestKey,
            rows: [],
            error: err instanceof Error ? err.message : "Could not load categories.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [kind, nonce, requestKey]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return {
    categories: state.key === requestKey ? state.rows : [],
    loading: state.key !== requestKey,
    error: state.key === requestKey ? state.error : "",
    reload,
  };
}
