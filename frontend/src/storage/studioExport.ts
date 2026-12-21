import { documentToAgentText, encodeGzippedAgentText, gzipText } from "../documents/agentGzip";

export type TextExportFormat = "txt" | "gz" | "copy";

function cleanFilename(raw: string): string {
  return (
    raw
      .replace(/[\\/:*?"<>|]/g, "_")
      .trim()
      .slice(0, 96) || "Voltaflora"
  );
}

/** Exports a document as agent text. Returns the message to show when it is done. */
export async function exportDocumentText(
  doc: Record<string, unknown>,
  title: string,
  format: TextExportFormat
): Promise<string> {
  const text = documentToAgentText(doc, title);
  if (format === "copy") {
    const packed = await encodeGzippedAgentText(text);
    await navigator.clipboard.writeText(packed);
    return `Copied ${packed.length} characters. Paste them into Import on any Voltaflora.`;
  }
  const { download } = await import("../editor/files");
  if (format === "txt") {
    download(text, `${cleanFilename(title)}.txt`, "text/plain");
  } else {
    const name = `${cleanFilename(title)}.${String(doc.kind)}.vf.gz`;
    download(await gzipText(text), name, "application/gzip");
  }
  return "Download started.";
}
