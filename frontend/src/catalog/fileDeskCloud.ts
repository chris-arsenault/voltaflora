import type { Session } from "../engine/model";
import { labels, nameOf } from "../documents/documents";
import type { ShareDocumentKind } from "../documents/documentKinds";
import {
  formatEffectTarget,
  SEND_BUSES,
  serializeEffectTarget,
  type EffectTarget,
} from "../library/effectRack";
import type { Sound } from "../library/soundSearch";
import { safe } from "../views/studio";
import { getCatalogAuthSnapshot, startSignIn } from "./auth";
import {
  deleteCatalogItem,
  fetchCatalogItemDocument,
  listCatalogCategories,
  listCatalogItems,
  saveCatalogItem,
  setCatalogItemStar,
  updateCatalogItem,
} from "./client";
import { buildMarketplaceItemUrl, hasCatalogApi, hasCognitoAuth } from "./config";
import { listCatalogTags } from "./taxonomyClient";
import type { CatalogItemSummary } from "./types";

export interface DeskEntry extends Sound {
  pick: () => void;
}

export function buildFxTargetSelectHtml(current: EffectTarget): string {
  const curVal = serializeEffectTarget(current);
  const items: Array<[string, string]> = [
    ...SEND_BUSES.map((b): [string, string] => [b, "Send " + b]),
    ["kitBus", "Kit bus"],
  ];
  const opts = items
    .map(
      ([val, label]) =>
        `<option value="${val}" ${val === curVal ? "selected" : ""}>${safe(label)}</option>`
    )
    .join("");
  return `<select id="fileFxTarget" aria-label="Effect destination">${opts}</select>`;
}

export function loadTargetForFx(g: Session, fxTarget: EffectTarget) {
  const dest = formatEffectTarget(fxTarget);
  return {
    destination: dest,
    replaces: nameOf(g, "fx", fxTarget),
    description:
      "Effect rack modules, cables, modulation and automation. Replaces only " + dest + ".",
    action: "Load into " + dest,
    accent: fxTarget.kind === "kitBus" ? "drum" : "main",
  };
}

const visibilityLabels = { public: "Shared", link: "Link only", private: "Private" };

function pushOwnerBadge(parts: string[], item: CatalogItemSummary): void {
  if (item.isOwner) parts.push(visibilityLabels[item.visibility]);
  else if (!item.isOfficial) parts.push("@" + item.authorHandle);
}

function summarizeCloudMeta(item: CatalogItemSummary): string {
  const parts: string[] = [];
  pushOwnerBadge(parts, item);
  if (item.moduleCount > 0) parts.push(item.moduleCount + " mod");
  if (item.voiceCount > 1) parts.push(item.voiceCount + "v");
  if (item.bpm > 0) parts.push(Math.round(item.bpm) + " BPM");
  return parts.join(" · ") || item.playHint;
}

function resolveEntryGroup(item: CatalogItemSummary): string {
  if (item.isOwner) return "My Cloud";
  if (item.isOfficial) return item.category || "Official";
  return "Community";
}

export async function fetchCloudEntriesForKind(
  kind: ShareDocumentKind,
  onReview: (doc: Record<string, unknown>, title?: string) => void,
  onError: (msg: string) => void
): Promise<{ entries: DeskEntry[]; owned: CatalogItemSummary[] }> {
  if (!hasCatalogApi()) return { entries: [], owned: [] };
  // Browsing folds variations into their original, so a person's own items are
  // listed separately.
  const [res, mine] = await Promise.all([
    listCatalogItems({ kind, limit: 100, sort: "featured" }),
    getCatalogAuthSnapshot().authenticated
      ? listCatalogItems({ kind, limit: 100, scope: "mine" })
      : null,
  ]);
  const owned = mine?.items ?? [];
  const entries: DeskEntry[] = res.items.map((item) => ({
    id: item.slug,
    cloudItemId: item.id,
    cloudStarred: item.starred,
    group: resolveEntryGroup(item),
    name: item.title,
    desc: item.summary || `${labels[item.kind]} by ${item.authorHandle}`,
    meta: summarizeCloudMeta(item),
    tags: [...item.tags, ...item.modules.slice(0, 4).map((m) => m.slug)].slice(0, 6),
    keywords: [
      item.authorHandle,
      item.category,
      ...item.modules.map((m) => m.name + " " + m.slug),
      ...item.sampleBanks.map((b) => b.name),
    ].join(" "),
    preview: () =>
      fetchCatalogItemDocument(item.slug, {
        version: item.updatedAt,
        title: item.title,
      }).then((doc) => ({ doc, auditionNotes: item.auditionNotes })),
    pick: () => {
      void fetchCatalogItemDocument(item.slug, {
        version: item.updatedAt,
        title: item.title,
      })
        .then((doc) => onReview(doc, item.title))
        .catch((err: unknown) =>
          onError(err instanceof Error ? err.message : "Could not load catalog item.")
        );
    },
  }));
  return { entries, owned };
}

export function syncCloudStar(item: Sound, starred: boolean, onError: (msg: string) => void): void {
  if (!item.cloudItemId || !getCatalogAuthSnapshot().authenticated) return;
  void setCatalogItemStar(item.cloudItemId, starred).catch((err: unknown) => {
    onError(err instanceof Error ? err.message : "Could not update favorite.");
  });
}

function renderOwnedRow(item: CatalogItemSummary): string {
  const isPub = item.visibility === "public";
  const nextVis = isPub ? "private" : "public";
  const visLabel = visibilityLabels[item.visibility];
  const toggleBtn = `<button data-f="cloudVis:${safe(item.id)}:${nextVis}" class="ghost">${isPub ? "Make private" : "Share"}</button>`;
  const linkBtn =
    item.visibility !== "private"
      ? `<button data-f="cloudLink:${safe(item.slug)}" class="ghost">Copy market link</button>`
      : "";
  const delBtn = `<button data-f="cloudDel:${safe(item.id)}" class="ghost">Delete</button>`;
  return `<div class="cloudOwnedRow">
    <div class="cloudOwnedMeta">
      <b>${safe(item.title)}</b>
      <span class="cloudVisBadge ${isPub ? "public" : ""}">${visLabel}</span>
    </div>
    <div class="cloudOwnedActions">${linkBtn}${toggleBtn}${delBtn}</div>
  </div>`;
}

export function renderOwnedItemsHtml(ownedItems: CatalogItemSummary[]): string {
  if (ownedItems.length === 0) return "";
  return `<div class="cloudOwnedList">${ownedItems.map(renderOwnedRow).join("")}</div>`;
}

export function renderCloudSaveSection(kind: string, ownedItems: CatalogItemSummary[]): string {
  if (!hasCatalogApi()) return "";
  const auth = getCatalogAuthSnapshot();
  if (!auth.authenticated) {
    if (!hasCognitoAuth()) return "";
    return `<div class="cloudSaveCard">
      <div class="cloudSaveHead">
        <strong>Voltaflora Cloud &amp; Seedbank</strong>
        <button data-f="cloudSignIn" class="soft">Sign in to save &amp; share</button>
      </div>
      <small>Save private ${safe(labels[kind].toLowerCase())}s to your account or share them to the public Seedbank.</small>
    </div>`;
  }

  return `<div class="cloudSaveCard">
    <div class="cloudSaveHead">
      <strong>Save to Voltaflora Cloud (@${safe(auth.handle ?? "you")})</strong>
      <button data-f="cloudSave" class="primary">Save to cloud</button>
    </div>
    <label class="cloudSummaryField">Summary
      <input id="cloudSummary" maxlength="240" placeholder="Short musical description, playing tips, or key modules…">
    </label>
    <div class="cloudSaveGrid">
      <label>Category
        <select id="cloudCategory" data-kind="${safe(kind)}">
          <option value="">Loading categories…</option>
        </select>
      </label>
      <label>Visibility
        <select id="cloudVisibility">
          <option value="private">Private (only me)</option>
          <option value="public">Shared (Seedbank &amp; library)</option>
        </select>
      </label>
    </div>
    <div class="cloudSummaryField">
      <span>Tags</span>
      <div id="cloudTagsHost" class="cloudTagChips">Loading managed tags…</div>
    </div>
    <div class="cloudOwnedHost">${renderOwnedItemsHtml(ownedItems)}</div>
  </div>`;
}

export interface CloudActionContext {
  dialog: HTMLElement;
  buildDoc: () => Record<string, unknown>;
  chosenName: () => string;
  ownedItems: CatalogItemSummary[];
  report: (msg: string, isError?: boolean) => void;
  refreshCloud: () => Promise<void>;
}

export async function populateCloudCategorySelect(
  select: HTMLSelectElement | null,
  kind: ShareDocumentKind
): Promise<void> {
  if (!select) return;
  try {
    const categories = await listCatalogCategories(kind);
    if (!select.isConnected || select.dataset.kind !== kind) return;
    const prev = select.value;
    select.innerHTML = categories
      .map((c) => `<option value="${safe(c.name)}">${safe(c.name)}</option>`)
      .join("");
    if (categories.some((c) => c.name === prev)) {
      select.value = prev;
    } else if (categories[0]) {
      select.value = categories[0].name;
    }
  } catch {
    if (select.isConnected) {
      select.innerHTML = `<option value="">Unavailable</option>`;
    }
  }
}

export async function populateCloudTagPicker(host: HTMLElement | null): Promise<void> {
  if (!host || !hasCatalogApi()) return;
  try {
    const tags = await listCatalogTags();
    if (!host.isConnected) return;
    host.innerHTML = tags
      .map(
        (t) =>
          `<button type="button" class="cloudTagChip" data-tag="${safe(t.slug)}" aria-pressed="false" title="${safe(t.description || t.group)}">#${safe(t.label)}</button>`
      )
      .join("");
    host.onclick = (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("button[data-tag]");
      if (!btn) return;
      const on = btn.getAttribute("aria-pressed") === "true";
      if (!on && host.querySelectorAll('button[aria-pressed="true"]').length >= 12) return;
      btn.setAttribute("aria-pressed", String(!on));
    };
  } catch {
    if (host.isConnected) host.textContent = "Managed tags unavailable.";
  }
}

function readCloudFormValues(dialog: HTMLElement) {
  const q = <T extends HTMLElement>(sel: string) => dialog.querySelector<T>(sel);
  const summary = q<HTMLInputElement>("#cloudSummary")?.value.trim() ?? "";
  const category = q<HTMLSelectElement>("#cloudCategory")?.value.trim() ?? "";
  const isPub = q<HTMLSelectElement>("#cloudVisibility")?.value === "public";
  const visibility: "public" | "private" = isPub ? "public" : "private";
  const tags = Array.from(
    dialog.querySelectorAll<HTMLButtonElement>('#cloudTagsHost button[aria-pressed="true"]')
  )
    .map((b) => b.dataset.tag ?? "")
    .filter(Boolean);
  return { summary, category, visibility, tags };
}

function formatCloudSaveNotice(
  slug: string,
  title: string,
  visibility: "public" | "private",
  updated: boolean
): string {
  if (visibility === "public") {
    const prefix = updated ? "Updated & shared: " : "Published to Seedbank: ";
    return prefix + buildMarketplaceItemUrl(slug);
  }
  return updated
    ? `Updated private cloud save "${title}".`
    : `Saved "${title}" privately to your cloud library.`;
}

async function handleCloudSave(ctx: CloudActionContext): Promise<void> {
  const title = ctx.chosenName();
  const form = readCloudFormValues(ctx.dialog);
  const doc = ctx.buildDoc();
  const existing = ctx.ownedItems.find((i) => i.title.toLowerCase() === title.toLowerCase());

  ctx.report("Saving to Voltaflora Cloud…");
  const saved = existing
    ? await updateCatalogItem(existing.id, { title, ...form, doc })
    : await saveCatalogItem({ title, ...form, doc });
  await ctx.refreshCloud();
  ctx.report(
    formatCloudSaveNotice(saved.item.slug, saved.item.title, form.visibility, Boolean(existing))
  );
}

export async function runCloudDeskCommand(
  cmd: string,
  rest: string[],
  ctx: CloudActionContext
): Promise<boolean> {
  if (cmd === "cloudSignIn") {
    await startSignIn();
    return true;
  }
  if (cmd === "cloudSave") {
    await handleCloudSave(ctx);
    return true;
  }
  if (cmd === "cloudVis") {
    const [id, nextVis] = rest;
    const visibility = nextVis === "public" ? "public" : "private";
    const updated = await updateCatalogItem(id, { visibility });
    await ctx.refreshCloud();
    ctx.report(
      visibility === "public"
        ? `Shared publicly · ${buildMarketplaceItemUrl(updated.item.slug)}`
        : `"${updated.item.title}" is now private.`
    );
    return true;
  }
  if (cmd === "cloudLink") {
    const url = buildMarketplaceItemUrl(rest[0]);
    try {
      await navigator.clipboard.writeText(url);
      ctx.report("Seedbank link copied · " + url);
    } catch {
      ctx.report(url);
    }
    return true;
  }
  if (cmd === "cloudDel") {
    await deleteCatalogItem(rest[0]);
    await ctx.refreshCloud();
    ctx.report("Deleted cloud item.");
    return true;
  }
  return false;
}
