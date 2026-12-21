import { useMutation, useQuery, useIsFetching } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { startSignIn, useCatalogAuth } from "../catalog/auth";
import { SiteCredits } from "../components/SiteCredits";
import { catalogDetail, invalidateCatalogItems, setCatalogItemStar } from "../catalog/client";
import type { ShareDocumentKind } from "../documents/documentKinds";
import type { CatalogItemSummary } from "../catalog/types";
import { isUnfilteredRootQuery } from "./format";
import { SeedbankOverview } from "./SeedbankOverview";
import { BrowseContent } from "./SeedbankBrowse";
import {
  marketItemPath,
  openSeedbankOverview,
  updateQuery,
  toggleModule,
  openImportSheet,
  openPinVersionModal,
  setDrawerTab,
  shareActiveProject,
  useMarketStore,
} from "./marketStore";
import { MyStudioPanel } from "./MyStudioPanel";
import { SeedbankCategoryAdminModal } from "./SeedbankCategoryAdminModal";
import { MarketDetail } from "./SeedbankDetail";
import { MarketDetailSkeleton } from "./SeedbankDetailParts";
import { MarketHeader } from "./SeedbankHeader";
import { MarketPlayerDock } from "./SeedbankPlayerDock";
import { useMarketAudio, type MarketAudioController } from "./useSeedbankAudio";

function backToKind(kind: ShareDocumentKind) {
  updateQuery({ kind, category: undefined, offset: 0 });
}
function backToCategory(kind: ShareDocumentKind, category: string) {
  updateQuery({ kind, category, offset: 0 });
}
function filterModuleCategory(moduleCategory: string) {
  updateQuery({ moduleCategory, offset: 0 });
}
function filterTag(tag: string) {
  updateQuery({ tags: [tag], offset: 0 });
}
function searchCatalog(q: string) {
  updateQuery({ q, offset: 0 });
}

function ItemDetail({
  slug,
  audio,
  backToResults,
  openDetail,
  toggleStar,
}: {
  slug: string;
  audio: MarketAudioController;
  backToResults: () => void;
  openDetail: (slug: string) => void;
  toggleStar: (item: CatalogItemSummary) => void;
}) {
  const viewer = useCatalogAuth((s) => s.sub);
  const { data, error } = useQuery(catalogDetail(slug, viewer));
  const handleStar = useCallback(() => {
    if (data) toggleStar(data.item);
  }, [data, toggleStar]);
  if (error) return <div className="mkEmptyState">{error.message}</div>;
  if (!data) return <MarketDetailSkeleton />;
  return (
    <MarketDetail
      detail={data}
      audio={audio}
      onBack={backToResults}
      onBackToKind={backToKind}
      onBackToCategory={backToCategory}
      onOpenDetail={openDetail}
      onFilterModule={toggleModule}
      onFilterModuleCategory={filterModuleCategory}
      onFilterTag={filterTag}
      onToggleStar={handleStar}
      onDeleted={backToResults}
    />
  );
}

function MarketContent({
  mode,
  audio,
  openDetail,
  backToResults,
  toggleStar,
}: {
  mode: "drawer" | "full";
  audio: MarketAudioController;
  openDetail: (slug: string) => void;
  backToResults: () => void;
  toggleStar: (item: CatalogItemSummary) => void;
}) {
  const activeSlug = useMarketStore((s) => s.activeSlug);
  const drawerTab = useMarketStore((s) => s.drawerTab);
  const shareItemId = useMarketStore((s) => s.shareItemId);
  const drawerTarget = useMarketStore((s) => s.drawerTarget);
  const query = useMarketStore((s) => s.query);
  if (mode === "drawer" && drawerTab === "studio")
    return (
      <main className="mkMain">
        <MyStudioPanel
          searchQuery={query.q ?? ""}
          drawerTarget={drawerTarget}
          audio={audio}
          onOpenPin={openPinVersionModal}
          onOpenImport={openImportSheet}
          shareItemId={shareItemId}
          onViewItem={openDetail}
        />
      </main>
    );
  if (activeSlug)
    return (
      <main className="mkMain">
        <ItemDetail
          slug={activeSlug}
          audio={audio}
          backToResults={backToResults}
          openDetail={openDetail}
          toggleStar={toggleStar}
        />
      </main>
    );
  if (isUnfilteredRootQuery(query)) return <SeedbankOverview />;
  return (
    <BrowseContent mode={mode} audio={audio} openDetail={openDetail} toggleStar={toggleStar} />
  );
}
export function MarketApp({ mode = "full" }: { mode?: "full" | "drawer" }) {
  const drawerTab = useMarketStore((s) => s.drawerTab);
  const drawerTarget = useMarketStore((s) => s.drawerTarget);

  const studioBooted = useMarketStore((s) => s.studioBooted);
  const activeSlug = useMarketStore((s) => s.activeSlug);
  const query = useMarketStore((s) => s.query);
  const audio = useMarketAudio();
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const isMyStudio = mode === "drawer" && drawerTab === "studio";
  const openCategories = useCallback(() => setCategoriesOpen(true), []);
  const closeCategories = useCallback(() => setCategoriesOpen(false), []);
  const fetching = useIsFetching({ queryKey: ["items", "browse"] });
  const star = useMutation({
    mutationFn: (item: CatalogItemSummary) => setCatalogItemStar(item.id, !item.starred),
    onSuccess: invalidateCatalogItems,
  });
  function toggleStar(item: CatalogItemSummary) {
    const auth = useCatalogAuth.getState();
    if (auth.authenticated) star.mutate(item);
    else if (auth.configured) void startSignIn();
  }
  function openDetail(slug: string) {
    audio.stop();
    if (mode === "full") window.history.pushState(null, "", marketItemPath(slug));
    if (isMyStudio) setDrawerTab("seedbank");
    useMarketStore.setState({ activeSlug: slug });
  }
  function navigateHome() {
    audio.stop();
    openSeedbankOverview();
  }
  function backToResults() {
    audio.stop();
    updateQuery({});
  }
  return (
    <div className={mode === "drawer" ? "mkShell mkShell-drawer" : "mkShell mkShell-full"}>
      <MarketHeader
        mode={mode}
        drawerTab={drawerTab}
        studioBooted={studioBooted}
        activeSlug={activeSlug}
        drawerTarget={drawerTarget}
        searchQuery={query.q ?? ""}
        isFetching={fetching > 0}
        onSearchChange={searchCatalog}
        onNavigateHome={navigateHome}
        onShareFromStudio={shareActiveProject}
        onOpenCategories={openCategories}
      />
      {star.error && <div className="mkAudioBanner error">{star.error.message}</div>}
      <MarketContent
        mode={mode}
        audio={audio}
        openDetail={openDetail}
        backToResults={backToResults}
        toggleStar={toggleStar}
      />
      <footer className="mkFooter">
        <SiteCredits />
      </footer>
      <MarketPlayerDock audio={audio} activeSlug={activeSlug} onOpenDetail={openDetail} />
      {categoriesOpen && (
        <SeedbankCategoryAdminModal
          initialKind={query.kind && query.kind !== "all" ? query.kind : "patch"}
          onClose={closeCategories}
        />
      )}
    </div>
  );
}
