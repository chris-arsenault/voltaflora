import { useCallback, useEffect, useMemo, useState } from "react";
import { listCatalogModules, listCatalogTags } from "../catalog/taxonomyClient";
import type { CatalogModulesResponse, CatalogQuery, CatalogTag } from "../catalog/types";
import { defaultCatalogQuery } from "./format";

interface TagsLoadState {
  nonce: number;
  rows: CatalogTag[];
  error: string;
}

export function useCatalogTags() {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<TagsLoadState>({ nonce: -1, rows: [], error: "" });

  useEffect(() => {
    let cancelled = false;
    void listCatalogTags(nonce > 0)
      .then((rows) => {
        if (!cancelled) setState({ nonce, rows, error: "" });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            nonce,
            rows: [],
            error: err instanceof Error ? err.message : "Could not load tags.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return {
    tags: state.nonce === nonce ? state.rows : [],
    loading: state.nonce !== nonce,
    error: state.nonce === nonce ? state.error : "",
    reload,
  };
}

interface ModulesLoadState {
  nonce: number;
  data: CatalogModulesResponse;
  error: string;
}

const EMPTY_MODULES: CatalogModulesResponse = { modules: [], categories: [], tags: [] };

export function useCatalogModules() {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<ModulesLoadState>({
    nonce: -1,
    data: EMPTY_MODULES,
    error: "",
  });

  useEffect(() => {
    let cancelled = false;
    void listCatalogModules(nonce > 0)
      .then((data) => {
        if (!cancelled) setState({ nonce, data, error: "" });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({
            nonce,
            data: EMPTY_MODULES,
            error: err instanceof Error ? err.message : "Could not load module metadata.",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const ready = state.nonce === nonce;

  return {
    modules: ready ? state.data.modules : [],
    categories: ready ? state.data.categories : [],
    tags: ready ? state.data.tags : [],
    loading: !ready,
    error: ready ? state.error : "",
    reload,
  };
}

function toggleListValue(list: string[] | undefined, value: string): string[] {
  const cur = new Set(list ?? []);
  if (cur.has(value)) cur.delete(value);
  else cur.add(value);
  return [...cur];
}

export function useBrowseFilterHandlers(
  query: CatalogQuery,
  updateQuery: (patch: Partial<CatalogQuery>) => void
) {
  const handleSelectCat = useCallback(
    (c: string) => {
      const same = query.category?.toLowerCase() === c.toLowerCase();
      updateQuery({ category: same ? undefined : c, offset: 0 });
    },
    [query.category, updateQuery]
  );
  const handleToggleTag = useCallback(
    (t: string) => updateQuery({ tags: toggleListValue(query.tags, t), offset: 0 }),
    [query.tags, updateQuery]
  );
  const handleToggleGen = useCallback(
    (g: string) => updateQuery({ generators: toggleListValue(query.generators, g), offset: 0 }),
    [query.generators, updateQuery]
  );
  const handleToggleCtrl = useCallback(
    (c: string) => updateQuery({ controls: toggleListValue(query.controls, c), offset: 0 }),
    [query.controls, updateQuery]
  );
  const handleHasControl = useCallback(
    (hasControl: boolean | undefined) => updateQuery({ hasControl, offset: 0 }),
    [updateQuery]
  );
  const handleSelectModCat = useCallback(
    (mc: string) => {
      const same = query.moduleCategory?.toLowerCase() === mc.toLowerCase();
      updateQuery({ moduleCategory: same ? undefined : mc, offset: 0 });
    },
    [query.moduleCategory, updateQuery]
  );
  const handleSelectModTag = useCallback(
    (mt: string) => {
      const same = query.moduleTag?.toLowerCase() === mt.toLowerCase();
      updateQuery({ moduleTag: same ? undefined : mt, offset: 0 });
    },
    [query.moduleTag, updateQuery]
  );
  const handleClear = useCallback(
    () => updateQuery({ ...defaultCatalogQuery(), author: undefined }),
    [updateQuery]
  );
  return {
    handleSelectCat,
    handleToggleTag,
    handleToggleGen,
    handleToggleCtrl,
    handleHasControl,
    handleSelectModCat,
    handleSelectModTag,
    handleClear,
  };
}

export function useCatalogTagMap(): Map<string, CatalogTag> {
  const { tags } = useCatalogTags();
  return useMemo(() => new Map(tags.map((t) => [t.slug, t])), [tags]);
}
