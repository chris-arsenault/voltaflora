import { readAccessToken } from "./auth";
import { getCatalogConfig } from "./config";

export type AuthMode = "none" | "optional" | "required";

export class CatalogApiError extends Error {
  constructor(
    message: string,
    public readonly status: number
  ) {
    super(message);
    this.name = "CatalogApiError";
  }
}

function resolveApiUrl(path: string): string {
  const { apiBaseUrl } = getCatalogConfig();
  if (!apiBaseUrl) {
    throw new CatalogApiError("Cloud catalog API is not configured.", 503);
  }
  return `${apiBaseUrl}${path.startsWith("/") ? path : "/" + path}`;
}

async function buildHeaders(auth: AuthMode, hasBody: boolean): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (hasBody) headers["content-type"] = "application/json";
  if (auth === "none") return headers;

  const token = await readAccessToken();
  if (token) {
    headers.authorization = `Bearer ${token}`;
  } else if (auth === "required") {
    throw new CatalogApiError("Sign in to save or modify cloud items.", 401);
  }
  return headers;
}

async function parseErrorMessage(resp: Response): Promise<string> {
  try {
    const data = (await resp.json()) as { error?: string };
    if (typeof data?.error === "string" && data.error.trim()) return data.error;
  } catch {
    // Fall back to HTTP status text
  }
  return `Catalog request failed (${resp.status})`;
}

export async function apiGet<T>(path: string, auth: AuthMode, signal: AbortSignal): Promise<T> {
  const url = resolveApiUrl(path);
  const headers = await buildHeaders(auth, false);
  signal.throwIfAborted();
  const resp = await fetch(url, { method: "GET", headers, signal });
  if (!resp.ok) {
    throw new CatalogApiError(await parseErrorMessage(resp), resp.status);
  }
  return (await resp.json()) as T;
}

export async function apiSend<T>(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown
): Promise<T> {
  const url = resolveApiUrl(path);
  const hasBody = body !== undefined;
  const headers = await buildHeaders("required", hasBody);
  const resp = await fetch(url, {
    method,
    headers,
    body: hasBody ? JSON.stringify(body) : undefined,
  });
  if (!resp.ok) {
    throw new CatalogApiError(await parseErrorMessage(resp), resp.status);
  }
  if (resp.status === 204) return undefined as T;
  return (await resp.json()) as T;
}
