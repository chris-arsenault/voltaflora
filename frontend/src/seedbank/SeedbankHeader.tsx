import { useCallback, type ChangeEvent, type MouseEvent } from "react";
import { startSignIn, startSignOut, useCatalogAuth } from "../catalog/auth";
import {
  closeMarket,
  openMarketFull,
  setDrawerTab,
  type DrawerTab,
  type DrawerTargetContext,
} from "./seedbankBridge";

export interface MarketHeaderProps {
  mode: "drawer" | "full";
  drawerTab?: DrawerTab;
  studioBooted: boolean;
  activeSlug: string | null;
  drawerTarget: DrawerTargetContext | null;
  searchQuery: string;
  isFetching?: boolean;
  onSearchChange: (next: string) => void;
  onNavigateHome: () => void;
  onOpenPublish: () => void;
  onOpenCategories?: () => void;
}

function MarketBrandLogo() {
  return (
    <svg
      viewBox="0 0 40 42"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M20 25.8C11.2 25.3 6.3 18.8 7 9.6 11.8 10.7 14.9 14 16.2 18.6" />
      <path d="M20 25.8C28.8 25.3 33.7 18.8 33 9.6 28.2 10.7 25.1 14 23.8 18.6" />
      <path d="M20 4.5C14.3 11.4 14.7 20.2 20 25.8 25.3 20.2 25.7 11.4 20 4.5Z" />
      <path d="M6.5 33.4H13.5L16.8 29.2 23.2 37.6 26.5 33.4H33.5" stroke="#ffb884" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className="mkSearchIcon" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="10.5" cy="10.5" r="6.8" />
      <path d="M15.8 15.8L21 21" />
    </svg>
  );
}

function MarketSearchInput({
  searchQuery,
  isFetching,
  onSearchChange,
}: {
  searchQuery: string;
  isFetching: boolean;
  onSearchChange: (next: string) => void;
}) {
  const handleInput = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => onSearchChange(e.target.value),
    [onSearchChange]
  );
  const handleClear = useCallback(() => onSearchChange(""), [onSearchChange]);

  return (
    <div className="mkSearchWrap">
      <SearchIcon />
      <input
        type="search"
        className="mkSearchInput"
        aria-label="Search catalog"
        placeholder="Search patches, sessions, effects, kits, modules, or tags…"
        value={searchQuery}
        onChange={handleInput}
      />
      <span className="mkSearchTail">
        {isFetching && <span className="mkInlineSpinner" aria-hidden="true" />}
        {searchQuery && (
          <button
            type="button"
            className="mkSearchClear"
            aria-label="Clear search"
            onClick={handleClear}
          >
            ×
          </button>
        )}
      </span>
    </div>
  );
}

function FullHeaderActions({
  studioBooted,
  onOpenPublish,
  onOpenCategories,
}: {
  studioBooted: boolean;
  onOpenPublish: () => void;
  onOpenCategories?: () => void;
}) {
  const auth = useCatalogAuth();
  const handleSignIn = useCallback(() => void startSignIn(), []);
  const handleSignOut = useCallback(() => void startSignOut(), []);
  const handleOpenStudio = useCallback((e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    closeMarket();
  }, []);

  return (
    <div className="mkHeaderRight">
      {auth.isAdmin && onOpenCategories && (
        <button type="button" className="mkBtn mkBtnGhost" onClick={onOpenCategories}>
          Categories
        </button>
      )}
      {auth.authenticated && (
        <button type="button" className="mkBtn mkBtnPrimary" onClick={onOpenPublish}>
          + Publish
        </button>
      )}
      <a className="mkBtn mkBtnGhost" href="/" onClick={handleOpenStudio}>
        {studioBooted ? "← Back to Studio" : "Open Voltaflora ↗"}
      </a>
      {auth.configured && !auth.authenticated && (
        <button type="button" className="mkBtn mkBtnPrimary" onClick={handleSignIn}>
          Sign in
        </button>
      )}
      {auth.configured && auth.authenticated && (
        <div className="mkAccountCluster">
          <span className="mkUserHandle">@{auth.handle}</span>
          <button type="button" className="mkBtn mkBtnSm" onClick={handleSignOut}>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function DrawerHeader({
  drawerTab = "seedbank",
  activeSlug,
  drawerTarget,
  searchQuery,
  isFetching,
  onSearchChange,
  onOpenPublish,
  onOpenCategories,
}: Omit<MarketHeaderProps, "mode" | "studioBooted" | "onNavigateHome">) {
  const auth = useCatalogAuth();
  const handleExpand = useCallback(() => openMarketFull(activeSlug ?? undefined), [activeSlug]);

  return (
    <header className="mkHeader mkDrawerHeader">
      <div className="mkDrawerTopRow">
        <div className="mkDrawerTabGroup" role="tablist" aria-label="Browser source">
          <button
            type="button"
            role="tab"
            className="mkDrawerTab"
            aria-selected={drawerTab === "studio"}
            onClick={() => setDrawerTab("studio")}
          >
            My Studio
          </button>
          <button
            type="button"
            role="tab"
            className="mkDrawerTab"
            aria-selected={drawerTab === "seedbank"}
            onClick={() => setDrawerTab("seedbank")}
          >
            Seedbank
          </button>
        </div>
        {drawerTarget?.label && <span className="mkTargetPill">Target: {drawerTarget.label}</span>}
        <div className="mkHeaderRight">
          {drawerTab === "seedbank" && auth.isAdmin && onOpenCategories && (
            <button type="button" className="mkBtn mkBtnSm mkBtnGhost" onClick={onOpenCategories}>
              Categories
            </button>
          )}
          {drawerTab === "seedbank" && auth.authenticated && (
            <button type="button" className="mkBtn mkBtnSm mkBtnPrimary" onClick={onOpenPublish}>
              + Publish
            </button>
          )}
          {drawerTab === "seedbank" && (
            <button
              type="button"
              className="mkBtn mkBtnSm mkBtnGhost"
              onClick={handleExpand}
              title="Expand to full-screen Seedbank"
            >
              ⤢ Full Screen
            </button>
          )}
          <button
            type="button"
            className="mkBtn mkBtnSm"
            aria-label="Close Seedbank drawer"
            onClick={closeMarket}
          >
            ×
          </button>
        </div>
      </div>
      <MarketSearchInput
        searchQuery={searchQuery}
        isFetching={Boolean(isFetching)}
        onSearchChange={onSearchChange}
      />
    </header>
  );
}

export function MarketHeader(props: MarketHeaderProps) {
  if (props.mode === "drawer") {
    return (
      <DrawerHeader
        drawerTab={props.drawerTab}
        activeSlug={props.activeSlug}
        drawerTarget={props.drawerTarget}
        searchQuery={props.searchQuery}
        isFetching={props.isFetching}
        onSearchChange={props.onSearchChange}
        onOpenPublish={props.onOpenPublish}
        onOpenCategories={props.onOpenCategories}
      />
    );
  }

  return (
    <header className="mkHeader">
      <div className="mkHeaderInner">
        <button type="button" className="mkBrand" onClick={props.onNavigateHome}>
          <MarketBrandLogo />
          <span className="mkBrandWordmark">Voltaflora</span>
          <span className="mkBrandDivider" aria-hidden="true" />
          <span className="mkBrandSub">Seedbank</span>
        </button>

        <MarketSearchInput
          searchQuery={props.searchQuery}
          isFetching={Boolean(props.isFetching)}
          onSearchChange={props.onSearchChange}
        />

        <FullHeaderActions
          studioBooted={props.studioBooted}
          onOpenPublish={props.onOpenPublish}
          onOpenCategories={props.onOpenCategories}
        />
      </div>
    </header>
  );
}
