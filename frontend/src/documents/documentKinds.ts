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

export function isDocumentKind(value: unknown): value is DocumentKind {
  return typeof value === "string" && (DOCUMENT_KINDS as readonly string[]).includes(value);
}
