import { starterSession } from "../editor/starter";
import type { EffectTarget } from "../library/effectRack";
import { prepare } from "./documents";
import { describe, readDocument } from "./recipe";

export const GZIP_TEXT_PREFIX = "vfgz:";
const MAX_TEXT_BYTES = 1024 * 1024;

export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replaceAll("=", "");
}

export function fromBase64Url(str: string): Uint8Array {
  const clean = str.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = clean.length % 4 ? "=".repeat(4 - (clean.length % 4)) : "";
  const bin = atob(clean + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function readAllChunks(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > MAX_TEXT_BYTES) throw Error("Document exceeds maximum allowed size.");
      chunks.push(value);
    }
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function gzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("gzip");
  const writer = cs.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(input)).then(() => writer.close());
  const [compressed] = await Promise.all([readAllChunks(cs.readable), writePromise]);
  return compressed;
}

export async function gunzipBytes(input: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(input)).then(() => writer.close());
  const [decompressed] = await Promise.all([readAllChunks(ds.readable), writePromise]);
  return decompressed;
}

export async function gzipText(text: string): Promise<Uint8Array> {
  return gzipBytes(new TextEncoder().encode(text));
}

export async function gunzipText(bytes: Uint8Array): Promise<string> {
  return new TextDecoder().decode(await gunzipBytes(bytes));
}

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function isGzippedAgentText(input: string): boolean {
  return input.trim().startsWith(GZIP_TEXT_PREFIX);
}

export async function encodeGzippedAgentText(text: string): Promise<string> {
  const gz = await gzipText(text);
  return `${GZIP_TEXT_PREFIX}${toBase64Url(gz)}`;
}

export async function decodeGzippedAgentText(input: string): Promise<string> {
  const trimmed = input.trim();
  if (!trimmed.startsWith(GZIP_TEXT_PREFIX)) return trimmed;
  const payload = trimmed.slice(GZIP_TEXT_PREFIX.length);
  return gunzipText(fromBase64Url(payload));
}

export async function sha256HexFromText(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < arr.length; i++) out += arr[i].toString(16).padStart(2, "0");
  return out;
}

export function documentToAgentText(doc: Record<string, unknown>, titleOverride?: string): string {
  const kind = String(doc.kind || "patch");
  const name =
    titleOverride ?? (typeof doc.name === "string" && doc.name.trim() ? doc.name : "Untitled");
  const fxDest: EffectTarget | null = kind === "fx" ? { kind: "send", bus: "A" } : null;
  const staged = prepare(
    starterSession(),
    { voltaflora: 1, ...doc, name },
    null,
    "A",
    null,
    0,
    fxDest
  );
  return describe(staged.g, kind, name, staged.alternate, staged.bank, 0, fxDest);
}

export function agentTextToDocument(text: string, titleOverride?: string): Record<string, unknown> {
  const parsed = readDocument(text) as Record<string, unknown>;
  if (titleOverride && titleOverride.trim()) parsed.name = titleOverride.trim();
  return parsed;
}

export async function parseAnyDocumentInput(rawText: string): Promise<Record<string, unknown>> {
  const trimmed = rawText.trim();
  if (!trimmed) throw Error("Paste Voltaflora agent text, gzipped text (vfgz:...), or JSON first.");
  const plain = isGzippedAgentText(trimmed) ? await decodeGzippedAgentText(trimmed) : trimmed;
  const doc = readDocument(plain) as Record<string, unknown>;
  const fxDest: EffectTarget | null = doc.kind === "fx" ? { kind: "send", bus: "A" } : null;
  prepare(starterSession(), doc, null, "A", null, 0, fxDest);
  return doc;
}
