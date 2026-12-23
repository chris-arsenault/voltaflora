import { useCallback, type MouseEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import { toggleMarketDrawer, useMarketStore } from "../seedbank/marketStore";

export function HeaderAccountControls() {
  const auth = useCatalogAuth();
  const drawerTab = useMarketStore((s) => s.drawerTab);
  const surface = useMarketStore((s) => s.surface);
  const drawerOpen = surface === "drawer" && drawerTab === "seedbank";

  const handleMarketClick = useCallback((e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    toggleMarketDrawer("seedbank");
  }, []);

  return (
    <div className="headerCatalogNav">
      <a
        className={drawerOpen ? "marketNavLink active" : "marketNavLink"}
        href="/seedbank"
        aria-current={drawerOpen ? "page" : undefined}
        onClick={handleMarketClick}
        title="Open Voltaflora Seedbank drawer (Ctrl/⌘+Click for full tab)"
      >
        Seedbank
      </a>
      {auth.configured && (
        <span className="authChip">
          {auth.authenticated ? (
            <>
              <span className="authHandle" title={auth.email ?? auth.accountLabel ?? "Signed in"}>
                {auth.accountLabel}
              </span>
              <button
                type="button"
                data-do="signOut"
                className="ghost"
                title="Sign out of Voltaflora"
                aria-label="Sign out of Voltaflora"
              >
                Sign out
              </button>
            </>
          ) : (
            <button
              type="button"
              data-do="signIn"
              className="soft"
              title="Sign in to save & share"
              aria-label="Sign in to save & share"
            >
              Sign in
            </button>
          )}
        </span>
      )}
    </div>
  );
}
