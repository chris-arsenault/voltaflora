import type { CatalogItemSummary, CatalogQuery } from "../catalog/types";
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
  return pills;
}

export function hasInternalControl(item: CatalogItemSummary): boolean {
  return (
    (item.kind === "patch" || item.kind === "project") &&
    item.modules.some((m) => m.capabilities?.isControl)
  );
}

/** Says why an original came up when only one of its variations matched. */
export function describeMatch(item: CatalogItemSummary): string {
  return item.matchedVariation ? `Matches its variation “${item.matchedVariation}”` : "";
}

const SHOWN_CHANGES = 4;

/** One line saying how a variation differs, short enough for a list. */
export function formatChanges(changes: string[]): string {
  if (changes.length === 0) return "Same sound";
  const shown = changes.slice(0, SHOWN_CHANGES).join(" · ");
  const more = changes.length - SHOWN_CHANGES;
  return more > 0 ? `${shown} · ${more} more` : shown;
}

const PART_PLACES: Record<string, string> = {
  kit: "Drum kit",
  "kit-bus": "Kit bus",
  sketch: "Sequence",
  drums: "Drum pattern",
};

/** Where a part sits in its item, such as "Instrument 2 · Bank B". */
export function formatPartPlace(part: string): string {
  if (PART_PLACES[part]) return PART_PLACES[part];
  const [type, number, bank] = part.split("-");
  const place = `${type[0].toUpperCase()}${type.slice(1)} ${number.toUpperCase()}`;
  return bank ? `${place} · Bank B` : place;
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
