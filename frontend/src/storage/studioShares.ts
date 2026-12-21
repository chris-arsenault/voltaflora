import type { ItemVisibility } from "../catalog/types";
import { partOf } from "../documents/documents";
import {
  decodeStudioDoc,
  extractProjectSubParts,
  getStudioItem,
  getStudioStoreState,
  persistStudioRecord,
} from "./studioStore";

/** Remembers which Seedbank item a saved item, or one part of it, was shared as. */
export interface StudioShareRecord {
  partKey: string;
  partName: string;
  catalogId: string;
  slug: string;
  visibility: ItemVisibility;
}

/** Part key for sharing a saved item as a whole. */
export const WHOLE_ITEM = "";

/**
 * Part keys are slots, and a slot can be given a different sound. Requiring the
 * same name keeps an update from replacing the sound that was shared before.
 */
export function findStudioShare(
  itemId: string,
  partKey: string,
  partName: string
): StudioShareRecord | undefined {
  return getStudioItem(itemId)?.shares?.find(
    (s) => s.partKey === partKey && (partKey === WHOLE_ITEM || s.partName === partName)
  );
}

export async function recordStudioShare(itemId: string, share: StudioShareRecord): Promise<void> {
  const item = getStudioItem(itemId);
  if (!item) return;
  const others = (item.shares ?? []).filter((s) => s.partKey !== share.partKey);
  await persistStudioRecord({ ...item, shares: [share, ...others] });
}

/** Reads the latest saved state, including edits made to the open project a moment ago. */
export async function readShareDocument(
  itemId: string,
  partKey: string
): Promise<Record<string, unknown>> {
  if (getStudioStoreState().activeProjectId === itemId) {
    const { flushProjectAutosave } = await import("./studioSessionBridge");
    await flushProjectAutosave();
  }
  const item = getStudioItem(itemId);
  if (!item) throw Error("This item is no longer in My Studio.");
  const doc = await decodeStudioDoc(item.draftGzB64, item.name);
  if (partKey === WHOLE_ITEM) return partOf(doc, item.kind);
  const part = extractProjectSubParts(doc).find((p) => p.key === partKey);
  if (!part) throw Error("That part is no longer in this project.");
  return part.doc;
}
