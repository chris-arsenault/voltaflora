import type { ModuleNode, Patch, Session } from "../engine/model";
import { confirmLoad } from "../components/loadConfirm";
import {
  fetchCatalogItemDocument,
  fetchSubComponentDocument,
  saveCatalogItem,
} from "../catalog/client";
import { getCatalogAuthSnapshot, isOidcCallbackUrl, startSignIn } from "../catalog/auth";
import { buildMarketplaceItemUrl, hasCatalogApi } from "../catalog/config";
import { documentToAgentText, encodeGzippedAgentText, gzipText } from "../documents/agentGzip";
import type { DocumentKind } from "../documents/documentKinds";
import {
  documentOf,
  extractEffectsFromDocument,
  labels,
  partOf,
  prepare,
} from "../documents/documents";
import { defaultEffectTarget, type EffectTarget } from "../library/effectRack";
import { loadTarget } from "../views/fileDesk";
import { safe } from "../views/studio";
import { modal, toast } from "./dom";
import { loadDocument } from "./files";
import { clampActiveInstrument } from "./selection";
import { instrumentAt } from "../library/multiInstrument";
import { studioState } from "./state";

const BUILTIN_NODES = new Set([
  "kit",
  "strips",
  "summer",
  "sendin",
  "sendout",
  "instout",
  "fxin",
  "fxout",
]);

function plural(n: number, unit: string): string {
  return n + " " + unit + (n === 1 ? "" : "s");
}

function summarizeTarget(session: Session, kind: string): string {
  if (kind === "kit") return plural(session.kit.pads.length, "pad");
  if (kind === "fx") {
    const userModules = session.nodes.filter((n: ModuleNode) => !BUILTIN_NODES.has(n.t)).length;
    return plural(userModules, "module");
  }
  if (kind === "patch") {
    const userModules = session.nodes.filter((n: ModuleNode) => !BUILTIN_NODES.has(n.t)).length;
    return plural(userModules, "module") + " · " + plural(session.settings.voices, "voice");
  }
  const events =
    kind === "drums"
      ? plural(session.drums.length, "lane")
      : plural(session.notes[0].length, "note");
  return events + " · " + plural(session.bars, "bar") + " · " + session.meter.join("/");
}

function availableTargets(doc: Record<string, unknown>): string[] {
  if (doc.kind === "project") {
    const hasFx = extractEffectsFromDocument(doc).length > 0;
    return Object.keys(labels).filter((k) => {
      if (k === "kit") return Boolean(doc.kit);
      if (k === "fx") return hasFx;
      return true;
    });
  }
  if (doc.kind === "kit") {
    return extractEffectsFromDocument(doc).length > 0 ? ["kit", "fx"] : ["kit"];
  }
  if (doc.kind === "sketch") return ["sketch", "notes", "drums"];
  return [doc.kind as string];
}

function lacksGeneratorGate(next: Session): boolean {
  if (next.clip || next.generator?.gate || next.generator?.event) return false;
  const list = next.generators as Array<Record<string, unknown>> | undefined;
  return !list?.some((v) => Boolean(v?.gate || v?.event));
}

function extraImportNotes(
  current: Session,
  next: Session,
  part: Record<string, unknown>,
  target: string
): string[] {
  const extra: string[] = [];
  if (target === "notes" || target === "drums") {
    const meter = part.meter as number[] | undefined;
    if (meter && meter.join("/") !== current.meter.join("/")) {
      extra.push(
        "The link uses " +
          meter.join("/") +
          ". This row will play in " +
          current.meter.join("/") +
          "."
      );
    }
    if (current.bars !== next.bars) {
      extra.push("The sequence will extend to " + next.bars + " bars.");
    }
  }
  if (target === "project" && lacksGeneratorGate(next)) {
    extra.push("The generator has no gate source. Switch to Clip to hear the notes.");
  }
  return extra;
}

function clearOpenQueryParams(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("open")) return;
  url.searchParams.delete("open");
  url.searchParams.delete("component");
  url.searchParams.delete("target");
  const next = url.pathname + (url.search ? url.search : "") + url.hash;
  window.history.replaceState(null, "", next);
}

export function stageSharedDocument(
  doc: Record<string, unknown>,
  options?: {
    initialTarget?: string;
    clearQueryOpen?: boolean;
    fxTargetOverride?: EffectTarget | null;
  }
): void {
  const existing = document.querySelector<HTMLDialogElement>(".loadConfirm[open]");
  if (existing) existing.close();

  const kinds = availableTargets(doc);
  const current = studioState.g;
  const alternate = studioState.alternate as Patch | null;
  const bank = studioState.bank;
  const activeSlot = clampActiveInstrument();
  const fxTarget = options?.fxTargetOverride ?? defaultEffectTarget(current, studioState.focusPad);

  function stage(target: string) {
    const slot = target === "patch" || target === "notes" ? activeSlot : null;
    const fxDest = target === "fx" ? fxTarget : null;
    const part = partOf(doc, target, slot ?? 0) as Record<string, unknown>;
    const pending = prepare(current, part, alternate, bank, null, slot, fxDest);
    const where = loadTarget(current, target, null, bank, slot ?? 0, fxDest);
    const extra = extraImportNotes(current, pending.g, part, target);
    const prefix = doc.kind === target ? "" : "From " + (doc.name as string) + " · ";
    let targetGraph = pending.g;
    if (target === "fx") targetGraph = part.fx as Session;
    else if (slot !== null) targetGraph = instrumentAt(pending.g, slot);
    return {
      ...where,
      kind: labels[target],
      name: part.name as string,
      meta: prefix + summarizeTarget(targetGraph, target),
      description: [where.description, ...extra].join(" "),
      apply: () => loadDocument(pending, target),
    };
  }

  const requested = options?.initialTarget;
  const initialTarget = requested && kinds.includes(requested) ? requested : (doc.kind as string);
  confirmLoad(
    stage(initialTarget),
    kinds.map((k) => ({ label: labels[k], stage: () => stage(k) }))
  );
  const confirmDialog = document.querySelector<HTMLDialogElement>(".loadConfirm[open]");
  confirmDialog?.addEventListener(
    "close",
    () => {
      if (options?.clearQueryOpen) clearOpenQueryParams();
    },
    { once: true }
  );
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
    return `<button type="button" class="primary" id="sharePublishBtn">Publish &amp; copy Marketplace link</button>`;
  }
  if (configured) {
    return `<button type="button" class="primary" id="shareSignInBtn">Sign in to share via Marketplace link</button>`;
  }
  return `<p class="fileWarn">Sign-in is not configured in this environment. Use offline gzipped agent text below.</p>`;
}

function shareDialogMarkup(defaultTitle: string, canPublish: boolean, configured: boolean): string {
  const marketAction = marketActionMarkup(canPublish, configured);
  return `
    <div class="cloudSaveCard">
      <div class="cloudSaveHead"><strong>Share via Marketplace Link</strong></div>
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
        <label>Category<input id="shareCategory" maxlength="48" value="General"></label>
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

export async function shareCurrentProject(): Promise<void> {
  const auth = getCatalogAuthSnapshot();
  const canPublish = hasCatalogApi() && auth.authenticated;
  const defaultTitle = studioState.g.projectName || studioState.g.name || "Untitled";
  modal("Share", shareDialogMarkup(defaultTitle, canPublish, auth.configured));

  const kindEl = document.querySelector<HTMLSelectElement>("#shareKind")!;
  const titleEl = document.querySelector<HTMLInputElement>("#shareTitle")!;
  const catEl = document.querySelector<HTMLInputElement>("#shareCategory")!;
  const sumEl = document.querySelector<HTMLInputElement>("#shareSummary")!;
  const statusEl = document.querySelector<HTMLElement>("#shareStatus")!;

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
        setStatus("Publishing to Marketplace…");
        const kind = kindEl.value as DocumentKind;
        const doc = snapshotStudioDoc(kind, titleEl.value);
        const created = await saveCatalogItem({
          title: titleEl.value.trim() || String(doc.name || "Untitled"),
          summary: sumEl.value.trim(),
          category: catEl.value.trim() || "General",
          visibility: "public",
          tags: [],
          doc,
        });
        const url = buildMarketplaceItemUrl(created.item.slug);
        await navigator.clipboard.writeText(url).catch(() => undefined);
        setStatus("Published & link copied: " + url);
        toast("Marketplace link copied");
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
  clearQueryOpen?: boolean;
}): Promise<void> {
  try {
    toast("Loading " + req.slug + "…");
    const doc = req.componentSha256
      ? await fetchSubComponentDocument(req.componentSha256)
      : await fetchCatalogItemDocument(req.slug);
    stageSharedDocument(doc, {
      initialTarget: req.targetKind,
      clearQueryOpen: req.clearQueryOpen,
      fxTargetOverride: req.fxTarget,
    });
  } catch (error) {
    if (req.clearQueryOpen) clearOpenQueryParams();
    toast(error instanceof Error ? error.message : "Could not open catalog item.");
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
