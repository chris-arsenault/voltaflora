import { queryClient } from "../catalog/queryClient";
import { catalogDocument } from "../catalog/client";
import { isOidcCallbackUrl } from "../catalog/auth";
import type { ShareDocumentKind } from "../documents/documentKinds";
import type { EffectTarget } from "../library/effectRack";
import { closeMarket, isSlottedKind, openLoadSlotModal } from "../seedbank/marketStore";
import { loadDocumentLossless } from "../storage/studioSessionBridge";
import {
  openOrCreateTutorialWorkspace,
  resolveTutorialWorkspaceKey,
} from "../storage/tutorialWorkspace";
import { toast } from "./dom";

function clearOpenQueryParams(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("open")) return;
  url.searchParams.delete("open");
  url.searchParams.delete("part");
  // Links made before parts had names carried a hash here. They open the whole item.
  url.searchParams.delete("component");
  url.searchParams.delete("target");
  const next = url.pathname + (url.search ? url.search : "") + url.hash;
  window.history.replaceState(null, "", next);
}

interface CatalogOpenReq {
  slug: string;
  part?: string;
  targetKind?: string;
  fxTarget?: EffectTarget | null;
  padIndex?: number | null;
  instrumentIndex?: number | null;
  clearQueryOpen?: boolean;
  closeDrawerOnCommit?: boolean;
}

function resolveDocTitle(doc: Record<string, unknown>, fallback: string): string {
  return typeof doc.name === "string" && doc.name.trim() ? doc.name.trim() : fallback;
}

export async function openCatalogRequestInStudio(req: CatalogOpenReq): Promise<void> {
  try {
    toast("Loading " + req.slug + "…");
    const doc = await queryClient.fetchQuery(catalogDocument(req.slug, { part: req.part }));
    const kind = (req.targetKind ?? doc.kind ?? "project") as ShareDocumentKind;
    if (isSlottedKind(kind)) {
      openLoadSlotModal({
        kind,
        title: resolveDocTitle(doc, req.slug),
        doc,
        suggestedInstrumentIndex: req.instrumentIndex,
        suggestedPadIndex: req.padIndex,
        suggestedFxTarget: req.fxTarget,
        closeDrawerOnCommit: req.closeDrawerOnCommit,
      });
      return;
    }
    if (req.closeDrawerOnCommit) closeMarket();
    await loadDocumentLossless(doc, {
      targetKind: kind,
      fxTarget: req.fxTarget,
      padIndex: req.padIndex,
      instrumentIndex: req.instrumentIndex,
      initialPinTag: kind === "project" ? "From Seedbank" : undefined,
    });
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not open catalog item.");
  } finally {
    if (req.clearQueryOpen) clearOpenQueryParams();
  }
}

function paramStr(params: URLSearchParams, key: string): string | undefined {
  return params.get(key)?.trim() || undefined;
}

export async function openCatalogParamFromLocation(): Promise<void> {
  if (isOidcCallbackUrl()) return;
  const params = new URLSearchParams(window.location.search);
  const openSlug = paramStr(params, "open");
  const part = paramStr(params, "part");
  const targetKind = paramStr(params, "target");
  const workspace = resolveTutorialWorkspaceKey({
    workspace: params.get("workspace"),
    path: params.get("path"),
    lesson: params.get("lesson"),
  });
  if (workspace) {
    try {
      await openOrCreateTutorialWorkspace({
        workspace,
        seedSlug: openSlug,
        part,
        targetKind,
      });
    } finally {
      if (openSlug) clearOpenQueryParams();
    }
    return;
  }
  if (!openSlug) return;
  await openCatalogRequestInStudio({
    slug: openSlug,
    part,
    targetKind,
    clearQueryOpen: true,
  });
}

export function installShareHashRouter(): void {
  void openCatalogParamFromLocation();
}
