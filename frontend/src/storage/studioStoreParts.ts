import type { ShareDocumentKind } from "../documents/documentKinds";
import {
  extractEffectsFromDocument,
  fromLegacy,
  labels,
  parseJSON,
  partOf,
} from "../documents/documents";
import { projectKey, soundKey, storageKey } from "../documents/libraryBackup";
import type { StudioProjectPart } from "./studioStore";

function readLegacyArray(key: string): unknown[] {
  try {
    const parsed = parseJSON(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function collectLegacyDocuments(): Array<Record<string, unknown>> {
  if (typeof localStorage === "undefined") return [];
  const rawDocs: Array<Record<string, unknown>> = [];
  for (const item of readLegacyArray(storageKey)) {
    if (item && typeof item === "object") rawDocs.push(item as Record<string, unknown>);
  }
  for (const s of readLegacyArray(soundKey)) {
    try {
      rawDocs.push(partOf(fromLegacy(s), "patch") as Record<string, unknown>);
    } catch {
      /* ignore corrupt legacy sound */
    }
  }
  for (const p of readLegacyArray(projectKey)) {
    try {
      rawDocs.push(fromLegacy(p) as Record<string, unknown>);
    } catch {
      /* ignore corrupt legacy project */
    }
  }
  return rawDocs;
}

function summarizeCountParts(kind: ShareDocumentKind, doc: Record<string, unknown>): string[] {
  const out: string[] = [];
  const patch = (doc.patch ?? doc.fx ?? doc) as Record<string, unknown>;
  if (Array.isArray(patch.nodes) && patch.nodes.length > 0) {
    out.push(`${patch.nodes.length} modules`);
  }
  const kit = doc.kit as { pads?: unknown[] } | undefined;
  if (kind === "kit" && Array.isArray(kit?.pads) && kit.pads.length > 0) {
    out.push(`${kit.pads.length} pads`);
  }
  return out;
}

export function summarizeDocument(kind: ShareDocumentKind, doc: Record<string, unknown>): string {
  const sketch = (doc.sketch ?? doc) as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof sketch.bpm === "number") parts.push(`${Math.round(sketch.bpm)} BPM`);
  if (typeof sketch.bars === "number") {
    parts.push(`${sketch.bars} bar${sketch.bars === 1 ? "" : "s"}`);
  }
  parts.push(...summarizeCountParts(kind, doc));
  return parts.join(" · ") || labels[kind] || kind;
}

function collectPatchParts(doc: Record<string, unknown>): StudioProjectPart[] {
  const mainPatch = partOf(doc, "patch", 0);
  const parts: StudioProjectPart[] = [
    {
      key: "patch:0",
      kind: "patch",
      label: "Main Patch",
      name: String(mainPatch.name || "Main Patch"),
      doc: mainPatch,
    },
  ];
  const extras = Array.isArray(doc.instruments) ? doc.instruments : [];
  extras.forEach((_, idx) => {
    const subPatch = partOf(doc, "patch", idx + 1);
    parts.push({
      key: `patch:${idx + 1}`,
      kind: "patch",
      label: `Inst ${idx + 2} Patch`,
      name: String(subPatch.name || `Inst ${idx + 2}`),
      doc: subPatch,
    });
  });
  return parts;
}

function collectFxParts(doc: Record<string, unknown>): StudioProjectPart[] {
  const fxRacks = extractEffectsFromDocument(doc);
  return fxRacks.map((fxPatch, idx) => {
    const fxName = fxPatch.name || `Effect ${idx + 1}`;
    return {
      key: `fx:${idx}`,
      kind: "fx" as const,
      label: fxRacks.length > 1 ? `Effect ${idx + 1}` : "Effect Rack",
      name: fxName,
      doc: { voltaflora: 1, kind: "fx", name: fxName, fx: fxPatch },
    };
  });
}

export function extractProjectSubParts(doc: Record<string, unknown>): StudioProjectPart[] {
  if (doc.kind !== "project") return [];
  const parts = [...collectPatchParts(doc), ...collectFxParts(doc)];
  if (doc.kit) {
    const kitDoc = partOf(doc, "kit");
    parts.push({
      key: "kit",
      kind: "kit",
      label: "Drum Kit",
      name: String(kitDoc.name || "Kit"),
      doc: kitDoc,
    });
  }
  if (doc.sketch) {
    const sk = partOf(doc, "sketch");
    const nt = partOf(doc, "notes");
    const dr = partOf(doc, "drums");
    parts.push(
      {
        key: "sketch",
        kind: "sketch",
        label: "Sequence",
        name: String(sk.name || "Sequence"),
        doc: sk,
      },
      { key: "notes", kind: "notes", label: "Notes", name: String(nt.name || "Notes"), doc: nt },
      { key: "drums", kind: "drums", label: "Drums", name: String(dr.name || "Drums"), doc: dr }
    );
  }
  return parts;
}
