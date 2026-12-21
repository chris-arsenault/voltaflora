import {
  defaultEffectTarget,
  extractEffectRack,
  formatEffectTarget,
  hasEffectModules,
  SEND_BUSES,
  serializeEffectTarget,
  type EffectTarget,
} from "../library/effectRack";
import { ensureKit } from "../library/kit";
import {
  addInstrument,
  instrumentAt,
  instrumentCount,
  MAX_INSTRUMENTS,
} from "../library/multiInstrument";
import { maxSimultaneousNotes, withDocVoiceCount } from "../library/polyphony";
import { sounds } from "../modules/percussion";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { documentOf, labels, nameOf, prepare } from "../documents/documents";
import { starterSession } from "../editor/starter";
import { studioState } from "../editor/state";
import { clampActiveInstrument } from "../editor/selection";
import { loadDocument } from "../editor/files";
import { toast } from "../editor/dom";
import {
  decodeStudioDoc,
  forkProjectFromDocument,
  getStudioItem,
  useStudioStore,
  initStudioStore,
  saveActiveProjectDraft,
  saveCutItem,
  setActiveProjectId,
  type StudioItemRecord,
  type TutorialRecordMeta,
} from "./studioStore";
import { pinItemVersion, recordAutoCheckpoint, restoreItemVersion } from "./studioVersions";

let autosaveTimer: ReturnType<typeof setTimeout> | null = null;
let suspendAutosave = false;

function currentProjectDoc(): { doc: Record<string, unknown>; name: string } {
  const doc = documentOf(
    studioState.g,
    "project",
    undefined,
    studioState.alternate,
    studioState.bank
  ) as Record<string, unknown>;
  const name = nameOf(studioState.g, "project");
  return { doc, name };
}

export function scheduleProjectAutosave(): void {
  if (suspendAutosave) return;
  if (autosaveTimer !== null) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    void flushProjectAutosave();
  }, 600);
}

export async function flushProjectAutosave(): Promise<StudioItemRecord | null> {
  if (autosaveTimer !== null) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
  if (suspendAutosave) return null;
  const { doc, name } = currentProjectDoc();
  const saved = await saveActiveProjectDraft(doc, name);
  if (saved.tutorialWorkspace) {
    void import("./tutorialWorkspace").then(({ scheduleTutorialCloudSync }) => {
      scheduleTutorialCloudSync(saved, doc);
    });
  }
  return saved;
}

async function createFirstProject(): Promise<void> {
  await initStudioStore();
  if (!useStudioStore.getState().activeProjectId) await flushProjectAutosave();
}

let workspaceReady: Promise<void> | null = null;

/** Shared by every caller, so two at once cannot each create a first project. */
export function initStudioWorkspace(): Promise<void> {
  workspaceReady ??= createFirstProject();
  return workspaceReady;
}

export interface LosslessLoadOptions {
  targetKind?: ShareDocumentKind;
  padIndex?: number | null;
  instrumentIndex?: number | null;
  addNewInstrument?: boolean;
  fxTarget?: EffectTarget | null;
  voicesOverride?: number | null;
  titleOverride?: string;
  initialPinTag?: string;
  existingProjectId?: string;
  tutorialMeta?: TutorialRecordMeta;
}

export interface StudioSlotSnapshot {
  instruments: Array<{ index: number; name: string; voices: number; maxChord: number }>;
  canAddInstrument: boolean;
  activeInstrument: number;
  pads: Array<{ index: number; name: string }>;
  activePad: number | null;
  effects: Array<{
    key: string;
    target: EffectTarget;
    label: string;
    currentName: string;
    isEmpty: boolean;
  }>;
  defaultFxKey: string;
}

export function readStudioSlotSnapshot(): StudioSlotSnapshot {
  const g = studioState.g;
  const totalInst = instrumentCount(g);
  const instruments = Array.from({ length: totalInst }, (_, index) => {
    const tr = instrumentAt(g, index);
    return {
      index,
      name: tr.name || `Instrument ${index + 1}`,
      voices: tr.settings?.voices ?? 4,
      maxChord: maxSimultaneousNotes(tr.notes?.[0]),
    };
  });
  const padCount = g.kit?.pads?.length || g.drums?.length || 0;
  const pads = Array.from({ length: padCount }, (_, index) => {
    const kitPad = g.kit?.pads?.[index];
    const drumSound = g.drums?.[index]?.sound ?? index;
    const fallback = sounds[drumSound] || `Pad ${String(index + 1).padStart(2, "0")}`;
    return {
      index,
      name: kitPad?.patch?.name || fallback,
    };
  });
  const fxTargets: EffectTarget[] = [
    ...SEND_BUSES.map((bus): EffectTarget => ({ kind: "send", bus })),
    { kind: "kitBus" },
  ];
  const effects = fxTargets.map((target) => {
    const rack = extractEffectRack(g, target);
    const isEmpty = !hasEffectModules(rack);
    const currentName = isEmpty ? "Empty" : nameOf(g, "fx", target) || formatEffectTarget(target);
    return {
      key: serializeEffectTarget(target),
      target,
      label: formatEffectTarget(target),
      currentName,
      isEmpty,
    };
  });
  const defaultFx = defaultEffectTarget(g, studioState.focusPad);
  const activePad =
    typeof studioState.focusPad === "number" && Number.isInteger(studioState.focusPad)
      ? studioState.focusPad
      : null;

  return {
    instruments,
    canAddInstrument: totalInst < MAX_INSTRUMENTS,
    activeInstrument: clampActiveInstrument(),
    pads,
    activePad,
    effects,
    defaultFxKey: serializeEffectTarget(defaultFx),
  };
}

function resolveTargetPadIndex(padIndex: number | null | undefined): number | null {
  if (padIndex !== undefined) return padIndex;
  if (studioState.focusPad !== null && Number.isInteger(studioState.focusPad)) {
    return studioState.focusPad as number;
  }
  return null;
}

async function loadProjectLossless(
  rawDoc: Record<string, unknown>,
  displayName: string,
  options: LosslessLoadOptions
): Promise<void> {
  await flushProjectAutosave();
  suspendAutosave = true;
  try {
    let record: StudioItemRecord;
    if (options.existingProjectId) {
      await setActiveProjectId(options.existingProjectId);
      record =
        getStudioItem(options.existingProjectId) ??
        (await forkProjectFromDocument(rawDoc, displayName));
    } else {
      record = await forkProjectFromDocument(
        rawDoc,
        displayName,
        options.initialPinTag,
        options.tutorialMeta
      );
    }
    const staged = prepare(
      studioState.g,
      { ...rawDoc, name: record.name },
      studioState.alternate,
      studioState.bank
    );
    loadDocument(staged, "project");
    toast(
      options.existingProjectId
        ? `Switched to "${record.name}"`
        : `Opened "${record.name}" · previous project saved in My Studio`
    );
  } finally {
    suspendAutosave = false;
  }
}

function resolveDisplayName(
  rawDoc: Record<string, unknown>,
  kind: ShareDocumentKind,
  titleOverride?: string
): string {
  if (titleOverride?.trim()) return titleOverride.trim();
  if (typeof rawDoc.name === "string" && rawDoc.name.trim()) return rawDoc.name.trim();
  return labels[kind] || "Untitled";
}

function cloneForNewInstrument(): { baseSession: typeof studioState.g; slot: number } {
  if (instrumentCount(studioState.g) >= MAX_INSTRUMENTS) {
    throw Error("Maximum of four instruments reached.");
  }
  const baseSession = structuredClone(studioState.g);
  return { baseSession, slot: addInstrument(baseSession) };
}

function prepareSlotTarget(kind: ShareDocumentKind, options: LosslessLoadOptions) {
  const fxTarget =
    kind === "fx"
      ? (options.fxTarget ?? defaultEffectTarget(studioState.g, studioState.focusPad))
      : null;
  if (options.addNewInstrument && (kind === "patch" || kind === "notes")) {
    const { baseSession, slot } = cloneForNewInstrument();
    return { baseSession, slot, padIdx: null, fxTarget };
  }
  const slot = options.instrumentIndex ?? clampActiveInstrument();
  const padIdx = resolveTargetPadIndex(options.padIndex);
  const baseSession =
    kind === "patch" && typeof padIdx === "number" && !studioState.g.kit
      ? (() => {
          const copy = structuredClone(studioState.g);
          ensureKit(copy);
          return copy;
        })()
      : studioState.g;
  return { baseSession, slot, padIdx, fxTarget };
}

export async function loadDocumentLossless(
  rawDoc: Record<string, unknown>,
  options: LosslessLoadOptions = {}
): Promise<void> {
  const kind = (options.targetKind ?? rawDoc.kind ?? "project") as ShareDocumentKind;
  const displayName = resolveDisplayName(rawDoc, kind, options.titleOverride);
  if (kind === "project") {
    await loadProjectLossless(rawDoc, displayName, options);
    return;
  }
  const { baseSession, slot, padIdx, fxTarget } = prepareSlotTarget(kind, options);
  const docToStage =
    kind === "patch" && padIdx === null && typeof options.voicesOverride === "number"
      ? withDocVoiceCount(rawDoc, options.voicesOverride)
      : rawDoc;
  const staged = prepare(
    baseSession,
    docToStage,
    studioState.alternate,
    studioState.bank,
    padIdx,
    slot,
    fxTarget
  );
  loadDocument(staged, kind);
  scheduleProjectAutosave();
}

export async function switchToLocalProject(projectId: string): Promise<void> {
  const item = getStudioItem(projectId);
  if (!item || item.kind !== "project") return;
  if (useStudioStore.getState().activeProjectId === projectId) {
    toast(`Already on "${item.name}"`);
    return;
  }
  const doc = await decodeStudioDoc(item.draftGzB64, item.name);
  await loadDocumentLossless(doc, {
    targetKind: "project",
    titleOverride: item.name,
    existingProjectId: projectId,
  });
}

export async function createNewBlankProject(): Promise<StudioItemRecord> {
  await flushProjectAutosave();
  const blank = starterSession();
  const doc = documentOf(blank, "project", "Untitled project") as Record<string, unknown>;
  const record = await forkProjectFromDocument(doc, "Untitled project");
  suspendAutosave = true;
  try {
    const staged = prepare(
      studioState.g,
      { ...doc, name: record.name },
      studioState.alternate,
      studioState.bank
    );
    loadDocument(staged, "project");
    toast(`Created "${record.name}" · previous project saved in My Studio`);
  } finally {
    suspendAutosave = false;
  }
  return record;
}

export async function duplicateLocalProject(projectId: string): Promise<StudioItemRecord | null> {
  const item = getStudioItem(projectId);
  if (!item || item.kind !== "project") return null;
  const isCurrent = useStudioStore.getState().activeProjectId === projectId;
  const doc = isCurrent
    ? currentProjectDoc().doc
    : await decodeStudioDoc(item.draftGzB64, item.name);
  const copy = await forkProjectFromDocument(doc, `${item.name} copy`);
  suspendAutosave = true;
  try {
    const staged = prepare(
      studioState.g,
      { ...doc, name: copy.name },
      studioState.alternate,
      studioState.bank
    );
    loadDocument(staged, "project");
    toast(`Duplicated as "${copy.name}"`);
  } finally {
    suspendAutosave = false;
  }
  return copy;
}

export async function pinCurrentProjectVersion(tag?: string): Promise<void> {
  const active = await flushProjectAutosave();
  if (!active) return;
  const { doc } = currentProjectDoc();
  const { version, deduplicated } = await pinItemVersion(active.id, doc, tag);
  toast(
    deduplicated
      ? `Version "${version.tag}" already matches current draft`
      : `Pinned version "${version.tag}"`
  );
}

export async function restoreLocalItemVersion(itemId: string, versionId: string): Promise<void> {
  const item = getStudioItem(itemId);
  if (!item) return;
  const isActiveProject =
    item.kind === "project" && useStudioStore.getState().activeProjectId === item.id;
  const liveDoc = isActiveProject ? currentProjectDoc().doc : undefined;
  const { doc, version } = await restoreItemVersion(itemId, versionId, liveDoc);

  if (item.kind === "project") {
    await loadDocumentLossless(doc, {
      targetKind: "project",
      titleOverride: item.name,
      existingProjectId: item.id,
    });
    toast(`Restored "${version.tag}" · previous draft saved in checkpoints`);
  } else {
    await loadDocumentLossless(doc, { targetKind: item.kind, titleOverride: item.name });
    toast(`Restored ${labels[item.kind].toLowerCase()} "${version.tag}"`);
  }
}

export async function forkLocalVersionAsProject(itemId: string, versionId: string): Promise<void> {
  const item = getStudioItem(itemId);
  if (!item || item.kind !== "project") return;
  const target =
    item.pinnedVersions.find((v) => v.id === versionId) ??
    item.autoCheckpoints.find((v) => v.id === versionId);
  if (!target) return;
  const doc = await decodeStudioDoc(target.gzB64, `${item.name} (${target.tag})`);
  await loadDocumentLossless(doc, {
    targetKind: "project",
    titleOverride: `${item.name} · ${target.tag}`,
    initialPinTag: `Forked from ${target.tag}`,
  });
}

export async function saveCurrentPartToMyCuts(
  kind: Exclude<ShareDocumentKind, "project">,
  customName?: string,
  pinTag?: string
): Promise<StudioItemRecord> {
  const slot = clampActiveInstrument();
  const fxTarget = kind === "fx" ? defaultEffectTarget(studioState.g, studioState.focusPad) : null;
  const doc = documentOf(
    studioState.g,
    kind,
    customName?.trim() || undefined,
    studioState.alternate,
    studioState.bank,
    slot,
    fxTarget
  ) as Record<string, unknown>;
  const name =
    customName?.trim() || (typeof doc.name === "string" && doc.name.trim()) || labels[kind];
  const saved = await saveCutItem(kind, name, doc, { pinTag });
  toast(`Saved "${saved.name}" to My Cuts`);
  return saved;
}

export async function checkpointActiveProjectBeforeAction(reason: string): Promise<void> {
  const active = await flushProjectAutosave();
  if (!active) return;
  await recordAutoCheckpoint(active.id, currentProjectDoc().doc, reason);
}
