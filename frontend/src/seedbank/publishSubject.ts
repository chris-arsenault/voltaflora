import { saveCatalogItem, updateCatalogItem } from "../catalog/client";
import { buildMarketplaceItemUrl } from "../catalog/config";
import type { CatalogItemSummary } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import type { Patch } from "../engine/model";
import { parseAuditionNotes } from "../library/listenDocument";
import {
  findStudioShare,
  readShareDocument,
  recordStudioShare,
  WHOLE_ITEM,
} from "../storage/studioShares";
import type { StudioItemRecord } from "../storage/studioStore";
import type { ShareDraft } from "./MyStudioShareFields";

export interface ShareSubject {
  item: StudioItemRecord;
  partKey: string;
  kind: ShareDocumentKind;
  name: string;
}

export function emptyDraft(title: string): ShareDraft {
  return {
    title,
    category: "",
    visibility: "link",
    summary: "",
    playHint: "",
    auditionNotes: "",
    tags: [],
    isOfficial: false,
    isTutorial: false,
    keepLessonLink: false,
  };
}

export async function copyLink(slug: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(buildMarketplaceItemUrl(slug));
    return true;
  } catch {
    return false;
  }
}

function readAuditionNotes(kind: ShareDocumentKind, draft: ShareDraft): string {
  const notes = kind === "patch" || kind === "fx" ? draft.auditionNotes.trim() : "";
  if (notes) parseAuditionNotes(notes, true);
  return notes;
}

/** Sharing a patch again as a separate item makes a variation of the first one. */
async function readSubject({ item, partKey, name }: ShareSubject, separate: boolean) {
  const doc = await readShareDocument(item.id, partKey);
  const earlier = separate && findStudioShare(item.id, partKey, name)?.slug;
  if (!earlier || doc.kind !== "patch") return doc;
  return { ...doc, patch: { from: earlier, ...(doc.patch as Patch) } };
}

export async function publishSubject(
  subject: ShareSubject,
  draft: ShareDraft,
  linked: CatalogItemSummary | null,
  isAdmin: boolean
): Promise<CatalogItemSummary> {
  const { item, partKey, kind, name } = subject;
  const auditionNotes = readAuditionNotes(kind, draft);
  const title = draft.title.trim() || name;
  const doc = { ...(await readSubject(subject, !linked)), name: title };
  const input = {
    title,
    category: draft.category,
    summary: draft.summary,
    playHint: draft.playHint,
    auditionNotes,
    tags: draft.tags,
    visibility: draft.isOfficial ? ("public" as const) : draft.visibility,
    // The server refuses this field from anyone else, even when it is unchanged.
    ...(isAdmin ? { isOfficial: draft.isOfficial } : {}),
    isTutorial: draft.isTutorial,
    doc,
  };
  const saved = linked ? await updateCatalogItem(linked.id, input) : await saveCatalogItem(input);
  await recordStudioShare(item.id, {
    partKey,
    partName: name,
    catalogId: saved.item.id,
    slug: saved.item.slug,
    visibility: saved.item.visibility,
  });
  if (partKey === WHOLE_ITEM && item.tutorialWorkspace && !draft.keepLessonLink) {
    const { detachTutorialWorkspace } = await import("../storage/tutorialWorkspace");
    await detachTutorialWorkspace(item.id, true);
  }
  return saved.item;
}

export function doneMessage(
  saved: CatalogItemSummary,
  wasLinked: boolean,
  copied: boolean
): string {
  if (saved.visibility === "private") return "Saved. Only you can open it.";
  const verb = wasLinked ? "Updated" : "Shared";
  return copied ? `${verb}. Link copied.` : `${verb}. Use Copy link to send it.`;
}
