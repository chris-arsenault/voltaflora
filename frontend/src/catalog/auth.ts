import { queryClient } from "./queryClient";
import { create } from "zustand";
import { UserManager, WebStorageStateStore, type User } from "oidc-client-ts";
import { getCatalogConfig, hasCognitoAuth } from "./config";

const VOLTAFLORA_ADMIN_ROLE = "voltaflora:admin";

export interface AuthSnapshot {
  ready: boolean;
  configured: boolean;
  authenticated: boolean;
  isAdmin: boolean;
  sub: string | null;
  accountLabel: string | null;
  email: string | null;
}

let manager: UserManager | undefined;
let currentUser: User | null = null;
let initPromise: Promise<User | null> | null = null;
const beforeRedirectHooks = new Set<() => void>();

export const useCatalogAuth = create<AuthSnapshot>(() => ({
  ready: !hasCognitoAuth(),
  configured: hasCognitoAuth(),
  authenticated: false,
  isAdmin: false,
  sub: null,
  accountLabel: null,
  email: null,
}));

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

function readableLabel(val: unknown): val is string {
  if (typeof val !== "string") return false;
  const s = val.trim();
  return (
    !!s && !/^(google|github)_\d+$/i.test(s) && !(s.length === 36 && s.split("-").length === 5)
  );
}

// Only for the signed-in user's own UI. Published creator handles are separate.
export function resolveAccountLabel(profile: Record<string, unknown>, accessToken: string): string {
  if (readableLabel(profile.name)) return profile.name.trim();
  const claims = parseJwtPayload(accessToken);
  const handle = [
    profile.preferred_username,
    claims.preferred_username,
    profile["cognito:username"],
    claims.username,
  ].find(readableLabel);
  if (handle) return `@${handle.trim()}`;
  const email = profile.email;
  if (typeof email === "string" && email.includes("@")) return email.split("@")[0];
  return "Account";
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

function publishUser(ready = useCatalogAuth.getState().ready): void {
  const activeUser = currentUser && !currentUser.expired ? currentUser : null;
  const sub = activeUser?.profile.sub ?? null;
  const isAdmin = hasVoltafloraAdminRole(activeUser?.access_token);
  const previous = useCatalogAuth.getState();
  if (previous.sub !== sub || previous.isAdmin !== isAdmin) queryClient.clear();
  useCatalogAuth.setState({
    ready,
    configured: hasCognitoAuth(),
    authenticated: activeUser !== null,
    isAdmin,
    sub,
    accountLabel: activeUser
      ? resolveAccountLabel(activeUser.profile, activeUser.access_token)
      : null,
    email: resolveEmail(activeUser),
  });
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
      publishUser();
    });
    manager.events.addUserUnloaded(() => {
      currentUser = null;
      publishUser();
    });
    manager.events.addSilentRenewError(() => {
      currentUser = null;
      publishUser();
    });
  }
  return manager;
}

export function resetCatalogAuthForTests(): void {
  manager = undefined;
  currentUser = null;
  initPromise = null;
  publishUser(!hasCognitoAuth());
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
    publishUser(true);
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
      publishUser(true);
    }
  })();
  return initPromise;
}

export async function readAccessToken(): Promise<string | null> {
  if (!hasCognitoAuth()) return null;
  if (!useCatalogAuth.getState().ready) await initCatalogAuth();
  if (!currentUser) return null;
  if (currentUser.expired) {
    currentUser = await getUserManager()
      .signinSilent()
      .catch(() => null);
    publishUser();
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
  publishUser();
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
