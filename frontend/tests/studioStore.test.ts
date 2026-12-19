import { beforeEach, expect, test } from "vitest";
import { documentOf } from "../src/documents/documents";
import { starterSession } from "../src/editor/starter";
import { createTestMemoryAdapter } from "../src/storage/studioIdb";
import {
  decodeStudioDoc,
  extractProjectSubParts,
  forkProjectFromDocument,
  getStudioItem,
  getStudioStoreState,
  initStudioStore,
  MAX_AUTO_CHECKPOINTS,
  resetStudioStoreForTests,
  saveActiveProjectDraft,
  saveCutItem,
} from "../src/storage/studioStore";
import {
  pinItemVersion,
  recordAutoCheckpoint,
  restoreItemVersion,
} from "../src/storage/studioVersions";

function makeProjectDoc(name: string, bpm = 120) {
  const s = starterSession();
  s.projectName = name;
  s.bpm = bpm;
  return documentOf(s, "project", name) as Record<string, unknown>;
}

beforeEach(async () => {
  resetStudioStoreForTests(createTestMemoryAdapter());
  await initStudioStore();
});

test("auto-saves active project and forks cleanly on open without clobbering previous project", async () => {
  const first = await saveActiveProjectDraft(makeProjectDoc("Session One", 110), "Session One");
  expect(getStudioStoreState().activeProjectId).toBe(first.id);

  const forked = await forkProjectFromDocument(makeProjectDoc("Daybreak", 104), "Daybreak");
  expect(forked.id).not.toBe(first.id);
  expect(forked.name).toBe("Daybreak");
  expect(getStudioStoreState().activeProjectId).toBe(forked.id);
  expect(getStudioItem(first.id)?.name).toBe("Session One");

  const secondFork = await forkProjectFromDocument(makeProjectDoc("Daybreak", 104), "Daybreak");
  expect(secondFork.name).toBe("Daybreak (2)");
});

test("pins tagged versions with SHA-256 deduplication and restores losslessly via auto-checkpoint", async () => {
  const proj = await saveActiveProjectDraft(makeProjectDoc("Track A", 120), "Track A");
  const v1Doc = makeProjectDoc("Track A", 120);
  const pin1 = await pinItemVersion(proj.id, v1Doc, "Initial groove");
  expect(pin1.deduplicated).toBe(false);
  expect(pin1.version.tag).toBe("Initial groove");

  const dupPin = await pinItemVersion(proj.id, v1Doc, "Initial groove v2");
  expect(dupPin.deduplicated).toBe(true);
  expect(getStudioItem(proj.id)?.pinnedVersions).toHaveLength(1);

  const v2Doc = makeProjectDoc("Track A", 132);
  await saveActiveProjectDraft(v2Doc, "Track A");
  const restored = await restoreItemVersion(proj.id, pin1.version.id, v2Doc);
  const decoded = await decodeStudioDoc(restored.record.draftGzB64, "Track A");
  expect((decoded.sketch as { bpm: number }).bpm).toBe(120);
  expect(getStudioItem(proj.id)?.autoCheckpoints).toHaveLength(1);
  expect(getStudioItem(proj.id)?.autoCheckpoints[0].tag).toContain("Initial groove");
});

test("caps rolling auto-checkpoints at 10 and supports cuts + project part extraction", async () => {
  const proj = await saveActiveProjectDraft(makeProjectDoc("Long Track", 100), "Long Track");
  for (let i = 0; i < MAX_AUTO_CHECKPOINTS + 4; i++) {
    await recordAutoCheckpoint(proj.id, makeProjectDoc("Long Track", 100 + i), `Auto ${i}`);
  }
  expect(getStudioItem(proj.id)?.autoCheckpoints).toHaveLength(MAX_AUTO_CHECKPOINTS);

  const s = starterSession();
  const patchDoc = documentOf(s, "patch", "Warm Lead") as Record<string, unknown>;
  const cut = await saveCutItem("patch", "Warm Lead", patchDoc, { pinTag: "Original" });
  expect(cut.kind).toBe("patch");
  expect(cut.pinnedVersions).toHaveLength(1);

  const parts = extractProjectSubParts(makeProjectDoc("Full Song", 118));
  expect(parts.some((p) => p.kind === "patch")).toBe(true);
  expect(parts.some((p) => p.kind === "sketch")).toBe(true);
});
