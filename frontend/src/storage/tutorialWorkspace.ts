import { getCatalogAuthSnapshot } from "../catalog/auth";
import {
  fetchCatalogItemDocument,
  fetchSubComponentDocument,
  listCatalogItems,
  saveCatalogItem,
  updateCatalogItem,
} from "../catalog/client";
import { hasCatalogApi } from "../catalog/config";
import type { CatalogItemSummary } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { documentOf } from "../documents/documents";
import { dlg, modal, toast } from "../editor/dom";
import { clampActiveInstrument } from "../editor/selection";
import { starterSession } from "../editor/starter";
import { studioState } from "../editor/state";
import { defaultEffectTarget } from "../library/effectRack";
import {
  closeMarket,
  isSlottedKind,
  openLoadSlotModal,
  type SlottedDocumentKind,
} from "../seedbank/seedbankBridge";
import { safe } from "../views/studio";
import {
  loadDocumentLossless,
  pinCurrentProjectVersion,
  switchToLocalProject,
} from "./studioSessionBridge";
import {
  getStudioItem,
  getStudioStoreState,
  initStudioStore,
  persistStudioRecord,
  type StudioItemRecord,
} from "./studioStore";

function cleanOpt(val: string | null | undefined): string | undefined {
  return val?.trim() || undefined;
}

export function findTutorialProject(workspace: string): StudioItemRecord | undefined {
  const clean = cleanOpt(workspace);
  if (!clean) return undefined;
  return getStudioStoreState().items.find(
    (i) => i.kind === "project" && i.tutorialWorkspace === clean
  );
}

export async function updateProjectTutorialMeta(
  projectId: string,
  patch: {
    tutorialWorkspace?: string | null;
    tutorialSeedSlug?: string | null;
    cloudItemId?: string | null;
  }
): Promise<StudioItemRecord | null> {
  await initStudioStore();
  const existing = getStudioItem(projectId);
  if (!existing || existing.kind !== "project") return null;
  const updated: StudioItemRecord = {
    ...existing,
    tutorialWorkspace:
      patch.tutorialWorkspace === undefined
        ? existing.tutorialWorkspace
        : cleanOpt(patch.tutorialWorkspace),
    tutorialSeedSlug:
      patch.tutorialSeedSlug === undefined
        ? existing.tutorialSeedSlug
        : cleanOpt(patch.tutorialSeedSlug),
    cloudItemId:
      patch.cloudItemId === undefined ? existing.cloudItemId : cleanOpt(patch.cloudItemId),
  };
  await persistStudioRecord(updated);
  return updated;
}

let cloudSyncTimer: ReturnType<typeof setTimeout> | null = null;
let cloudSyncInflight = false;

export function resolveTutorialWorkspaceKey(params: {
  workspace?: string | null;
  path?: string | null;
  lesson?: string | null;
}): string | null {
  const raw = params.workspace?.trim() || params.path?.trim() || params.lesson?.trim() || "";
  return raw ? raw.slice(0, 128) : null;
}

function canSyncCloud(): boolean {
  return hasCatalogApi() && getCatalogAuthSnapshot().authenticated;
}

async function fetchCloudTutorialItem(workspace: string): Promise<CatalogItemSummary | null> {
  if (!canSyncCloud()) return null;
  try {
    const res = await listCatalogItems({
      scope: "mine",
      kind: "project",
      tutorialWorkspace: workspace,
      includeTutorials: true,
      limit: 1,
    });
    return res.items[0] ?? null;
  } catch {
    return null;
  }
}

async function upsertCloudTutorialProject(
  record: StudioItemRecord,
  doc: Record<string, unknown>
): Promise<void> {
  if (!record.tutorialWorkspace || !canSyncCloud() || cloudSyncInflight) return;
  cloudSyncInflight = true;
  try {
    if (record.cloudItemId) {
      await updateCatalogItem(record.cloudItemId, {
        title: record.name,
        visibility: "private",
        isTutorial: true,
        tutorialWorkspace: record.tutorialWorkspace,
        doc,
      });
      return;
    }
    const existingCloud = await fetchCloudTutorialItem(record.tutorialWorkspace);
    if (existingCloud) {
      await updateCatalogItem(existingCloud.id, {
        title: record.name,
        visibility: "private",
        isTutorial: true,
        tutorialWorkspace: record.tutorialWorkspace,
        doc,
      });
      await updateProjectTutorialMeta(record.id, { cloudItemId: existingCloud.id });
      return;
    }
    const created = await saveCatalogItem({
      title: record.name,
      summary: `Pathiel tutorial workspace (${record.tutorialWorkspace})`,
      category: "",
      visibility: "private",
      isTutorial: true,
      tutorialWorkspace: record.tutorialWorkspace,
      tags: [],
      doc,
    });
    await updateProjectTutorialMeta(record.id, { cloudItemId: created.item.id });
  } catch {
    // Keep local draft intact if cloud sync fails or user is offline.
  } finally {
    cloudSyncInflight = false;
  }
}

export function scheduleTutorialCloudSync(
  record: StudioItemRecord,
  doc: Record<string, unknown>
): void {
  if (!record.tutorialWorkspace || !canSyncCloud()) return;
  if (cloudSyncTimer !== null) clearTimeout(cloudSyncTimer);
  cloudSyncTimer = setTimeout(() => {
    cloudSyncTimer = null;
    const latest = getStudioItem(record.id);
    if (!latest?.tutorialWorkspace) return;
    void upsertCloudTutorialProject(latest, doc);
  }, 2000);
}

export async function detachTutorialWorkspace(
  projectId: string,
  clearCloudTutorialFlag = true
): Promise<void> {
  if (cloudSyncTimer !== null) {
    clearTimeout(cloudSyncTimer);
    cloudSyncTimer = null;
  }
  const existing = getStudioItem(projectId);
  if (!existing) return;
  const cloudId = existing.cloudItemId;
  await updateProjectTutorialMeta(projectId, {
    tutorialWorkspace: null,
    tutorialSeedSlug: null,
  });
  if (clearCloudTutorialFlag && cloudId && canSyncCloud()) {
    await updateCatalogItem(cloudId, {
      isTutorial: false,
      tutorialWorkspace: null,
    }).catch(() => undefined);
  }
}

async function resolveExistingTutorialProject(
  workspace: string
): Promise<{ local?: StudioItemRecord; cloud?: CatalogItemSummary }> {
  await initStudioStore();
  const local = findTutorialProject(workspace);
  const cloud = (await fetchCloudTutorialItem(workspace)) ?? undefined;
  return { local, cloud };
}

async function pullCloudTutorial(
  workspace: string,
  cloud: CatalogItemSummary,
  local?: StudioItemRecord
): Promise<StudioItemRecord | null> {
  const doc = await fetchCatalogItemDocument(cloud.slug);
  if (local) {
    await loadDocumentLossless(doc, {
      targetKind: "project",
      existingProjectId: local.id,
      titleOverride: cloud.title || local.name,
    });
    await updateProjectTutorialMeta(local.id, {
      tutorialWorkspace: workspace,
      cloudItemId: cloud.id,
    });
    return getStudioItem(local.id) ?? local;
  }
  await loadDocumentLossless(doc, {
    targetKind: "project",
    titleOverride: cloud.title || undefined,
    initialPinTag: "Tutorial cloud sync",
    tutorialMeta: { tutorialWorkspace: workspace, cloudItemId: cloud.id },
  });
  return findTutorialProject(workspace) ?? null;
}

async function activateResolvedTutorial(
  workspace: string,
  local?: StudioItemRecord,
  cloud?: CatalogItemSummary
): Promise<StudioItemRecord | null> {
  const cloudUpdated = cloud ? Date.parse(cloud.updatedAt) : 0;
  if (cloud && (!local || cloudUpdated > local.updatedAt + 2000)) {
    return pullCloudTutorial(workspace, cloud, local);
  }
  if (!local) return null;
  if (getStudioStoreState().activeProjectId !== local.id) {
    await switchToLocalProject(local.id);
  } else {
    toast(`Continuing "${local.name}"`);
  }
  return local;
}

async function createFreshTutorialProject(
  workspace: string,
  doc: Record<string, unknown>,
  title: string,
  seedSlug?: string
): Promise<void> {
  await loadDocumentLossless(doc, {
    targetKind: "project",
    titleOverride: title,
    initialPinTag: seedSlug ? "From Pathiel tutorial" : "Tutorial start",
    tutorialMeta: { tutorialWorkspace: workspace, tutorialSeedSlug: seedSlug },
  });
  const active = getStudioItem(getStudioStoreState().activeProjectId);
  if (active?.tutorialWorkspace) {
    void upsertCloudTutorialProject(active, doc);
  }
}

function showCatchupChoiceModal(opts: {
  existing: StudioItemRecord;
  workspace: string;
  seedTitle: string;
  seedSlug: string;
  seedDoc: Record<string, unknown>;
}): void {
  modal(
    "Tutorial song already linked",
    `<div class="cloudSaveCard">
      <p>Your Pathiel tutorial is already linked to <strong>${safe(opts.existing.name)}</strong>.</p>
      <p class="fileWarn">How would you like to open <strong>${safe(opts.seedTitle)}</strong>?</p>
      <div class="fileActions">
        <button type="button" class="primary" id="tutReplaceBtn">Switch tutorial to this catch-up</button>
        <button type="button" id="tutCopyBtn">Open as separate copy</button>
        <button type="button" id="tutKeepBtn">Keep my current song</button>
      </div>
    </div>`
  );
  document.querySelector<HTMLButtonElement>("#tutReplaceBtn")?.addEventListener("click", () => {
    dlg.close();
    void (async () => {
      if (getStudioStoreState().activeProjectId !== opts.existing.id) {
        await switchToLocalProject(opts.existing.id);
      }
      await pinCurrentProjectVersion("Before catch-up").catch(() => undefined);
      await detachTutorialWorkspace(opts.existing.id, false);
      await createFreshTutorialProject(opts.workspace, opts.seedDoc, opts.seedTitle, opts.seedSlug);
    })();
  });
  document.querySelector<HTMLButtonElement>("#tutCopyBtn")?.addEventListener("click", () => {
    dlg.close();
    void loadDocumentLossless(opts.seedDoc, {
      targetKind: "project",
      titleOverride: opts.seedTitle,
      initialPinTag: "Catch-up copy",
    });
  });
  document.querySelector<HTMLButtonElement>("#tutKeepBtn")?.addEventListener("click", () => {
    dlg.close();
    if (getStudioStoreState().activeProjectId !== opts.existing.id) {
      void switchToLocalProject(opts.existing.id);
    }
  });
}

export interface OpenTutorialWorkspaceOptions {
  workspace: string;
  seedSlug?: string;
  componentSha256?: string;
  targetKind?: string;
  closeDrawerOnCommit?: boolean;
}

async function openSlottedSeedInTutorial(
  kind: SlottedDocumentKind,
  title: string,
  doc: Record<string, unknown>,
  existing: StudioItemRecord | null,
  closeDrawerOnCommit?: boolean
): Promise<void> {
  if (existing && getStudioStoreState().activeProjectId !== existing.id) {
    await switchToLocalProject(existing.id);
  }
  openLoadSlotModal({
    kind,
    title,
    doc,
    suggestedInstrumentIndex: clampActiveInstrument(),
    suggestedFxTarget:
      kind === "fx" ? defaultEffectTarget(studioState.g, studioState.focusPad) : null,
    closeDrawerOnCommit,
  });
}

async function openProjectSeedInTutorial(
  opts: OpenTutorialWorkspaceOptions,
  slug: string,
  title: string,
  doc: Record<string, unknown>,
  existing: StudioItemRecord | null
): Promise<void> {
  if (opts.closeDrawerOnCommit) closeMarket();
  if (!existing) {
    await createFreshTutorialProject(opts.workspace, doc, title, slug);
    return;
  }
  if (!existing.tutorialSeedSlug || existing.tutorialSeedSlug === slug) {
    await updateProjectTutorialMeta(existing.id, { tutorialSeedSlug: slug });
    if (getStudioStoreState().activeProjectId !== existing.id) {
      await switchToLocalProject(existing.id);
    }
    toast(`Resumed your tutorial song "${existing.name}"`);
    return;
  }
  showCatchupChoiceModal({
    existing,
    workspace: opts.workspace,
    seedTitle: title,
    seedSlug: slug,
    seedDoc: doc,
  });
}

async function openSeedInTutorialWorkspace(
  opts: OpenTutorialWorkspaceOptions,
  existing: StudioItemRecord | null
): Promise<void> {
  const slug = opts.seedSlug!;
  toast("Loading " + slug + "…");
  const doc = opts.componentSha256
    ? await fetchSubComponentDocument(opts.componentSha256)
    : await fetchCatalogItemDocument(slug);
  const kind = (opts.targetKind ?? doc.kind ?? "project") as ShareDocumentKind;
  const title = typeof doc.name === "string" && doc.name.trim() ? doc.name.trim() : slug;

  if (isSlottedKind(kind)) {
    await openSlottedSeedInTutorial(kind, title, doc, existing, opts.closeDrawerOnCommit);
    return;
  }
  await openProjectSeedInTutorial(opts, slug, title, doc, existing);
}

/**
 * Resolves a Pathiel tutorial link (either plain Studio link or `?open=<slug>`):
 * opens the learner's existing tutorial song if present, or creates and tags one.
 */
export async function openOrCreateTutorialWorkspace(
  opts: OpenTutorialWorkspaceOptions
): Promise<void> {
  const workspace = opts.workspace.trim();
  if (!workspace) return;
  try {
    const { local, cloud } = await resolveExistingTutorialProject(workspace);
    const active = await activateResolvedTutorial(workspace, local, cloud);
    if (opts.seedSlug) {
      await openSeedInTutorialWorkspace(opts, active);
      return;
    }
    if (active) return;
    const starter = starterSession();
    const blankDoc = documentOf(starter, "project", "Tutorial Song") as Record<string, unknown>;
    await createFreshTutorialProject(workspace, blankDoc, "Tutorial Song");
  } catch (err) {
    toast(err instanceof Error ? err.message : "Could not open tutorial workspace.");
  }
}
