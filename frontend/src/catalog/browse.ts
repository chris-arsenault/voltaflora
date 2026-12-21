import type { ShareDocumentKind } from "../documents/documentKinds";
import { apiGet, CatalogApiError } from "./api";
import { getCatalogAuthSnapshot, readAccessToken, type AuthSnapshot } from "./auth";
import { hasCatalogApi } from "./config";
import type { CatalogListResponse, CatalogQuery } from "./types";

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

function setIfPresent(params: URLSearchParams, key: string, value?: string | number): void {
  if (value === undefined) return;
  const str = String(value).trim();
  if (str) params.set(key, str);
}

function appendList(params: URLSearchParams, key: string, values?: string[]): void {
  for (const raw of values ?? []) {
    const clean = raw.trim();
    if (clean) params.append(key, clean);
  }
}

function buildQueryString(query: CatalogQuery = {}): string {
  const params = new URLSearchParams();
  setIfPresent(params, "q", query.q);
  if (query.kind && query.kind !== "all") params.set("kind", query.kind);
  setIfPresent(params, "category", query.category);
  setIfPresent(params, "bank", query.bank);
  setIfPresent(params, "author", query.author);
  setIfPresent(params, "scope", query.scope);
  setIfPresent(params, "sort", query.sort);
  setIfPresent(params, "limit", query.limit);
  setIfPresent(params, "offset", query.offset);
  setIfPresent(params, "moduleCategory", query.moduleCategory);
  setIfPresent(params, "moduleTag", query.moduleTag);
  if (query.hasControl !== undefined) params.set("hasControl", String(query.hasControl));
  if (query.isTutorial !== undefined) params.set("isTutorial", String(query.isTutorial));
  if (query.includeTutorials !== undefined) {
    params.set("includeTutorials", String(query.includeTutorials));
  }
  setIfPresent(params, "tutorialWorkspace", query.tutorialWorkspace);
  appendList(params, "tag", query.tags);
  appendList(params, "module", query.modules);
  appendList(params, "generator", query.generators);
  appendList(params, "control", query.controls);
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

async function fetchList(query: CatalogQuery, qs: string): Promise<CatalogListResponse> {
  const token = await readAccessToken();
  if (token) {
    try {
      return await apiGet<CatalogListResponse>(`/api/items${qs}`, "required");
    } catch (err) {
      if (
        err instanceof CatalogApiError &&
        err.status === 401 &&
        query.scope !== "mine" &&
        query.scope !== "starred"
      ) {
        return apiGet<CatalogListResponse>(`/api/public/items${qs}`, "none");
      }
      throw err;
    }
  }
  return apiGet<CatalogListResponse>(`/api/public/items${qs}`, "none");
}

// Hand the first request to the mounted view. Never reuse a result across
// sign-in changes, different filters, or a later refresh of the same view.
interface BrowseRequest {
  qs: string;
  auth: AuthSnapshot;
  request: Promise<CatalogListResponse>;
}

let prepared: BrowseRequest | undefined;

function getRequest(query: CatalogQuery): BrowseRequest {
  const qs = buildQueryString(query);
  const auth = getCatalogAuthSnapshot();
  if (prepared?.qs === qs && prepared.auth === auth) return prepared;
  return { qs, auth, request: fetchList(query, qs) };
}

function forget(entry: BrowseRequest): void {
  if (prepared === entry) prepared = undefined;
}

export function prefetchCatalogItems(query: CatalogQuery): void {
  if (!hasCatalogApi() || !getCatalogAuthSnapshot().ready) return;
  const entry = getRequest(query);
  if (entry === prepared) return;
  prepared = entry;
  void entry.request.catch(() => forget(entry));
  setTimeout(() => forget(entry), 15000);
}

export function listCatalogItems(query: CatalogQuery = {}): Promise<CatalogListResponse> {
  const entry = getRequest(query);
  prepared = entry;
  return entry.request.finally(() => forget(entry));
}
