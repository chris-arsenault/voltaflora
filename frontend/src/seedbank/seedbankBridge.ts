import { useSyncExternalStore } from "react";
import { preconnect } from "react-dom";
import { initCatalogAuth, isOidcCallbackUrl } from "../catalog/auth";
import {
  defaultCatalogQuery,
  prefetchCatalogItems,
  readCatalogQueryFromLocation,
} from "../catalog/browse";
import { getCatalogConfig } from "../catalog/config";
import { listCatalogTags } from "../catalog/taxonomyClient";
import type { ShareDocumentKind } from "../documents/documentKinds";
import type { EffectTarget } from "../library/effectRack";

export type MarketSurface = "studio" | "drawer" | "full";
export type DrawerTab = "studio" | "seedbank";
export type StudioUtilityModal = "none" | "pin" | "import";
export type SlottedDocumentKind = "patch" | "fx" | "notes";

export function isSlottedKind(kind: string): kind is SlottedDocumentKind {
  return kind === "patch" || kind === "fx" || kind === "notes";
}

export interface PendingSlotLoad {
  kind: SlottedDocumentKind;
  title: string;
  doc: Record<string, unknown>;
  suggestedInstrumentIndex?: number | null;
  suggestedPadIndex?: number | null;
  suggestedFxTarget?: EffectTarget | null;
  closeDrawerOnCommit?: boolean;
}

export interface DrawerTargetContext {
  kind?: ShareDocumentKind;
  label?: string;
  fxTarget?: EffectTarget | null;
  slot?: number | null;
  padIndex?: number | null;
  instrumentIndex?: number | null;
  tab?: DrawerTab;
}

export interface StudioOpenRequest {
  slug: string;
  componentSha256?: string;
  targetKind?: string;
  fxTarget?: EffectTarget | null;
  padIndex?: number | null;
  instrumentIndex?: number | null;
}

export interface MarketBridgeState {
  surface: MarketSurface;
  drawerTab: DrawerTab;
  activeModal: StudioUtilityModal;
  pendingLoad: PendingSlotLoad | null;
  studioBooted: boolean;
  drawerTarget: DrawerTargetContext | null;
  targetVersion: number;
}

const listeners = new Set<() => void>();
let marketMounted = false;
let state: MarketBridgeState = {
  surface: "studio",
  drawerTab: "seedbank",
  activeModal: "none",
  pendingLoad: null,
  studioBooted: false,
  drawerTarget: null,
  targetVersion: 0,
};

function emit(): void {
  for (const fn of listeners) fn();
}

function setState(patch: Partial<MarketBridgeState>): void {
  state = { ...state, ...patch };
  emit();
}

export function isMarketPath(pathname = window.location.pathname): boolean {
  return (
    pathname === "/seedbank" || pathname.startsWith("/seedbank/") || pathname.startsWith("/items/")
  );
}

export function readMarketRouteSlug(pathname = window.location.pathname): string | null {
  for (const prefix of ["/seedbank/items/", "/items/"]) {
    if (pathname.startsWith(prefix)) {
      let slug = decodeURIComponent(pathname.slice(prefix.length));
      while (slug.endsWith("/")) slug = slug.slice(0, -1);
      return slug || null;
    }
  }
  return null;
}

export function marketRootPath(): string {
  return "/seedbank";
}

export function marketItemPath(slug: string): string {
  return `/seedbank/items/${encodeURIComponent(slug)}`;
}

export async function ensureStudioBooted(): Promise<void> {
  if (state.studioBooted) return;
  const mod = await import("../editor/bootStudio");
  await mod.bootStudioApp();
  setState({ studioBooted: true });
}

async function ensureMarketMounted(): Promise<void> {
  if (marketMounted) return;
  marketMounted = true;
  const mod = await import("./mountSeedbank");
  mod.mountMarketOverlay();
}

export function prepareSeedbankDrawer(): void {
  if (state.surface !== "studio") return;
  void import("./mountSeedbank").catch(() => undefined);
  prefetchCatalogItems(defaultCatalogQuery());
  void listCatalogTags().catch(() => undefined);
}

export function openMarketDrawer(target?: DrawerTargetContext): void {
  if (state.surface === "studio" && target?.tab === "seedbank") {
    prefetchCatalogItems({ ...defaultCatalogQuery(), kind: target.kind ?? "all" });
  }
  setState({
    surface: "drawer",
    drawerTab: target?.tab ?? state.drawerTab,
    drawerTarget: target ?? null,
    targetVersion: state.targetVersion + 1,
  });
  void ensureMarketMounted();
}

export function setDrawerTab(tab: DrawerTab): void {
  setState({ drawerTab: tab });
}

export function openPinVersionModal(): void {
  setState({ activeModal: "pin" });
  void ensureMarketMounted();
}

export function openImportSheet(): void {
  setState({ activeModal: "import" });
  void ensureMarketMounted();
}

export function closeStudioModal(): void {
  setState({ activeModal: "none" });
}

export function openLoadSlotModal(pendingLoad: PendingSlotLoad): void {
  setState({ pendingLoad });
  void ensureMarketMounted();
}

export function closeLoadSlotModal(): void {
  setState({ pendingLoad: null });
}

export function toggleMarketDrawer(tab?: DrawerTab): void {
  if (state.surface === "drawer" && (!tab || state.drawerTab === tab)) {
    setState({ surface: "studio", drawerTarget: null });
    return;
  }
  openMarketDrawer(tab ? { tab } : undefined);
}

export function openMarketFull(slug?: string): void {
  const nextPath = slug ? marketItemPath(slug) : marketRootPath();
  if (window.location.pathname !== nextPath) {
    window.history.pushState(null, "", nextPath);
  }
  setState({ surface: "full", drawerTarget: null });
  void ensureMarketMounted();
}

export function closeMarket(): void {
  if (isMarketPath()) {
    window.history.pushState(null, "", "/");
  }
  setState({ surface: "studio", drawerTarget: null });
  void ensureStudioBooted();
}

function resolveOpenRequest(req: StudioOpenRequest): StudioOpenRequest {
  const target = state.drawerTarget;
  return {
    ...req,
    fxTarget: req.fxTarget ?? target?.fxTarget ?? null,
    padIndex: req.padIndex ?? target?.padIndex ?? null,
    instrumentIndex: req.instrumentIndex ?? target?.instrumentIndex ?? null,
  };
}

export async function openItemInStudio(req: StudioOpenRequest): Promise<void> {
  const payload = resolveOpenRequest(req);
  const fromFull = state.surface === "full" || isMarketPath();
  if (fromFull) {
    if (isMarketPath()) window.history.pushState(null, "", "/");
    setState({ surface: "studio", drawerTarget: null });
  }
  await ensureStudioBooted();
  const shareMod = await import("../editor/shareLink");
  await shareMod.openCatalogRequestInStudio({
    ...payload,
    closeDrawerOnCommit: state.surface === "drawer",
  });
}

export async function readLiveStudioDocument(
  kind: ShareDocumentKind
): Promise<{ title: string; doc: Record<string, unknown> } | null> {
  if (!state.studioBooted) return null;
  const [{ studioState }, { documentOf }, { clampActiveInstrument }, { defaultEffectTarget }] =
    await Promise.all([
      import("../editor/state"),
      import("../documents/documents"),
      import("../editor/selection"),
      import("../library/effectRack"),
    ]);
  const slot = clampActiveInstrument();
  const fxTarget = kind === "fx" ? defaultEffectTarget(studioState.g, studioState.focusPad) : null;
  const doc = documentOf(
    studioState.g,
    kind,
    undefined,
    studioState.alternate,
    studioState.bank,
    slot,
    fxTarget
  ) as Record<string, unknown>;
  const title = typeof doc.name === "string" && doc.name.trim() ? doc.name : "Untitled";
  return { title, doc };
}

export function subscribeMarketBridge(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getMarketBridgeState(): MarketBridgeState {
  return state;
}

export function useMarketBridge(): MarketBridgeState {
  return useSyncExternalStore(subscribeMarketBridge, getMarketBridgeState, getMarketBridgeState);
}

export async function initUnifiedApp(): Promise<void> {
  const { apiBaseUrl } = getCatalogConfig();
  if (apiBaseUrl) preconnect(apiBaseUrl, { crossOrigin: "anonymous" });
  window.addEventListener("popstate", () => {
    if (isMarketPath()) {
      setState({ surface: "full", drawerTarget: null });
      void ensureMarketMounted();
    } else if (state.surface === "full") {
      setState({ surface: "studio", drawerTarget: null });
      void ensureStudioBooted();
    }
  });

  if (isOidcCallbackUrl()) {
    await initCatalogAuth().catch(() => undefined);
  }

  if (isMarketPath()) {
    await initCatalogAuth().catch(() => undefined);
    if (!readMarketRouteSlug()) prefetchCatalogItems(readCatalogQueryFromLocation());
    void listCatalogTags().catch(() => undefined);
    setState({ surface: "full" });
    await ensureMarketMounted();
    return;
  }

  await ensureStudioBooted();
  // Warm the first page once, after Studio has loaded. Leave the UI and
  // taxonomy downloads until the user approaches Seedbank.
  if (state.surface === "studio" && !window.location.search) {
    prefetchCatalogItems(defaultCatalogQuery());
  }
}
