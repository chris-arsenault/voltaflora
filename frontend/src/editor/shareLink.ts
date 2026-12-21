import type { Patch } from "../engine/model";
import {
  fetchCatalogItemDocument,
  fetchSubComponentDocument,
  listCatalogCategories,
  saveCatalogItem,
} from "../catalog/client";
import { listCatalogTags } from "../catalog/taxonomyClient";
import type { CatalogCategory } from "../catalog/types";
import { getCatalogAuthSnapshot, isOidcCallbackUrl, startSignIn } from "../catalog/auth";
import { buildMarketplaceItemUrl, hasCatalogApi } from "../catalog/config";
import { documentToAgentText, encodeGzippedAgentText, gzipText } from "../documents/agentGzip";
import type { DocumentKind, ShareDocumentKind } from "../documents/documentKinds";
import { documentOf } from "../documents/documents";
import { defaultEffectTarget, type EffectTarget } from "../library/effectRack";
import { parseAuditionNotes } from "../library/listenDocument";
import { loadDocumentLossless } from "../storage/studioSessionBridge";
import { getStudioItem, getStudioStoreState } from "../storage/studioStore";
import {
  detachTutorialWorkspace,
  openOrCreateTutorialWorkspace,
  resolveTutorialWorkspaceKey,
} from "../storage/tutorialWorkspace";
import { closeMarket, isSlottedKind, openLoadSlotModal } from "../seedbank/seedbankBridge";
import { safe } from "../views/studio";
import { modal, toast } from "./dom";
import { clampActiveInstrument } from "./selection";
import { studioState } from "./state";

function clearOpenQueryParams(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("open")) return;
  url.searchParams.delete("open");
  url.searchParams.delete("component");
  url.searchParams.delete("target");
  const next = url.pathname + (url.search ? url.search : "") + url.hash;
  window.history.replaceState(null, "", next);
}

function snapshotStudioDoc(kind: DocumentKind, title: string): Record<string, unknown> {
  const slot = clampActiveInstrument();
  const fxTarget = kind === "fx" ? defaultEffectTarget(studioState.g, studioState.focusPad) : null;
  return documentOf(
    studioState.g,
    kind,
    title.trim() || undefined,
    studioState.alternate as Patch | null,
    studioState.bank,
    slot,
    fxTarget
  ) as Record<string, unknown>;
}

function downloadBlob(blob: Blob, filename: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function marketActionMarkup(canPublish: boolean, configured: boolean): string {
  if (canPublish) {
    return `<button type="button" class="primary" id="sharePublishBtn">Publish &amp; copy Seedbank link</button>`;
  }
  if (configured) {
    return `<button type="button" class="primary" id="shareSignInBtn">Sign in to share via Seedbank link</button>`;
  }
  return `<p class="fileWarn">Sign-in is not configured in this environment. Use offline gzipped agent text below.</p>`;
}

function retainTutorialMarkup(tutorialWorkspace?: string): string {
  if (!tutorialWorkspace) return "";
  return `<label class="cloudCheckField"><input type="checkbox" id="shareRetainTutorial"><span>Retain as Pathiel tutorial target (${safe(tutorialWorkspace)})</span></label>`;
}

function shareDialogMarkup(
  defaultTitle: string,
  canPublish: boolean,
  configured: boolean,
  tutorialWorkspace?: string
): string {
  const marketAction = marketActionMarkup(canPublish, configured);
  return `
    <div class="cloudSaveCard">
      <div class="cloudSaveHead"><strong>Share via Seedbank Link</strong></div>
      <div class="cloudSaveGrid">
        <label>What to share
          <select id="shareKind">
            <option value="project">Full Project</option><option value="patch">Current Patch</option>
            <option value="fx">Effect Rack</option><option value="kit">Drum Kit</option>
            <option value="sketch">Sequence</option><option value="notes">Notes</option><option value="drums">Drums</option>
          </select>
        </label>
        <label>Title<input id="shareTitle" maxlength="96" value="${safe(defaultTitle)}"></label>
        <label>Visibility
          <select id="shareVisibility">
            <option value="public">Shared (public Seedbank)</option><option value="private">Private (only me)</option>
          </select>
        </label>
      </div>
      <label class="cloudSummaryField">Category<select id="shareCategory"><option value="">Loading…</option></select><small id="shareCategoryHint" class="cloudHint"></small></label>
      <label class="cloudSummaryField">Summary (optional)<input id="shareSummary" maxlength="240" placeholder="Musical notes, macro tips, or inspiration…"></label>
      <label class="cloudSummaryField">Playing hint (optional)<input id="sharePlayHint" maxlength="120" placeholder="e.g. Hold a chord or sweep Filter Cutoff"></label>
      <div class="cloudSummaryField"><span>Tags (managed)</span><div id="shareTagsHost" class="cloudTagChips">Loading managed tags…</div></div>
      <label id="shareAuditionWrap" class="cloudSummaryField" hidden>1-bar audition notes (optional)<textarea id="shareAuditionNotes" class="cloudAuditionArea" rows="3" maxlength="2048" placeholder="Leave blank for the default 1-bar C minor scale, or write Play C4 at 0 for 2 lines…"></textarea></label>
      <label class="cloudCheckField"><input type="checkbox" id="shareIsTutorial"><span>Tutorial item (excluded from default Seedbank browse)</span></label>
      ${retainTutorialMarkup(tutorialWorkspace)}
      <div class="fileActions">${marketAction}</div>
      <div id="shareStatus" class="fileStatus" role="status"></div>
    </div>
    <div class="cloudSaveCard">
      <div class="cloudSaveHead"><strong>Send Offline Without Signing In</strong></div>
      <p class="fileWarn">Copy or download compact gzipped agent text to paste into chat, email, or text messages.</p>
      <div class="fileActions"><button type="button" id="shareCopyGzBtn">Copy gzipped agent text</button><button type="button" id="shareDownloadGzBtn">Download .vf.gz</button></div>
    </div>
  `;
}

function syncCategoryHint(catEl: HTMLSelectElement, hintEl: HTMLElement, cats: CatalogCategory[]) {
  const chosen = cats.find((c) => c.name === catEl.value);
  hintEl.textContent = chosen?.description ?? "";
}

function bindShareCategories(
  kindEl: HTMLSelectElement,
  catEl: HTMLSelectElement,
  hintEl: HTMLElement,
  auditionWrap: HTMLElement
): void {
  let loadedCats: CatalogCategory[] = [];
  const syncAuditionVis = () => {
    const k = kindEl.value;
    auditionWrap.hidden = k !== "patch" && k !== "fx";
  };
  const sync = async () => {
    syncAuditionVis();
    if (!hasCatalogApi()) return;
    const requestedKind = kindEl.value as DocumentKind;
    try {
      const cats = await listCatalogCategories(requestedKind);
      if (!catEl.isConnected || kindEl.value !== requestedKind) return;
      loadedCats = cats;
      catEl.innerHTML = cats
        .map((c) => `<option value="${safe(c.name)}">${safe(c.name)}</option>`)
        .join("");
      syncCategoryHint(catEl, hintEl, loadedCats);
    } catch {
      if (catEl.isConnected) catEl.innerHTML = `<option value="">Unavailable</option>`;
    }
  };
  void sync();
  kindEl.addEventListener("change", () => void sync());
  catEl.addEventListener("change", () => syncCategoryHint(catEl, hintEl, loadedCats));
}

async function bindShareTags(host: HTMLElement): Promise<void> {
  if (!hasCatalogApi()) {
    host.textContent = "";
    return;
  }
  try {
    const tags = await listCatalogTags();
    if (!host.isConnected) return;
    host.innerHTML = tags
      .map(
        (t) =>
          `<button type="button" class="cloudTagChip" data-tag="${safe(t.slug)}" aria-pressed="false" title="${safe(t.description || t.group)}">#${safe(t.label)}</button>`
      )
      .join("");
    host.addEventListener("click", (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-tag]");
      if (!btn) return;
      const on = btn.getAttribute("aria-pressed") === "true";
      if (!on && host.querySelectorAll('button[aria-pressed="true"]').length >= 12) return;
      btn.setAttribute("aria-pressed", String(!on));
    });
  } catch {
    if (host.isConnected) host.textContent = "Managed tags unavailable.";
  }
}

function readSelectedShareTags(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]'))
    .map((b) => b.dataset.tag ?? "")
    .filter(Boolean);
}

interface ShareFormEls {
  kindEl: HTMLSelectElement;
  titleEl: HTMLInputElement;
  visEl: HTMLSelectElement;
  catEl: HTMLSelectElement;
  sumEl: HTMLInputElement;
  hintEl: HTMLInputElement;
  tagsHost: HTMLElement;
  auditionEl: HTMLTextAreaElement;
  tutorialEl: HTMLInputElement;
  retainTutorialEl: HTMLInputElement | null;
  activeProjectId: string | null;
}

async function maybeDetachTutorialAfterShare(kind: DocumentKind, els: ShareFormEls): Promise<void> {
  if (kind !== "project" || !els.activeProjectId) return;
  if (els.retainTutorialEl && !els.retainTutorialEl.checked) {
    await detachTutorialWorkspace(els.activeProjectId, true);
  }
}

async function submitSharePublish(
  els: ShareFormEls,
  setStatus: (msg: string, isErr?: boolean) => void
): Promise<void> {
  const kind = els.kindEl.value as DocumentKind;
  const auditionNotes = kind === "patch" || kind === "fx" ? els.auditionEl.value.trim() : "";
  if (auditionNotes) parseAuditionNotes(auditionNotes, true);
  setStatus("Publishing to Seedbank…");
  const doc = snapshotStudioDoc(kind, els.titleEl.value);
  const visibility = els.visEl.value === "private" ? "private" : "public";
  const created = await saveCatalogItem({
    title: els.titleEl.value.trim() || String(doc.name || "Untitled"),
    summary: els.sumEl.value.trim(),
    category: els.catEl.value.trim(),
    playHint: els.hintEl.value.trim(),
    auditionNotes,
    visibility,
    isTutorial: els.tutorialEl.checked,
    tags: readSelectedShareTags(els.tagsHost),
    doc,
  });
  await maybeDetachTutorialAfterShare(kind, els);
  const url = buildMarketplaceItemUrl(created.item.slug);
  await navigator.clipboard.writeText(url).catch(() => undefined);
  setStatus(
    visibility === "public"
      ? "Published & link copied: " + url
      : `Saved "${created.item.title}" privately to your library.`
  );
  toast(visibility === "public" ? "Seedbank link copied" : "Saved privately");
}

function bindShareOfflineButtons(
  kindEl: HTMLSelectElement,
  titleEl: HTMLInputElement,
  setStatus: (msg: string, isErr?: boolean) => void
): void {
  document
    .querySelector<HTMLButtonElement>("#shareCopyGzBtn")
    ?.addEventListener("click", async () => {
      try {
        const doc = snapshotStudioDoc(kindEl.value as DocumentKind, titleEl.value);
        const packed = await encodeGzippedAgentText(documentToAgentText(doc));
        await navigator.clipboard.writeText(packed);
        setStatus("Copied gzipped agent text (" + packed.length + " chars).");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not copy gzipped text.", true);
      }
    });

  document
    .querySelector<HTMLButtonElement>("#shareDownloadGzBtn")
    ?.addEventListener("click", async () => {
      try {
        const kind = kindEl.value as DocumentKind;
        const doc = snapshotStudioDoc(kind, titleEl.value);
        const gz = await gzipText(documentToAgentText(doc));
        const safeName = (titleEl.value.trim() || "Voltaflora").replace(/[^\w.-]+/g, "_");
        downloadBlob(
          new Blob([gz as BlobPart], { type: "application/gzip" }),
          `${safeName}.${kind}.vf.gz`
        );
        setStatus("Downloaded gzipped agent text.");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not download file.", true);
      }
    });
}

export async function shareCurrentProject(): Promise<void> {
  const auth = getCatalogAuthSnapshot();
  const canPublish = hasCatalogApi() && auth.authenticated;
  const defaultTitle = studioState.g.projectName || studioState.g.name || "Untitled";
  const activeProject = getStudioItem(getStudioStoreState().activeProjectId);
  modal(
    "Share",
    shareDialogMarkup(defaultTitle, canPublish, auth.configured, activeProject?.tutorialWorkspace)
  );

  const els: ShareFormEls = {
    kindEl: document.querySelector<HTMLSelectElement>("#shareKind")!,
    titleEl: document.querySelector<HTMLInputElement>("#shareTitle")!,
    visEl: document.querySelector<HTMLSelectElement>("#shareVisibility")!,
    catEl: document.querySelector<HTMLSelectElement>("#shareCategory")!,
    sumEl: document.querySelector<HTMLInputElement>("#shareSummary")!,
    hintEl: document.querySelector<HTMLInputElement>("#sharePlayHint")!,
    tagsHost: document.querySelector<HTMLElement>("#shareTagsHost")!,
    auditionEl: document.querySelector<HTMLTextAreaElement>("#shareAuditionNotes")!,
    tutorialEl: document.querySelector<HTMLInputElement>("#shareIsTutorial")!,
    retainTutorialEl: document.querySelector<HTMLInputElement>("#shareRetainTutorial"),
    activeProjectId: activeProject?.id ?? null,
  };
  const catHintEl = document.querySelector<HTMLElement>("#shareCategoryHint")!;
  const auditionWrap = document.querySelector<HTMLElement>("#shareAuditionWrap")!;
  const statusEl = document.querySelector<HTMLElement>("#shareStatus")!;
  bindShareCategories(els.kindEl, els.catEl, catHintEl, auditionWrap);
  void bindShareTags(els.tagsHost);

  const setStatus = (msg: string, isErr = false) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle("error", isErr);
  };

  document.querySelector<HTMLButtonElement>("#shareSignInBtn")?.addEventListener("click", () => {
    void startSignIn();
  });
  document
    .querySelector<HTMLButtonElement>("#sharePublishBtn")
    ?.addEventListener("click", async () => {
      try {
        await submitSharePublish(els, setStatus);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not publish.", true);
      }
    });
  bindShareOfflineButtons(els.kindEl, els.titleEl, setStatus);
}

interface CatalogOpenReq {
  slug: string;
  componentSha256?: string;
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
    const doc = req.componentSha256
      ? await fetchSubComponentDocument(req.componentSha256)
      : await fetchCatalogItemDocument(req.slug);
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
  const componentSha256 = paramStr(params, "component");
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
        componentSha256,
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
    componentSha256,
    targetKind,
    clearQueryOpen: true,
  });
}

export function installShareHashRouter(): void {
  void openCatalogParamFromLocation();
}
