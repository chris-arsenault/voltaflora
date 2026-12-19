import { useCallback, useEffect, useState } from "react";
import { startSignIn, useCatalogAuth } from "../catalog/auth";
import { getCatalogItemDetail, listCatalogItems, setCatalogItemStar } from "../catalog/client";
import type {
  CatalogFacets,
  CatalogItemDetail,
  CatalogItemSummary,
  CatalogQuery,
} from "../catalog/types";
import {
  defaultCatalogQuery,
  isUnfilteredRootQuery,
  pickSpotlightItems,
  readCatalogQueryFromLocation,
  syncCatalogBrowseUrl,
} from "./format";
import {
  marketItemPath,
  marketRootPath,
  readMarketRouteSlug,
  type DrawerTargetContext,
} from "./seedbankBridge";
import type { MarketAudioController } from "./useSeedbankAudio";

const EMPTY_FACETS: CatalogFacets = {
  kinds: [],
  categories: [],
  modules: [],
  tags: [],
};

interface BrowseEffectState {
  mode: "drawer" | "full";
  activeSlug: string | null;
  query: CatalogQuery;
  authenticated: boolean;
  reloadNonce: number;
  setItems: (items: CatalogItemSummary[]) => void;
  setSpotlight: React.Dispatch<React.SetStateAction<CatalogItemSummary[]>>;
  setTotal: (total: number) => void;
  setFacets: (facets: CatalogFacets) => void;
  setIsInitialLoading: (v: boolean) => void;
  setIsFetchingList: (v: boolean) => void;
  setErrorText: (msg: string) => void;
}

function useBrowseListEffect(s: BrowseEffectState) {
  const {
    mode,
    activeSlug,
    query,
    authenticated,
    reloadNonce,
    setItems,
    setSpotlight,
    setTotal,
    setFacets,
    setIsInitialLoading,
    setIsFetchingList,
    setErrorText,
  } = s;

  useEffect(() => {
    if (activeSlug) return;
    let cancelled = false;
    if (mode === "full") syncCatalogBrowseUrl(query);
    setIsFetchingList(true);
    void listCatalogItems(query)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setTotal(res.total);
        setFacets(res.facets);
        if (isUnfilteredRootQuery(query)) {
          setSpotlight(pickSpotlightItems(res.items));
        }
        setErrorText("");
      })
      .catch((err: unknown) => {
        if (!cancelled)
          setErrorText(err instanceof Error ? err.message : "Could not load catalog.");
      })
      .finally(() => {
        if (!cancelled) {
          setIsFetchingList(false);
          setIsInitialLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    activeSlug,
    authenticated,
    mode,
    query,
    reloadNonce,
    setErrorText,
    setFacets,
    setIsFetchingList,
    setIsInitialLoading,
    setItems,
    setSpotlight,
    setTotal,
  ]);
}

function useDetailLoadEffect(
  activeSlug: string | null,
  authenticated: boolean,
  setDetail: (detail: CatalogItemDetail | null) => void,
  setIsDetailLoading: (v: boolean) => void,
  setErrorText: (msg: string) => void
) {
  useEffect(() => {
    if (!activeSlug) {
      setIsDetailLoading(false);
      return;
    }
    let cancelled = false;
    setIsDetailLoading(true);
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
      })
      .finally(() => {
        if (!cancelled) setIsDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSlug, authenticated, setDetail, setErrorText, setIsDetailLoading]);
}

function usePopStateSync(
  mode: "drawer" | "full",
  setActiveSlug: (slug: string | null) => void,
  setDetail: (detail: CatalogItemDetail | null) => void,
  setQuery: (q: CatalogQuery) => void
) {
  useEffect(() => {
    if (mode !== "full") return;
    const onPop = () => {
      const nextSlug = readMarketRouteSlug();
      setActiveSlug(nextSlug);
      if (!nextSlug) setDetail(null);
      setQuery(readCatalogQueryFromLocation());
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [mode, setActiveSlug, setDetail, setQuery]);
}

function useDrawerTargetEffect(
  drawerTarget: DrawerTargetContext | null,
  targetVersion: number,
  setActiveSlug: (slug: string | null) => void,
  setDetail: (detail: CatalogItemDetail | null) => void,
  setQuery: React.Dispatch<React.SetStateAction<CatalogQuery>>
) {
  useEffect(() => {
    if (!drawerTarget?.kind) return;
    setActiveSlug(null);
    setDetail(null);
    setQuery((prev) => ({
      ...prev,
      kind: drawerTarget.kind,
      category: undefined,
      offset: 0,
    }));
  }, [drawerTarget?.kind, setActiveSlug, setDetail, setQuery, targetVersion]);
}

function useStarCatalogItem(
  authenticated: boolean,
  configured: boolean,
  setItems: React.Dispatch<React.SetStateAction<CatalogItemSummary[]>>,
  setSpotlight: React.Dispatch<React.SetStateAction<CatalogItemSummary[]>>,
  setDetail: React.Dispatch<React.SetStateAction<CatalogItemDetail | null>>
) {
  return useCallback(
    async (target: CatalogItemSummary) => {
      if (!authenticated) {
        if (configured) await startSignIn();
        return;
      }
      const res = await setCatalogItemStar(target.id, !target.starred);
      const patchItem = (i: CatalogItemSummary) =>
        i.id === target.id ? { ...i, starred: res.starred, starCount: res.starCount } : i;
      setItems((prev) => prev.map(patchItem));
      setSpotlight((prev) => prev.map(patchItem));
      setDetail((prev) =>
        prev && prev.item.id === target.id ? { ...prev, item: patchItem(prev.item) } : prev
      );
    },
    [authenticated, configured, setDetail, setItems, setSpotlight]
  );
}

function useCatalogNavActions(params: {
  mode: "drawer" | "full";
  audio: MarketAudioController;
  activeSlug: string | null;
  setActiveSlug: (slug: string | null) => void;
  setDetail: (detail: CatalogItemDetail | null) => void;
  setIsDetailLoading: (v: boolean) => void;
  setErrorText: (msg: string) => void;
  setQuery: React.Dispatch<React.SetStateAction<CatalogQuery>>;
}) {
  const {
    mode,
    audio,
    activeSlug,
    setActiveSlug,
    setDetail,
    setIsDetailLoading,
    setErrorText,
    setQuery,
  } = params;

  const navigateHome = useCallback(() => {
    audio.stop();
    if (mode === "full") window.history.pushState(null, "", marketRootPath());
    setErrorText("");
    setActiveSlug(null);
    setDetail(null);
  }, [audio, mode, setActiveSlug, setDetail, setErrorText]);

  const openDetail = useCallback(
    (slug: string) => {
      audio.stop();
      if (mode === "full") window.history.pushState(null, "", marketItemPath(slug));
      setErrorText("");
      setDetail(null);
      setIsDetailLoading(true);
      setActiveSlug(slug);
    },
    [audio, mode, setActiveSlug, setDetail, setErrorText, setIsDetailLoading]
  );

  const updateQuery = useCallback(
    (patch: Partial<CatalogQuery>) => {
      if (activeSlug) {
        if (mode === "full") window.history.pushState(null, "", marketRootPath());
        setErrorText("");
        setActiveSlug(null);
        setDetail(null);
      }
      setQuery((prev) => ({ ...prev, ...patch }));
    },
    [activeSlug, mode, setActiveSlug, setDetail, setErrorText, setQuery]
  );

  return { navigateHome, openDetail, updateQuery };
}

function useCatalogState(isFull: boolean) {
  const [activeSlug, setActiveSlug] = useState<string | null>(() =>
    isFull ? readMarketRouteSlug() : null
  );
  const [query, setQuery] = useState<CatalogQuery>(() =>
    isFull ? readCatalogQueryFromLocation() : defaultCatalogQuery()
  );
  const [items, setItems] = useState<CatalogItemSummary[]>([]);
  const [spotlight, setSpotlight] = useState<CatalogItemSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [facets, setFacets] = useState<CatalogFacets>(EMPTY_FACETS);
  const [detail, setDetail] = useState<CatalogItemDetail | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(() => !activeSlug);
  const [isFetchingList, setIsFetchingList] = useState(false);
  const [isDetailLoading, setIsDetailLoading] = useState(() => Boolean(activeSlug));
  const [errorText, setErrorText] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  return {
    activeSlug,
    setActiveSlug,
    query,
    setQuery,
    items,
    setItems,
    spotlight,
    setSpotlight,
    total,
    setTotal,
    facets,
    setFacets,
    detail,
    setDetail,
    isInitialLoading,
    setIsInitialLoading,
    isFetchingList,
    setIsFetchingList,
    isDetailLoading,
    setIsDetailLoading,
    errorText,
    setErrorText,
    reloadNonce,
    setReloadNonce,
  };
}

export function useMarketCatalog(
  audio: MarketAudioController,
  mode: "drawer" | "full",
  drawerTarget: DrawerTargetContext | null,
  targetVersion: number
) {
  const auth = useCatalogAuth();
  const isFull = mode === "full";
  const st = useCatalogState(isFull);

  usePopStateSync(mode, st.setActiveSlug, st.setDetail, st.setQuery);
  useDrawerTargetEffect(drawerTarget, targetVersion, st.setActiveSlug, st.setDetail, st.setQuery);
  useBrowseListEffect({ mode, authenticated: auth.authenticated, ...st });
  useDetailLoadEffect(
    st.activeSlug,
    auth.authenticated,
    st.setDetail,
    st.setIsDetailLoading,
    st.setErrorText
  );
  const nav = useCatalogNavActions({ mode, audio, ...st });
  const handleStarItem = useStarCatalogItem(
    auth.authenticated,
    auth.configured,
    st.setItems,
    st.setSpotlight,
    st.setDetail
  );
  const bumpReload = useCallback(() => st.setReloadNonce((n) => n + 1), [st]);
  const showSpotlight =
    isFull && !st.activeSlug && isUnfilteredRootQuery(st.query) && st.spotlight.length > 0;

  return {
    activeSlug: st.activeSlug,
    query: st.query,
    items: st.items,
    spotlight: st.spotlight,
    showSpotlight,
    total: st.total,
    facets: st.facets,
    detail: st.detail,
    isInitialLoading: st.isInitialLoading,
    isFetchingList: st.isFetchingList,
    isDetailLoading: st.isDetailLoading,
    errorText: st.errorText,
    setDetail: st.setDetail,
    ...nav,
    handleStarItem,
    bumpReload,
  };
}
