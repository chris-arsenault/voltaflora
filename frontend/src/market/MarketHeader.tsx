import { useCallback, type ChangeEvent } from "react";
import { startSignIn, startSignOut, useCatalogAuth } from "../catalog/auth";
import { getCatalogConfig } from "../catalog/config";

export interface MarketHeaderProps {
  searchQuery: string;
  onSearchChange: (next: string) => void;
  onNavigateHome: () => void;
  onOpenPublish: () => void;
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

function MarketHeaderActions({ onOpenPublish }: { onOpenPublish: () => void }) {
  const auth = useCatalogAuth();
  const synthUrl = getCatalogConfig().synthBaseUrl || "https://voltaflora.ahara.io";
  const handleSignIn = useCallback(() => void startSignIn(), []);
  const handleSignOut = useCallback(() => void startSignOut(), []);

  return (
    <div className="mkHeaderRight">
      {auth.authenticated && (
        <button type="button" className="mkBtn mkBtnPrimary" onClick={onOpenPublish}>
          + Publish
        </button>
      )}
      <a className="mkBtn" href={synthUrl}>
        Open Voltaflora ↗
      </a>
      {auth.configured && !auth.authenticated && (
        <button type="button" className="mkBtn mkBtnPrimary" onClick={handleSignIn}>
          Sign in
        </button>
      )}
      {auth.configured && auth.authenticated && (
        <>
          <span className="mkUserHandle">@{auth.handle}</span>
          <button type="button" className="mkBtn" onClick={handleSignOut}>
            Sign out
          </button>
        </>
      )}
    </div>
  );
}

export function MarketHeader({
  searchQuery,
  onSearchChange,
  onNavigateHome,
  onOpenPublish,
}: MarketHeaderProps) {
  const handleInput = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => onSearchChange(e.target.value),
    [onSearchChange]
  );

  return (
    <header className="mkHeader">
      <button type="button" className="mkBrand" onClick={onNavigateHome}>
        <MarketBrandLogo />
        <span>Voltaflora</span>
        <span className="mkBrandBadge">Catalog</span>
      </button>

      <div className="mkSearchWrap">
        <input
          type="search"
          className="mkSearchInput"
          aria-label="Search catalog"
          placeholder="Search patches, projects, effects, kits, modules, or tags…"
          value={searchQuery}
          onChange={handleInput}
        />
      </div>

      <MarketHeaderActions onOpenPublish={onOpenPublish} />
    </header>
  );
}
