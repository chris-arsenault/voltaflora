import type { CatalogItemSummary, SubComponentSummary } from "../catalog/types";
import { labels, prepare } from "../documents/documents";
import { describe, readDocument } from "../documents/recipe";
import { decodeShareHash, isShareHash } from "../documents/shareCodec";
import type { ShareDocumentKind } from "../documents/shareRegistry";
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

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function pushCountPills(pills: string[], item: CatalogItemSummary): void {
  if (item.instrumentCount > 1) pills.push(`${item.instrumentCount} inst`);
  if (item.moduleCount > 0) pills.push(`${item.moduleCount} modules`);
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
  pills.push(`${formatBytes(item.packedSize)} packed`);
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
  const trimmed = rawText.trim();
  if (!trimmed) throw Error("Paste a Voltaflora link, recipe text, or JSON document first.");

  if (isShareHash(trimmed)) return decodeShareHash(trimmed);
  if (trimmed.includes("#v1.")) {
    return decodeShareHash(trimmed.slice(trimmed.indexOf("#v1.")));
  }
  const doc = readDocument(trimmed) as Record<string, unknown>;
  const fxDest: EffectTarget | null = doc.kind === "fx" ? { kind: "send", bus: "A" } : null;
  prepare(starterSession(), doc, null, "A", null, 0, fxDest);
  return doc;
}
