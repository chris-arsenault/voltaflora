export const DOCUMENT_KINDS = [
  "project",
  "patch",
  "kit",
  "sketch",
  "notes",
  "drums",
  "fx",
] as const;

export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export type ShareDocumentKind = (typeof DOCUMENT_KINDS)[number];

export const COMPONENT_ROLES = [
  "inst_a",
  "inst_b",
  "send_fx",
  "kit",
  "sketch",
  "kit_pad",
  "kit_bus",
  "notes_track",
  "drums_track",
] as const;

export type ComponentRole = (typeof COMPONENT_ROLES)[number];

export function isDocumentKind(value: unknown): value is DocumentKind {
  return typeof value === "string" && (DOCUMENT_KINDS as readonly string[]).includes(value);
}
