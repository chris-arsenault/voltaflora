import {
  decodeStudioDoc,
  encodeStudioDoc,
  getStudioItem,
  initStudioStore,
  makeStudioId,
  MAX_AUTO_CHECKPOINTS,
  persistStudioRecord,
  type StudioItemRecord,
  type VersionSnapshot,
} from "./studioStore";

export async function pinItemVersion(
  itemId: string,
  doc: Record<string, unknown>,
  rawTag?: string
): Promise<{ record: StudioItemRecord; version: VersionSnapshot; deduplicated: boolean }> {
  await initStudioStore();
  const existing = getStudioItem(itemId);
  if (!existing) throw Error("Studio item not found.");
  const now = Date.now();
  const encoded = await encodeStudioDoc(existing.kind, doc, existing.name);
  const tag = rawTag?.trim() || `v${existing.pinnedVersions.length + 1}`;

  const existingMatch = existing.pinnedVersions.find((v) => v.sha256 === encoded.sha256);
  if (existingMatch) {
    const updatedVersion: VersionSnapshot = {
      ...existingMatch,
      tag: rawTag?.trim() || existingMatch.tag,
    };
    const updated: StudioItemRecord = {
      ...existing,
      updatedAt: now,
      activeSha256: encoded.sha256,
      draftGzB64: encoded.gzB64,
      summary: encoded.summary,
      pinnedVersions: existing.pinnedVersions.map((v) =>
        v.id === existingMatch.id ? updatedVersion : v
      ),
    };
    await persistStudioRecord(updated);
    return { record: updated, version: updatedVersion, deduplicated: true };
  }

  const version: VersionSnapshot = {
    id: makeStudioId("ver"),
    sha256: encoded.sha256,
    tag,
    createdAt: now,
    gzB64: encoded.gzB64,
    summary: encoded.summary,
    pinned: true,
  };
  const updated: StudioItemRecord = {
    ...existing,
    updatedAt: now,
    activeSha256: encoded.sha256,
    draftGzB64: encoded.gzB64,
    summary: encoded.summary,
    pinnedVersions: [version, ...existing.pinnedVersions],
  };
  await persistStudioRecord(updated);
  return { record: updated, version, deduplicated: false };
}

export async function recordAutoCheckpoint(
  itemId: string,
  doc: Record<string, unknown>,
  reason: string
): Promise<StudioItemRecord | null> {
  await initStudioStore();
  const existing = getStudioItem(itemId);
  if (!existing) return null;
  const now = Date.now();
  const encoded = await encodeStudioDoc(existing.kind, doc, existing.name);
  if (existing.autoCheckpoints[0]?.sha256 === encoded.sha256) return existing;

  const cp: VersionSnapshot = {
    id: makeStudioId("chk"),
    sha256: encoded.sha256,
    tag: reason,
    createdAt: now,
    gzB64: encoded.gzB64,
    summary: encoded.summary,
    pinned: false,
  };
  const updated: StudioItemRecord = {
    ...existing,
    autoCheckpoints: [cp, ...existing.autoCheckpoints].slice(0, MAX_AUTO_CHECKPOINTS),
  };
  await persistStudioRecord(updated);
  return updated;
}

export async function restoreItemVersion(
  itemId: string,
  versionId: string,
  currentLiveDoc?: Record<string, unknown>
): Promise<{ record: StudioItemRecord; doc: Record<string, unknown>; version: VersionSnapshot }> {
  await initStudioStore();
  let existing = getStudioItem(itemId);
  if (!existing) throw Error("Studio item not found.");
  const target =
    existing.pinnedVersions.find((v) => v.id === versionId) ??
    existing.autoCheckpoints.find((v) => v.id === versionId);
  if (!target) throw Error("Version not found.");

  if (currentLiveDoc) {
    existing =
      (await recordAutoCheckpoint(itemId, currentLiveDoc, `Before restoring "${target.tag}"`)) ??
      existing;
  }

  const doc = await decodeStudioDoc(target.gzB64, existing.name);
  const updated: StudioItemRecord = {
    ...existing,
    updatedAt: Date.now(),
    activeSha256: target.sha256,
    draftGzB64: target.gzB64,
    summary: target.summary,
  };
  await persistStudioRecord(updated);
  return { record: updated, doc, version: target };
}

export async function deletePinnedVersion(itemId: string, versionId: string): Promise<void> {
  const existing = getStudioItem(itemId);
  if (!existing) return;
  await persistStudioRecord({
    ...existing,
    pinnedVersions: existing.pinnedVersions.filter((v) => v.id !== versionId),
  });
}
