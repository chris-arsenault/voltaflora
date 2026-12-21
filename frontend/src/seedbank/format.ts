import type { CatalogItemSummary, CatalogQuery, SubComponentSummary } from "../catalog/types";
import { parseAnyDocumentInput } from "../documents/agentGzip";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { labels, prepare } from "../documents/documents";
import { describe } from "../documents/recipe";
import { starterSession } from "../editor/starter";
import type { EffectTarget } from "../library/effectRack";

export const KIND_TABS: Array<{ value: ShareDocumentKind | "all"; label: string }> = [
  { value: "all", label: "All" },
  { value: "project", label: "Projects" },
  { value: "patch", label: "Patches" },
  { value: "fx", label: "Effects" },
  { value: "kit", label: "Kits" },
  { value: "sketch", label: "Sequences" },
  { value: "notes", label: "Notes" },
  { value: "drums", label: "Drums" },
];

export function kindSingularLabel(kind: ShareDocumentKind): string {
  return labels[kind] ?? kind;
}

export function supportsInternalControlFilter(kind?: CatalogQuery["kind"]): boolean {
  return !kind || kind === "all" || kind === "patch" || kind === "project";
}

function hasTextOrFacet(q: CatalogQuery): boolean {
  return [
    Boolean(q.q?.trim()),
    Boolean(q.category),
    Boolean(q.tags?.length),
    Boolean(q.author),
    q.hasControl !== undefined,
    q.isTutorial === true,
    q.includeTutorials === true,
    Boolean(q.moduleCategory),
    Boolean(q.moduleTag),
  ].some(Boolean);
}

import { marketRootPath } from "./seedbankBridge";

export function defaultCatalogQuery(): CatalogQuery {
  return {
    q: "",
    kind: "all",
    category: undefined,
    tags: [],
    modules: [],
    generators: [],
    controls: [],
    hasControl: undefined,
    isTutorial: undefined,
    includeTutorials: undefined,
    moduleCategory: undefined,
    moduleTag: undefined,
    scope: "all",
    sort: "featured",
    limit: 100,
    offset: 0,
  };
}

function parseBoolParam(raw: string | null): boolean | undefined {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return undefined;
}

export function readCatalogQueryFromLocation(): CatalogQuery {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get("q") ?? "",
    kind: (params.get("kind") as ShareDocumentKind | "all" | null) ?? "all",
    category: params.get("category") ?? undefined,
    tags: params.getAll("tag").filter(Boolean),
    modules: params.getAll("module").filter(Boolean),
    generators: params.getAll("generator").filter(Boolean),
    controls: params.getAll("control").filter(Boolean),
    hasControl: parseBoolParam(params.get("hasControl")),
    isTutorial: parseBoolParam(params.get("isTutorial")),
    includeTutorials: parseBoolParam(params.get("includeTutorials")),
    moduleCategory: params.get("moduleCategory") ?? undefined,
    moduleTag: params.get("moduleTag") ?? undefined,
    scope: (params.get("scope") as CatalogQuery["scope"]) ?? "all",
    sort: (params.get("sort") as CatalogQuery["sort"]) ?? "featured",
    limit: 100,
    offset: 0,
  };
}

function putOptionalParam(params: URLSearchParams, key: string, value?: string): void {
  const clean = value?.trim();
  if (clean) params.set(key, clean);
}

function appendListParams(params: URLSearchParams, key: string, values?: string[]): void {
  for (const val of values ?? []) params.append(key, val);
}

function putIfNotDefault(
  params: URLSearchParams,
  key: string,
  value: string | undefined,
  defaultVal: string
): void {
  if (value && value !== defaultVal) params.set(key, value);
}

export function syncCatalogBrowseUrl(query: CatalogQuery): void {
  const params = new URLSearchParams();
  putOptionalParam(params, "q", query.q);
  putIfNotDefault(params, "kind", query.kind, "all");
  putOptionalParam(params, "category", query.category);
  putOptionalParam(params, "moduleCategory", query.moduleCategory);
  putOptionalParam(params, "moduleTag", query.moduleTag);
  if (query.hasControl !== undefined) params.set("hasControl", String(query.hasControl));
  if (query.isTutorial !== undefined) params.set("isTutorial", String(query.isTutorial));
  if (query.includeTutorials !== undefined) {
    params.set("includeTutorials", String(query.includeTutorials));
  }
  appendListParams(params, "tag", query.tags);
  appendListParams(params, "module", query.modules);
  appendListParams(params, "generator", query.generators);
  appendListParams(params, "control", query.controls);
  putIfNotDefault(params, "scope", query.scope, "all");
  putIfNotDefault(params, "sort", query.sort, "featured");
  const qs = params.toString();
  const base = marketRootPath();
  window.history.replaceState(null, "", qs ? `${base}?${qs}` : base);
}

export function pickSpotlightItems(items: CatalogItemSummary[]): CatalogItemSummary[] {
  const picked: CatalogItemSummary[] = [];
  const usedIds = new Set<string>();
  const preferredKinds: ShareDocumentKind[] = ["project", "kit", "fx", "patch"];
  for (const targetKind of preferredKinds) {
    const match = items.find((item) => item.kind === targetKind && !usedIds.has(item.id));
    if (match) {
      picked.push(match);
      usedIds.add(match.id);
    }
    if (picked.length === 3) return picked;
  }
  for (const item of items) {
    if (picked.length === 3) break;
    if (!usedIds.has(item.id)) {
      picked.push(item);
      usedIds.add(item.id);
    }
  }
  return picked;
}

function hasModuleListFilter(q: CatalogQuery): boolean {
  return Boolean(q.modules?.length || q.generators?.length || q.controls?.length);
}

export function hasAnyFilter(q: CatalogQuery): boolean {
  if (hasTextOrFacet(q) || hasModuleListFilter(q)) return true;
  const nonDefaultKind = Boolean(q.kind && q.kind !== "all");
  const nonDefaultScope = Boolean(q.scope && q.scope !== "all");
  return nonDefaultKind || nonDefaultScope;
}

export function hasRefinementTokens(q: CatalogQuery): boolean {
  return hasTextOrFacet(q) || hasModuleListFilter(q);
}

export function isUnfilteredRootQuery(q: CatalogQuery): boolean {
  return !hasAnyFilter(q);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function pushCountPills(pills: string[], item: CatalogItemSummary): void {
  if (item.instrumentCount > 1) pills.push(`${item.instrumentCount} inst`);
  if (item.moduleCount > 0) {
    pills.push(`${item.moduleCount} ${item.moduleCount === 1 ? "module" : "modules"}`);
  }
  if (item.voiceCount > 1) pills.push(`${item.voiceCount} voices`);
  if (item.padCount > 0) pills.push(`${item.padCount} pads`);
}

function pushTimingPills(pills: string[], item: CatalogItemSummary): void {
  if (item.bpm > 0) pills.push(`${Math.round(item.bpm)} BPM`);
  if (item.bars > 0 && item.meter[0] > 0) {
    pills.push(`${item.bars} bar · ${item.meter[0]}/${item.meter[1]}`);
  }
}

export function buildItemStatPills(item: CatalogItemSummary): string[] {
  const pills: string[] = [];
  pushCountPills(pills, item);
  pushTimingPills(pills, item);
  pills.push(`${formatBytes(item.packedSize)} gzip`);
  return pills;
}

const SEND_NAMES = ["Send A", "Send B", "Send C"];

const STATIC_ROLE_LABELS: Record<string, string> = {
  kit: "Drum Kit",
  kit_bus: "Kit Bus Effect",
  sketch: "Sequence",
  drums_track: "Drum Pattern",
};

export function formatSubComponentRole(sub: SubComponentSummary): string {
  const direct = STATIC_ROLE_LABELS[sub.role];
  if (direct) return direct;
  if (sub.role === "inst_a") return `Instrument ${sub.slot + 1}`;
  if (sub.role === "inst_b") return `Instrument ${sub.slot + 1} · Bank B`;
  if (sub.role === "send_fx") return `${SEND_NAMES[sub.slot] ?? "Send"} Effect`;
  if (sub.role === "kit_pad") return `Pad ${String(sub.slot + 1).padStart(2, "0")} Synth Patch`;
  if (sub.role === "notes_track") return `Notes · Track ${sub.slot + 1}`;
  return sub.role;
}

function safeFileName(title: string): string {
  return (
    title
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
      .trim()
      .slice(0, 96) || "Voltaflora"
  );
}

function triggerBlobDownload(content: string, name: string, mime: string): void {
  const anchor = document.createElement("a");
  anchor.href = URL.createObjectURL(new Blob([content], { type: mime }));
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(anchor.href), 5000);
}

export function exportDocumentJson(doc: Record<string, unknown>, title: string): void {
  const kind = String(doc.kind || "patch");
  triggerBlobDownload(
    JSON.stringify({ ...doc, name: title }, null, 2),
    `${safeFileName(title)}.${kind}.json`,
    "application/json"
  );
}

export function exportDocumentRecipeText(doc: Record<string, unknown>, title: string): void {
  const kind = String(doc.kind || "patch");
  const fxDest: EffectTarget | null = kind === "fx" ? { kind: "send", bus: "A" } : null;
  const staged = prepare(starterSession(), { ...doc, name: title }, null, "A", null, 0, fxDest);
  const text = describe(staged.g, kind, title, staged.alternate, staged.bank, 0, fxDest);
  triggerBlobDownload(text, `${safeFileName(title)}.${kind}.txt`, "text/plain;charset=utf-8");
}

export async function parseUploadedInputToDocument(
  rawText: string
): Promise<Record<string, unknown>> {
  return parseAnyDocumentInput(rawText);
}
