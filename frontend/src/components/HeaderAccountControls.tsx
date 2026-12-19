import { useCatalogAuth } from "../catalog/auth";
import { getCatalogConfig } from "../catalog/config";

export function HeaderAccountControls() {
  const auth = useCatalogAuth();
  const marketUrl = getCatalogConfig().marketBaseUrl || "https://market.voltaflora.ahara.io";
  return (
    <div className="headerCatalogNav">
      <a
        className="marketNavLink"
        href={marketUrl}
        target="_blank"
        rel="noopener noreferrer"
        title="Browse shared projects, patches, effects, kits and sequences"
      >
        Marketplace ↗
      </a>
      {auth.configured && (
        <span className="authChip">
          {auth.authenticated ? (
            <>
              <span className="authHandle" title={auth.email ?? auth.handle ?? "Signed in"}>
                @{auth.handle}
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
