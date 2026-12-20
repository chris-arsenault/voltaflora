import type { Patch } from "../engine/model";
import {
  fetchCatalogItemDocument,
  fetchSubComponentDocument,
  listCatalogCategories,
  saveCatalogItem,
} from "../catalog/client";
import { getCatalogAuthSnapshot, isOidcCallbackUrl, startSignIn } from "../catalog/auth";
import { buildMarketplaceItemUrl, hasCatalogApi } from "../catalog/config";
import { documentToAgentText, encodeGzippedAgentText, gzipText } from "../documents/agentGzip";
import type { DocumentKind, ShareDocumentKind } from "../documents/documentKinds";
import { documentOf } from "../documents/documents";
import { defaultEffectTarget, type EffectTarget } from "../library/effectRack";
import { loadDocumentLossless } from "../storage/studioSessionBridge";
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

function shareDialogMarkup(defaultTitle: string, canPublish: boolean, configured: boolean): string {
  const marketAction = marketActionMarkup(canPublish, configured);
  return `
    <div class="cloudSaveCard">
      <div class="cloudSaveHead"><strong>Share via Seedbank Link</strong></div>
      <div class="cloudSaveGrid">
        <label>What to share
          <select id="shareKind">
            <option value="project">Full Project</option>
            <option value="patch">Current Patch</option>
            <option value="fx">Effect Rack</option>
            <option value="kit">Drum Kit</option>
            <option value="sketch">Sequence</option>
            <option value="notes">Notes</option>
            <option value="drums">Drums</option>
          </select>
        </label>
        <label>Title<input id="shareTitle" maxlength="96" value="${safe(defaultTitle)}"></label>
        <label>Category<select id="shareCategory"><option value="">Loading…</option></select></label>
      </div>
      <label class="cloudSummaryField">Summary (optional)
        <input id="shareSummary" maxlength="240" placeholder="Musical notes, macro tips, or inspiration…">
      </label>
      <div class="fileActions">${marketAction}</div>
      <div id="shareStatus" class="fileStatus" role="status"></div>
    </div>
    <div class="cloudSaveCard">
      <div class="cloudSaveHead"><strong>Send Offline Without Signing In</strong></div>
      <p class="fileWarn">Copy or download compact gzipped agent text to paste into chat, email, or text messages.</p>
      <div class="fileActions">
        <button type="button" id="shareCopyGzBtn">Copy gzipped agent text</button>
        <button type="button" id="shareDownloadGzBtn">Download .vf.gz</button>
      </div>
    </div>
  `;
}

function bindShareCategories(kindEl: HTMLSelectElement, catEl: HTMLSelectElement): void {
  const sync = async () => {
    if (!hasCatalogApi()) return;
    const requestedKind = kindEl.value as DocumentKind;
    try {
      const cats = await listCatalogCategories(requestedKind);
      if (!catEl.isConnected || kindEl.value !== requestedKind) return;
      catEl.innerHTML = cats
        .map((c) => `<option value="${safe(c.name)}">${safe(c.name)}</option>`)
        .join("");
    } catch {
      if (catEl.isConnected) catEl.innerHTML = `<option value="">Unavailable</option>`;
    }
  };
  void sync();
  kindEl.addEventListener("change", () => void sync());
}

export async function shareCurrentProject(): Promise<void> {
  const auth = getCatalogAuthSnapshot();
  const canPublish = hasCatalogApi() && auth.authenticated;
  const defaultTitle = studioState.g.projectName || studioState.g.name || "Untitled";
  modal("Share", shareDialogMarkup(defaultTitle, canPublish, auth.configured));

  const kindEl = document.querySelector<HTMLSelectElement>("#shareKind")!;
  const titleEl = document.querySelector<HTMLInputElement>("#shareTitle")!;
  const catEl = document.querySelector<HTMLSelectElement>("#shareCategory")!;
  const sumEl = document.querySelector<HTMLInputElement>("#shareSummary")!;
  const statusEl = document.querySelector<HTMLElement>("#shareStatus")!;
  bindShareCategories(kindEl, catEl);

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
        setStatus("Publishing to Seedbank…");
        const kind = kindEl.value as DocumentKind;
        const doc = snapshotStudioDoc(kind, titleEl.value);
        const created = await saveCatalogItem({
          title: titleEl.value.trim() || String(doc.name || "Untitled"),
          summary: sumEl.value.trim(),
          category: catEl.value.trim(),
          visibility: "public",
          tags: [],
          doc,
        });
        const url = buildMarketplaceItemUrl(created.item.slug);
        await navigator.clipboard.writeText(url).catch(() => undefined);
        setStatus("Published & link copied: " + url);
        toast("Seedbank link copied");
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not publish.", true);
      }
    });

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

export async function openCatalogRequestInStudio(req: {
  slug: string;
  componentSha256?: string;
  targetKind?: string;
  fxTarget?: EffectTarget | null;
  padIndex?: number | null;
  instrumentIndex?: number | null;
  clearQueryOpen?: boolean;
}): Promise<void> {
  try {
    toast("Loading " + req.slug + "…");
    const doc = req.componentSha256
      ? await fetchSubComponentDocument(req.componentSha256)
      : await fetchCatalogItemDocument(req.slug);
    const kind = (req.targetKind ?? doc.kind ?? "project") as ShareDocumentKind;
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

export async function openCatalogParamFromLocation(): Promise<void> {
  if (isOidcCallbackUrl()) return;
  const params = new URLSearchParams(window.location.search);
  const openSlug = params.get("open")?.trim();
  if (!openSlug) return;
  await openCatalogRequestInStudio({
    slug: openSlug,
    componentSha256: params.get("component")?.trim() || undefined,
    targetKind: params.get("target")?.trim() || undefined,
    clearQueryOpen: true,
  });
}

export function installShareHashRouter(): void {
  void openCatalogParamFromLocation();
}
