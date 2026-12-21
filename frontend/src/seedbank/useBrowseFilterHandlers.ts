import { useCallback } from "react";
import type { CatalogQuery } from "../catalog/types";
import { defaultCatalogQuery } from "./catalogRoute";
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
    () => updateQuery({ ...defaultCatalogQuery(), kind: query.kind }),
    [query.kind, updateQuery]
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
