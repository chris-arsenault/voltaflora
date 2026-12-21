import type { CatalogQuery } from "../catalog/types";
import {
  defaultCatalogQuery,
  readCatalogQueryFromLocation,
  syncCatalogBrowseUrl,
  marketRootPath,
} from "./catalogRoute";
import { create } from "zustand";
import { initCatalogAuth, isOidcCallbackUrl } from "../catalog/auth";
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
  part?: string;
  targetKind?: string;
  fxTarget?: EffectTarget | null;
  padIndex?: number | null;
  instrumentIndex?: number | null;
}

export interface MarketState {
  surface: MarketSurface;
  drawerTab: DrawerTab;
  activeModal: StudioUtilityModal;
  pendingLoad: PendingSlotLoad | null;
  studioBooted: boolean;
  drawerTarget: DrawerTargetContext | null;
  query: CatalogQuery;
  activeSlug: string | null;
  /** My Studio item whose share view is open. */
  shareItemId: string | null;
}

let marketMounted = false;
export const useMarketStore = create<MarketState>(() => ({
  surface: "studio",
  drawerTab: "seedbank",
  activeModal: "none",
  pendingLoad: null,
  studioBooted: false,
  drawerTarget: null,
  query: defaultCatalogQuery(),
  activeSlug: null,
  shareItemId: null,
}));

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

export function marketItemPath(slug: string): string {
  return `/seedbank/items/${encodeURIComponent(slug)}`;
}

export async function ensureStudioBooted(): Promise<void> {
  if (useMarketStore.getState().studioBooted) return;
  const mod = await import("../editor/bootStudio");
  await mod.bootStudioApp();
  useMarketStore.setState({ studioBooted: true });
}

async function ensureMarketMounted(): Promise<void> {
  if (marketMounted) return;
  marketMounted = true;
  const mod = await import("./mountSeedbank");
  mod.mountMarketOverlay();
}

export function openMarketDrawer(target?: DrawerTargetContext): void {
  const { surface, query, activeSlug, drawerTab } = useMarketStore.getState();
  const filters = surface === "studio" ? defaultCatalogQuery() : query;
  useMarketStore.setState({
    surface: "drawer",
    drawerTab: target?.tab ?? drawerTab,
    drawerTarget: target ?? null,
    activeSlug: surface === "studio" || target?.kind ? null : activeSlug,
    query: target?.kind
      ? { ...filters, kind: target.kind, category: undefined, offset: 0 }
      : filters,
    shareItemId: null,
  });
  void ensureMarketMounted();
}

export function openShareView(itemId: string): void {
  openMarketDrawer({ tab: "studio" });
  useMarketStore.setState({ shareItemId: itemId });
}

export function closeShareView(): void {
  useMarketStore.setState({ shareItemId: null });
}

/** Opens the share view for the current project, leaving full-screen Seedbank if needed. */
export async function shareActiveProject(): Promise<void> {
  if (isMarketPath()) window.history.pushState(null, "", "/");
  await ensureStudioBooted();
  const session = await import("../storage/studioSessionBridge");
  await session.initStudioWorkspace();
  const project = await session.flushProjectAutosave();
  if (project) openShareView(project.id);
  else openMarketDrawer({ tab: "studio" });
}

export function setDrawerTab(tab: DrawerTab): void {
  useMarketStore.setState({ drawerTab: tab, shareItemId: null });
}

export function openPinVersionModal(): void {
  useMarketStore.setState({ activeModal: "pin" });
  void ensureMarketMounted();
}

export function openImportSheet(): void {
  useMarketStore.setState({ activeModal: "import" });
  void ensureMarketMounted();
}

export function closeStudioModal(): void {
  useMarketStore.setState({ activeModal: "none" });
}

export function openLoadSlotModal(pendingLoad: PendingSlotLoad): void {
  useMarketStore.setState({ pendingLoad });
  void ensureMarketMounted();
}

export function closeLoadSlotModal(): void {
  useMarketStore.setState({ pendingLoad: null });
}

export function toggleMarketDrawer(tab?: DrawerTab): void {
  const { surface, drawerTab } = useMarketStore.getState();
  if (surface === "drawer" && (!tab || drawerTab === tab)) {
    useMarketStore.setState({ surface: "studio", drawerTarget: null });
    return;
  }
  openMarketDrawer(tab ? { tab } : undefined);
}

export function openMarketFull(slug?: string): void {
  const nextPath = slug ? marketItemPath(slug) : marketRootPath();
  if (window.location.pathname !== nextPath) {
    window.history.pushState(null, "", nextPath);
  }
  useMarketStore.setState({ surface: "full", drawerTarget: null, activeSlug: slug ?? null });
  if (!slug) syncCatalogBrowseUrl(useMarketStore.getState().query);
  void ensureMarketMounted();
}

export function updateQuery(patch: Partial<CatalogQuery>) {
  const { query, surface, activeSlug } = useMarketStore.getState();
  const next = { ...query, ...patch };
  if (surface === "full") {
    const leavingOverview = !window.location.search && Boolean(next.q?.trim());
    syncCatalogBrowseUrl(next, Boolean(activeSlug) || next.kind !== query.kind || leavingOverview);
  }
  useMarketStore.setState({ query: next, activeSlug: null });
}

export function openSeedbankOverview() {
  updateQuery(defaultCatalogQuery());
}

export function toggleModule(slug: string) {
  const modules = new Set(useMarketStore.getState().query.modules);
  if (modules.has(slug)) modules.delete(slug);
  else modules.add(slug);
  updateQuery({ modules: [...modules], offset: 0 });
}

export function closeMarket(): void {
  if (isMarketPath()) {
    window.history.pushState(null, "", "/");
  }
  useMarketStore.setState({ surface: "studio", drawerTarget: null });
  void ensureStudioBooted();
}

function resolveOpenRequest(req: StudioOpenRequest): StudioOpenRequest {
  const target = useMarketStore.getState().drawerTarget;
  return {
    ...req,
    fxTarget: req.fxTarget ?? target?.fxTarget ?? null,
    padIndex: req.padIndex ?? target?.padIndex ?? null,
    instrumentIndex: req.instrumentIndex ?? target?.instrumentIndex ?? null,
  };
}

export async function openItemInStudio(req: StudioOpenRequest): Promise<void> {
  const payload = resolveOpenRequest(req);
  const fromFull = useMarketStore.getState().surface === "full" || isMarketPath();
  if (fromFull) {
    if (isMarketPath()) window.history.pushState(null, "", "/");
    useMarketStore.setState({ surface: "studio", drawerTarget: null });
  }
  await ensureStudioBooted();
  const shareMod = await import("../editor/shareLink");
  await shareMod.openCatalogRequestInStudio({
    ...payload,
    closeDrawerOnCommit: useMarketStore.getState().surface === "drawer",
  });
}

export async function readLiveStudioDocument(
  kind: ShareDocumentKind
): Promise<{ title: string; doc: Record<string, unknown> } | null> {
  if (!useMarketStore.getState().studioBooted) return null;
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

export async function initUnifiedApp(): Promise<void> {
  window.addEventListener("popstate", () => {
    if (isMarketPath()) {
      useMarketStore.setState({
        surface: "full",
        drawerTarget: null,
        activeSlug: readMarketRouteSlug(),
        query: readCatalogQueryFromLocation(),
      });
      void ensureMarketMounted();
    } else if (useMarketStore.getState().surface === "full") {
      useMarketStore.setState({ surface: "studio", drawerTarget: null });
      void ensureStudioBooted();
    }
  });

  if (isOidcCallbackUrl()) {
    await initCatalogAuth().catch(() => undefined);
  }

  if (isMarketPath()) {
    await initCatalogAuth().catch(() => undefined);
    useMarketStore.setState({
      surface: "full",
      activeSlug: readMarketRouteSlug(),
      query: readCatalogQueryFromLocation(),
    });
    await ensureMarketMounted();
    return;
  }

  await ensureStudioBooted();
}
