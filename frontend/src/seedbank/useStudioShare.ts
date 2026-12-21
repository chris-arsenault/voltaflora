import { useCallback, useEffect, useState } from "react";
import { CatalogApiError } from "../catalog/api";
import { useCatalogAuth } from "../catalog/auth";
import { getCatalogItemDetail, saveCatalogItem, updateCatalogItem } from "../catalog/client";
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
import { useCatalogCategories } from "./useCatalogCategories";

export interface ShareSubject {
  item: StudioItemRecord;
  partKey: string;
  kind: ShareDocumentKind;
  name: string;
}

function emptyDraft(title: string): ShareDraft {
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

function draftFromItem(item: CatalogItemSummary): Partial<ShareDraft> {
  const { title, category, visibility, summary, playHint, auditionNotes } = item;
  const { tags, isOfficial, isTutorial } = item;
  return {
    title,
    category,
    visibility,
    summary,
    playHint,
    auditionNotes,
    tags,
    isOfficial,
    isTutorial,
  };
}

/** Finds the Seedbank item this was shared as earlier, if it still exists and is editable. */
function useLinkedItem(subject: ShareSubject, onFound: (item: CatalogItemSummary) => void) {
  const { authenticated } = useCatalogAuth();
  const { partKey, name } = subject;
  const itemId = subject.item.id;
  const [linked, setLinked] = useState<CatalogItemSummary | null>(null);
  const [checking, setChecking] = useState(() => Boolean(findStudioShare(itemId, partKey, name)));
  const [lookupError, setLookupError] = useState("");

  useEffect(() => {
    const share = findStudioShare(itemId, partKey, name);
    if (!share || !authenticated) return;
    let cancelled = false;
    getCatalogItemDetail(share.catalogId)
      .then(({ item }) => {
        if (cancelled || !item.canEdit) return;
        setLinked(item);
        onFound(item);
      })
      .catch((err: unknown) => {
        // A deleted item can be shared again. Any other failure could hide a live copy.
        if (cancelled || (err instanceof CatalogApiError && err.status === 404)) return;
        setLookupError("Could not check your shared copy. Close this view and try again.");
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authenticated, itemId, name, onFound, partKey]);

  return { linked, setLinked, checking, lookupError };
}

async function copyLink(slug: string): Promise<boolean> {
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

async function publishSubject(
  subject: ShareSubject,
  draft: ShareDraft,
  category: string,
  linked: CatalogItemSummary | null,
  isAdmin: boolean
): Promise<CatalogItemSummary> {
  const { item, partKey, kind, name } = subject;
  const auditionNotes = readAuditionNotes(kind, draft);
  const title = draft.title.trim() || name;
  const doc = { ...(await readSubject(subject, !linked)), name: title };
  const input = {
    title,
    category,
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

function doneMessage(saved: CatalogItemSummary, wasLinked: boolean, copied: boolean): string {
  if (saved.visibility === "private") return "Saved. Only you can open it.";
  const verb = wasLinked ? "Updated" : "Shared";
  return copied ? `${verb}. Link copied.` : `${verb}. Use Copy link to send it.`;
}

export function useStudioShare(subject: ShareSubject, onShared: () => void) {
  const { isAdmin } = useCatalogAuth();
  const { categories, loading, error: categoriesError } = useCatalogCategories(subject.kind);
  const [draft, setDraft] = useState<ShareDraft>(() => emptyDraft(subject.name));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const onChange = useCallback(
    (patch: Partial<ShareDraft>) => setDraft((prev) => ({ ...prev, ...patch })),
    []
  );
  const handleFound = useCallback(
    (item: CatalogItemSummary) => onChange(draftFromItem(item)),
    [onChange]
  );
  const { linked, setLinked, checking, lookupError } = useLinkedItem(subject, handleFound);
  const category = categories.some((c) => c.name === draft.category)
    ? draft.category
    : (categories[0]?.name ?? "");

  const publish = useCallback(async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const saved = await publishSubject(subject, draft, category, linked, isAdmin);
      const copied = saved.visibility !== "private" && (await copyLink(saved.slug));
      setLinked(saved);
      setMessage(doneMessage(saved, Boolean(linked), copied));
      onShared();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not share this.");
    } finally {
      setBusy(false);
    }
  }, [category, draft, isAdmin, linked, onShared, setLinked, subject]);

  const copy = useCallback(async () => {
    if (!linked) return;
    const copied = await copyLink(linked.slug);
    setMessage(copied ? "Link copied." : buildMarketplaceItemUrl(linked.slug));
  }, [linked]);

  const unlink = useCallback(() => {
    setLinked(null);
    setMessage("");
  }, [setLinked]);

  return {
    draft: { ...draft, category },
    categories,
    categoriesLoading: loading,
    busy,
    checking,
    blocked: busy || checking || loading || Boolean(lookupError),
    message,
    error: error || lookupError || categoriesError,
    linked,
    onChange,
    publish,
    copy,
    unlink,
  };
}
