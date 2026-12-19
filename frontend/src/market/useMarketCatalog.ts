import { useCallback, useEffect, useState } from "react";
import { startSignIn, useCatalogAuth } from "../catalog/auth";
import { getCatalogItemDetail, listCatalogItems, setCatalogItemStar } from "../catalog/client";
import type {
  CatalogFacets,
  CatalogItemDetail,
  CatalogItemSummary,
  CatalogQuery,
} from "../catalog/types";
import type { ShareDocumentKind } from "../documents/shareRegistry";
import type { MarketAudioController } from "./useMarketAudio";

const EMPTY_FACETS: CatalogFacets = {
  kinds: [],
  categories: [],
  modules: [],
  tags: [],
};

function readRouteSlug(pathname = window.location.pathname): string | null {
  const prefix = "/items/";
  if (!pathname.startsWith(prefix)) return null;
  let slug = decodeURIComponent(pathname.slice(prefix.length));
  while (slug.endsWith("/")) slug = slug.slice(0, -1);
  return slug || null;
}

function readQueryFromLocation(): CatalogQuery {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get("q") ?? "",
    kind: (params.get("kind") as ShareDocumentKind | "all" | null) ?? "all",
    category: params.get("category") ?? undefined,
    tag: params.get("tag") ?? undefined,
    modules: params.getAll("module").filter(Boolean),
    scope: (params.get("scope") as CatalogQuery["scope"]) ?? "all",
    sort: (params.get("sort") as CatalogQuery["sort"]) ?? "featured",
    limit: 60,
    offset: 0,
  };
}

function putOptionalParam(params: URLSearchParams, key: string, value?: string): void {
  const clean = value?.trim();
  if (clean) params.set(key, clean);
}

function syncBrowseUrl(query: CatalogQuery): void {
  const params = new URLSearchParams();
  putOptionalParam(params, "q", query.q);
  if (query.kind && query.kind !== "all") params.set("kind", query.kind);
  putOptionalParam(params, "category", query.category);
  putOptionalParam(params, "tag", query.tag);
  for (const m of query.modules ?? []) params.append("module", m);
  if (query.scope && query.scope !== "all") params.set("scope", query.scope);
  if (query.sort && query.sort !== "featured") params.set("sort", query.sort);
  const qs = params.toString();
  window.history.replaceState(null, "", qs ? `/?${qs}` : "/");
}

function useCatalogDataEffects(params: {
  activeSlug: string | null;
  query: CatalogQuery;
  authenticated: boolean;
  reloadNonce: number;
  setItems: (items: CatalogItemSummary[]) => void;
  setTotal: (total: number) => void;
  setFacets: (facets: CatalogFacets) => void;
  setDetail: (detail: CatalogItemDetail | null) => void;
  setErrorText: (msg: string) => void;
}) {
  const {
    activeSlug,
    query,
    authenticated,
    reloadNonce,
    setItems,
    setTotal,
    setFacets,
    setDetail,
    setErrorText,
  } = params;

  useEffect(() => {
    if (activeSlug) return;
    let cancelled = false;
    syncBrowseUrl(query);
    void listCatalogItems(query)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setFacets(res.facets);
        setErrorText("");
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setErrorText(err instanceof Error ? err.message : "Could not load catalog.");
      });
    return () => {
      cancelled = true;
    };
  }, [activeSlug, authenticated, query, reloadNonce, setErrorText, setFacets, setItems, setTotal]);

  useEffect(() => {
    if (!activeSlug) return;
    let cancelled = false;
    void getCatalogItemDetail(activeSlug)
      .then((res) => {
        if (!cancelled) {
          setDetail(res);
          setErrorText("");
        }
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setErrorText(err instanceof Error ? err.message : "Catalog item not found.");
      });
    return () => {
      cancelled = true;
    };
  }, [activeSlug, authenticated, setDetail, setErrorText]);
}

function usePopStateSync(
  setActiveSlug: (slug: string | null) => void,
  setDetail: (detail: CatalogItemDetail | null) => void,
  setQuery: (q: CatalogQuery) => void
) {
  useEffect(() => {
    const onPop = () => {
      const nextSlug = readRouteSlug();
      setActiveSlug(nextSlug);
      if (!nextSlug) setDetail(null);
      setQuery(readQueryFromLocation());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [setActiveSlug, setDetail, setQuery]);
}

function useStarCatalogItem(
  authenticated: boolean,
  configured: boolean,
  setItems: React.Dispatch<React.SetStateAction<CatalogItemSummary[]>>,
  setDetail: React.Dispatch<React.SetStateAction<CatalogItemDetail | null>>
) {
  return useCallback(
    async (target: CatalogItemSummary) => {
      if (!authenticated) {
        if (configured) await startSignIn();
        return;
      }
      const res = await setCatalogItemStar(target.id, !target.starred);
      setItems((prev) =>
        prev.map((i) =>
          i.id === target.id ? { ...i, starred: res.starred, starCount: res.starCount } : i
        )
      );
      setDetail((prev) =>
        prev && prev.item.id === target.id
          ? { ...prev, item: { ...prev.item, starred: res.starred, starCount: res.starCount } }
          : prev
      );
    },
    [authenticated, configured, setDetail, setItems]
  );
}

export function useMarketCatalog(audio: MarketAudioController) {
  const auth = useCatalogAuth();
  const [activeSlug, setActiveSlug] = useState<string | null>(() => readRouteSlug());
  const [query, setQuery] = useState<CatalogQuery>(() => readQueryFromLocation());
  const [items, setItems] = useState<CatalogItemSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<CatalogFacets>(EMPTY_FACETS);
  const [detail, setDetail] = useState<CatalogItemDetail | null>(null);
  const [errorText, setErrorText] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);

  usePopStateSync(setActiveSlug, setDetail, setQuery);
  useCatalogDataEffects({
    activeSlug,
    query,
    authenticated: auth.authenticated,
    reloadNonce,
    setItems,
    setTotal,
    setFacets,
    setDetail,
    setErrorText,
  });

  const navigateHome = useCallback(() => {
    audio.stop();
    window.history.pushState(null, "", "/");
    setActiveSlug(null);
    setDetail(null);
  }, [audio]);

  const openDetail = useCallback(
    (slug: string) => {
      audio.stop();
      window.history.pushState(null, "", `/items/${encodeURIComponent(slug)}`);
      setDetail(null);
      setActiveSlug(slug);
      window.scrollTo(0, 0);
    },
    [audio]
  );

  const updateQuery = useCallback(
    (patch: Partial<CatalogQuery>) => {
      if (activeSlug) {
        window.history.pushState(null, "", "/");
        setActiveSlug(null);
        setDetail(null);
      }
      setQuery((prev) => ({ ...prev, ...patch }));
    },
    [activeSlug]
  );

  const handleStarItem = useStarCatalogItem(
    auth.authenticated,
    auth.configured,
    setItems,
    setDetail
  );
  const bumpReload = useCallback(() => setReloadNonce((n) => n + 1), []);

  return {
    activeSlug,
    query,
    items,
    total,
    facets,
    detail,
    errorText,
    setDetail,
    navigateHome,
    openDetail,
    updateQuery,
    handleStarItem,
    bumpReload,
  };
}
