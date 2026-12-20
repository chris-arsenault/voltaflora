import { useSyncExternalStore } from "react";
import { UserManager, WebStorageStateStore, type User } from "oidc-client-ts";
import { getCatalogConfig, hasCognitoAuth } from "./config";

const VOLTAFLORA_ADMIN_ROLE = "voltaflora:admin";

export interface AuthSnapshot {
  ready: boolean;
  configured: boolean;
  authenticated: boolean;
  isAdmin: boolean;
  sub: string | null;
  handle: string | null;
  email: string | null;
}

let manager: UserManager | undefined;
let currentUser: User | null = null;
let authReady = false;
let initPromise: Promise<User | null> | null = null;
const listeners = new Set<() => void>();
const beforeRedirectHooks = new Set<() => void>();

let cachedSnapshot: AuthSnapshot = {
  ready: false,
  configured: false,
  authenticated: false,
  isAdmin: false,
  sub: null,
  handle: null,
  email: null,
};

function parseJwtPayload(token: string | undefined): Record<string, unknown> {
  if (!token) return {};
  const part = token.split(".")[1];
  if (!part) return {};
  try {
    const pad = "=".repeat((4 - (part.length % 4)) % 4);
    const b64 = (part + pad).replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(b64)) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function isReadableHandle(val: unknown): val is string {
  if (typeof val !== "string") return false;
  const s = val.trim();
  if (!s) return false;
  return !(s.length === 36 && s.split("-").length === 5);
}

function resolveDisplayHandle(user: User | null): string | null {
  if (!user) return null;
  const profile = user.profile as Record<string, unknown>;
  const accessClaims = parseJwtPayload(user.access_token);
  const found = [
    profile.preferred_username,
    accessClaims.preferred_username,
    accessClaims.username,
    profile["cognito:username"],
    profile.name,
  ].find(isReadableHandle);
  if (found) return found.trim();
  const email = typeof profile.email === "string" ? profile.email : "";
  if (email.includes("@")) return email.split("@")[0];
  return user.profile.sub?.slice(0, 8) ?? "Account";
}

export function hasVoltafloraAdminRole(accessToken: string | undefined): boolean {
  const claims = parseJwtPayload(accessToken);
  const raw = claims.ahara_roles;
  if (!Array.isArray(raw)) return false;
  return raw.some(
    (entry) => typeof entry === "string" && entry.toLowerCase() === VOLTAFLORA_ADMIN_ROLE
  );
}

function resolveEmail(user: User | null): string | null {
  return typeof user?.profile.email === "string" ? user.profile.email : null;
}

function rebuildSnapshot(): void {
  const configured = hasCognitoAuth();
  const activeUser = currentUser && !currentUser.expired ? currentUser : null;
  cachedSnapshot = {
    ready: authReady || !configured,
    configured,
    authenticated: activeUser !== null,
    isAdmin: hasVoltafloraAdminRole(activeUser?.access_token),
    sub: activeUser?.profile.sub ?? null,
    handle: resolveDisplayHandle(activeUser),
    email: resolveEmail(activeUser),
  };
}

function emitChange(): void {
  rebuildSnapshot();
  for (const fn of listeners) fn();
}

function siteRootUrl(): string {
  return `${window.location.origin}/`;
}

function getUserManager(): UserManager {
  const cfg = getCatalogConfig();
  if (!cfg.authIssuer || !cfg.authDomain || !cfg.cognitoClientId) {
    throw Error("Sign-in is not configured in this environment.");
  }
  if (!manager) {
    manager = new UserManager({
      authority: cfg.authIssuer,
      client_id: cfg.cognitoClientId,
      redirect_uri: siteRootUrl(),
      response_type: "code",
      scope: "openid email profile",
      userStore: new WebStorageStateStore({ store: window.localStorage }),
      automaticSilentRenew: true,
    });
    manager.events.addUserLoaded((u) => {
      currentUser = u;
      emitChange();
    });
    manager.events.addUserUnloaded(() => {
      currentUser = null;
      emitChange();
    });
    manager.events.addSilentRenewError(() => {
      currentUser = null;
      emitChange();
    });
  }
  return manager;
}

export function resetCatalogAuthForTests(): void {
  manager = undefined;
  currentUser = null;
  authReady = false;
  initPromise = null;
  rebuildSnapshot();
}

export function onBeforeAuthRedirect(hook: () => void): () => void {
  beforeRedirectHooks.add(hook);
  return () => {
    beforeRedirectHooks.delete(hook);
  };
}

export function isOidcCallbackUrl(search = window.location.search): boolean {
  const params = new URLSearchParams(search);
  return params.has("code") && params.has("state");
}

function sanitizeReturnPath(rawState: unknown): string {
  if (typeof rawState === "string" && rawState.startsWith("/") && !rawState.startsWith("//")) {
    return rawState;
  }
  return window.location.pathname || "/";
}

export async function initCatalogAuth(): Promise<User | null> {
  if (!hasCognitoAuth()) {
    authReady = true;
    emitChange();
    return null;
  }
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const mgr = getUserManager();
      if (isOidcCallbackUrl()) {
        const user = await mgr.signinRedirectCallback();
        const returnTo = sanitizeReturnPath(user.state);
        window.history.replaceState(null, "", returnTo);
        currentUser = user;
        return user;
      }
      const stored = await mgr.getUser();
      if (stored && !stored.expired) {
        currentUser = stored;
        return stored;
      }
      if (stored?.expired) {
        currentUser = await mgr.signinSilent().catch(() => null);
        return currentUser;
      }
      currentUser = null;
      return null;
    } catch {
      if (isOidcCallbackUrl()) {
        window.history.replaceState(null, "", window.location.pathname || "/");
      }
      currentUser = null;
      return null;
    } finally {
      authReady = true;
      emitChange();
    }
  })();
  return initPromise;
}

export async function readAccessToken(): Promise<string | null> {
  if (!hasCognitoAuth()) return null;
  if (!authReady) await initCatalogAuth();
  if (!currentUser) return null;
  if (currentUser.expired) {
    currentUser = await getUserManager()
      .signinSilent()
      .catch(() => null);
    emitChange();
  }
  return currentUser?.access_token ?? null;
}

export async function startSignIn(returnPath?: string): Promise<void> {
  for (const hook of beforeRedirectHooks) {
    try {
      hook();
    } catch {
      // Never block sign-in if a local flush hook throws
    }
  }
  const target =
    returnPath ?? `${window.location.pathname}${window.location.search}${window.location.hash}`;
  await getUserManager().signinRedirect({ state: target });
}

export async function startSignOut(): Promise<void> {
  const cfg = getCatalogConfig();
  if (hasCognitoAuth()) {
    await getUserManager().removeUser();
  }
  currentUser = null;
  emitChange();
  if (cfg.authDomain && cfg.cognitoClientId) {
    const domainBase =
      cfg.authDomain.startsWith("http://") || cfg.authDomain.startsWith("https://")
        ? cfg.authDomain
        : `https://${cfg.authDomain}`;
    const logoutUrl = new URL(`${domainBase}/logout`);
    logoutUrl.searchParams.set("client_id", cfg.cognitoClientId);
    logoutUrl.searchParams.set("logout_uri", siteRootUrl());
    window.location.assign(logoutUrl.toString());
  }
}

export function subscribeCatalogAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getCatalogAuthSnapshot(): AuthSnapshot {
  if (!authReady && hasCognitoAuth() && !initPromise) {
    void initCatalogAuth();
  } else if (!hasCognitoAuth() && !cachedSnapshot.ready) {
    rebuildSnapshot();
  }
  return cachedSnapshot;
}

export function useCatalogAuth(): AuthSnapshot {
  return useSyncExternalStore(subscribeCatalogAuth, getCatalogAuthSnapshot, getCatalogAuthSnapshot);
}
