import { useSyncExternalStore } from "react";
import type { StudioShareRecord } from "./studioShares";
import {
  agentTextToDocument,
  documentToAgentText,
  fromBase64Url,
  gunzipText,
  gzipText,
  sha256HexFromText,
  toBase64Url,
} from "../documents/agentGzip";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { labels } from "../documents/documents";
import { openStudioDb, type StudioDbAdapter } from "./studioIdb";
import {
  collectLegacyDocuments,
  extractProjectSubParts,
  summarizeDocument,
} from "./studioStoreParts";

export { extractProjectSubParts, summarizeDocument };

export const MAX_AUTO_CHECKPOINTS = 10;

export interface VersionSnapshot {
  id: string;
  sha256: string;
  tag: string;
  createdAt: number;
  gzB64: string;
  summary: string;
  pinned: boolean;
}

export interface StudioItemRecord {
  id: string;
  kind: ShareDocumentKind;
  name: string;
  createdAt: number;
  updatedAt: number;
  activeSha256: string;
  draftGzB64: string;
  summary: string;
  pinnedVersions: VersionSnapshot[];
  autoCheckpoints: VersionSnapshot[];
  shares?: StudioShareRecord[];
  tutorialWorkspace?: string;
  tutorialSeedSlug?: string;
  cloudItemId?: string;
}

export interface TutorialRecordMeta {
  tutorialWorkspace?: string;
  tutorialSeedSlug?: string;
  cloudItemId?: string;
}

export interface StudioProjectPart {
  key: string;
  kind: ShareDocumentKind;
  label: string;
  name: string;
  doc: Record<string, unknown>;
}

export interface StudioStoreState {
  ready: boolean;
  activeProjectId: string | null;
  saveStatus: "saved" | "saving";
  lastSavedAt: number | null;
  items: StudioItemRecord[];
}

let dbPromise: Promise<StudioDbAdapter> | null = null;
let initialized = false;
let state: StudioStoreState = {
  ready: false,
  activeProjectId: null,
  saveStatus: "saved",
  lastSavedAt: null,
  items: [],
};
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function setState(patch: Partial<StudioStoreState>): void {
  state = { ...state, ...patch };
  emit();
}

function sortItems(items: StudioItemRecord[]): StudioItemRecord[] {
  return [...items].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function makeStudioId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
}

async function getDb(): Promise<StudioDbAdapter> {
  dbPromise ??= openStudioDb();
  return dbPromise;
}

export function resetStudioStoreForTests(adapter: StudioDbAdapter): void {
  dbPromise = Promise.resolve(adapter);
  initialized = false;
  state = {
    ready: false,
    activeProjectId: null,
    saveStatus: "saved",
    lastSavedAt: null,
    items: [],
  };
  emit();
}

export async function encodeStudioDoc(
  kind: ShareDocumentKind,
  doc: Record<string, unknown>,
  name: string
): Promise<{ sha256: string; gzB64: string; summary: string }> {
  const text = documentToAgentText({ ...doc, kind }, name);
  const [sha256, gz] = await Promise.all([sha256HexFromText(text), gzipText(text)]);
  return {
    sha256,
    gzB64: toBase64Url(gz),
    summary: summarizeDocument(kind, doc),
  };
}

export async function decodeStudioDoc(
  gzB64: string,
  titleOverride?: string
): Promise<Record<string, unknown>> {
  const text = await gunzipText(fromBase64Url(gzB64));
  return agentTextToDocument(text, titleOverride);
}

export function dedupeName(kind: ShareDocumentKind, rawName: string, excludeId?: string): string {
  const base =
    rawName.trim().slice(0, 96) || (kind === "project" ? "Untitled project" : "Untitled");
  const existing = new Set(
    state.items
      .filter((i) => i.kind === kind && i.id !== excludeId)
      .map((i) => i.name.toLowerCase())
  );
  if (!existing.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} (${n})`;
    if (!existing.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (${Date.now()})`;
}

export async function persistStudioRecord(record: StudioItemRecord): Promise<void> {
  const db = await getDb();
  await db.putItem(record);
  const next = sortItems([record, ...state.items.filter((i) => i.id !== record.id)]);
  setState({ items: next, saveStatus: "saved", lastSavedAt: record.updatedAt });
}

async function migrateLegacyLocalStorage(db: StudioDbAdapter): Promise<StudioItemRecord[]> {
  if (typeof localStorage === "undefined") return [];
  if (await db.getMeta<boolean>("legacyMigrated")) return [];
  const migrated: StudioItemRecord[] = [];
  const now = Date.now();
  for (const doc of collectLegacyDocuments()) {
    const kind = String(doc?.kind || "") as ShareDocumentKind;
    if (!Object.hasOwn(labels, kind)) continue;
    try {
      const name = typeof doc.name === "string" && doc.name.trim() ? doc.name.trim() : labels[kind];
      const encoded = await encodeStudioDoc(kind, doc, name);
      const rec: StudioItemRecord = {
        id: makeStudioId(kind),
        kind,
        name,
        createdAt: now,
        updatedAt: now,
        activeSha256: encoded.sha256,
        draftGzB64: encoded.gzB64,
        summary: encoded.summary,
        pinnedVersions: [],
        autoCheckpoints: [],
      };
      await db.putItem(rec);
      migrated.push(rec);
    } catch {
      /* skip corrupt legacy item */
    }
  }
  await db.putMeta("legacyMigrated", true);
  return migrated;
}

export async function initStudioStore(): Promise<StudioStoreState> {
  if (initialized) return state;
  const db = await getDb();
  const [storedItems, activeProjectId, migrated] = await Promise.all([
    db.getAllItems<StudioItemRecord>(),
    db.getMeta<string | null>("activeProjectId"),
    migrateLegacyLocalStorage(db),
  ]);
  const merged = sortItems([...storedItems, ...migrated]);
  const validActive =
    activeProjectId && merged.some((i) => i.id === activeProjectId && i.kind === "project")
      ? activeProjectId
      : (merged.find((i) => i.kind === "project")?.id ?? null);
  initialized = true;
  setState({ ready: true, items: merged, activeProjectId: validActive });
  return state;
}

export async function setActiveProjectId(projectId: string | null): Promise<void> {
  const db = await getDb();
  await db.putMeta("activeProjectId", projectId);
  setState({ activeProjectId: projectId });
}

export function getStudioStoreState(): StudioStoreState {
  return state;
}

export function getStudioItem(id: string | null | undefined): StudioItemRecord | undefined {
  if (!id) return undefined;
  return state.items.find((i) => i.id === id);
}

function cleanOpt(val: string | null | undefined): string | undefined {
  return val?.trim() || undefined;
}

export async function saveActiveProjectDraft(
  doc: Record<string, unknown>,
  name: string
): Promise<StudioItemRecord> {
  await initStudioStore();
  setState({ saveStatus: "saving" });
  const now = Date.now();
  const cleanName = name.trim().slice(0, 96) || "Untitled project";
  const encoded = await encodeStudioDoc("project", doc, cleanName);
  const existing = getStudioItem(state.activeProjectId);

  if (existing && existing.kind === "project") {
    const updated: StudioItemRecord = {
      ...existing,
      name: cleanName,
      updatedAt: now,
      activeSha256: encoded.sha256,
      draftGzB64: encoded.gzB64,
      summary: encoded.summary,
    };
    await persistStudioRecord(updated);
    return updated;
  }

  const created: StudioItemRecord = {
    id: makeStudioId("proj"),
    kind: "project",
    name: dedupeName("project", cleanName),
    createdAt: now,
    updatedAt: now,
    activeSha256: encoded.sha256,
    draftGzB64: encoded.gzB64,
    summary: encoded.summary,
    pinnedVersions: [],
    autoCheckpoints: [],
  };
  await persistStudioRecord(created);
  await setActiveProjectId(created.id);
  return created;
}

function initialPinList(
  encoded: { sha256: string; gzB64: string; summary: string },
  initialPinTag: string | undefined,
  now: number
): VersionSnapshot[] {
  if (!initialPinTag) return [];
  return [
    {
      id: makeStudioId("ver"),
      sha256: encoded.sha256,
      tag: initialPinTag,
      createdAt: now,
      gzB64: encoded.gzB64,
      summary: encoded.summary,
      pinned: true,
    },
  ];
}

export async function forkProjectFromDocument(
  doc: Record<string, unknown>,
  baseName: string,
  initialPinTag?: string,
  tutorialMeta?: TutorialRecordMeta
): Promise<StudioItemRecord> {
  await initStudioStore();
  const now = Date.now();
  const name = dedupeName("project", baseName);
  const encoded = await encodeStudioDoc("project", doc, name);
  const created: StudioItemRecord = {
    id: makeStudioId("proj"),
    kind: "project",
    name,
    createdAt: now,
    updatedAt: now,
    activeSha256: encoded.sha256,
    draftGzB64: encoded.gzB64,
    summary: encoded.summary,
    pinnedVersions: initialPinList(encoded, initialPinTag, now),
    autoCheckpoints: [],
    tutorialWorkspace: cleanOpt(tutorialMeta?.tutorialWorkspace),
    tutorialSeedSlug: cleanOpt(tutorialMeta?.tutorialSeedSlug),
    cloudItemId: cleanOpt(tutorialMeta?.cloudItemId),
  };
  await persistStudioRecord(created);
  await setActiveProjectId(created.id);
  return created;
}

function mergeCutPin(
  existingPins: VersionSnapshot[],
  encoded: { sha256: string; gzB64: string; summary: string },
  pinTag: string | undefined,
  now: number
): VersionSnapshot[] {
  const pinnedVersions = [...existingPins];
  if (!pinTag) return pinnedVersions;
  const tag = pinTag.trim();
  const dup = pinnedVersions.find((v) => v.sha256 === encoded.sha256);
  if (dup) {
    if (tag) dup.tag = tag;
    return pinnedVersions;
  }
  pinnedVersions.unshift({
    id: makeStudioId("ver"),
    sha256: encoded.sha256,
    tag: tag || `v${pinnedVersions.length + 1}`,
    createdAt: now,
    gzB64: encoded.gzB64,
    summary: encoded.summary,
    pinned: true,
  });
  return pinnedVersions;
}

function resolveCutName(
  kind: Exclude<ShareDocumentKind, "project">,
  name: string,
  existing?: StudioItemRecord
): string {
  if (!existing) return dedupeName(kind, name);
  return name.trim() || existing.name;
}

function buildCutRecord(
  kind: Exclude<ShareDocumentKind, "project">,
  cleanName: string,
  encoded: { sha256: string; gzB64: string; summary: string },
  pinTag: string | undefined,
  now: number,
  existing?: StudioItemRecord
): StudioItemRecord {
  const prevPins = existing ? existing.pinnedVersions : [];
  return {
    id: existing ? existing.id : makeStudioId(kind),
    kind,
    name: cleanName,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
    activeSha256: encoded.sha256,
    draftGzB64: encoded.gzB64,
    summary: encoded.summary,
    pinnedVersions: mergeCutPin(prevPins, encoded, pinTag, now),
    autoCheckpoints: existing ? existing.autoCheckpoints : [],
    shares: existing?.shares,
  };
}

export async function saveCutItem(
  kind: Exclude<ShareDocumentKind, "project">,
  name: string,
  doc: Record<string, unknown>,
  options?: { existingId?: string; pinTag?: string }
): Promise<StudioItemRecord> {
  await initStudioStore();
  const now = Date.now();
  const existing = getStudioItem(options?.existingId);
  const cleanName = resolveCutName(kind, name, existing);
  const encoded = await encodeStudioDoc(kind, doc, cleanName);
  const record = buildCutRecord(kind, cleanName, encoded, options?.pinTag, now, existing);
  await persistStudioRecord(record);
  return record;
}

export async function renameStudioItem(
  itemId: string,
  newName: string
): Promise<StudioItemRecord | null> {
  const existing = getStudioItem(itemId);
  const clean = newName.trim().slice(0, 96);
  if (!existing || !clean) return null;
  const updated: StudioItemRecord = { ...existing, name: clean, updatedAt: Date.now() };
  await persistStudioRecord(updated);
  return updated;
}

export async function deleteStudioItem(itemId: string): Promise<void> {
  const db = await getDb();
  await db.deleteItem(itemId);
  const remaining = state.items.filter((i) => i.id !== itemId);
  const nextActive =
    state.activeProjectId === itemId
      ? (remaining.find((i) => i.kind === "project")?.id ?? null)
      : state.activeProjectId;
  if (nextActive !== state.activeProjectId) {
    await db.putMeta("activeProjectId", nextActive);
  }
  setState({ items: remaining, activeProjectId: nextActive });
}

export function subscribeStudioStore(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useStudioStore(): StudioStoreState {
  return useSyncExternalStore(subscribeStudioStore, getStudioStoreState, getStudioStoreState);
}
