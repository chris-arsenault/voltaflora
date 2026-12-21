import { agentTextToDocument, documentToAgentText } from "../documents/agentGzip";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { apiGet, apiSend, CatalogApiError } from "./api";
import { readAccessToken } from "./auth";
import { invalidateCatalogTaxonomyCaches } from "./taxonomyClient";
import type {
  CatalogCategory,
  CatalogItemDetail,
  CatalogListResponse,
  CatalogQuery,
  CreateCategoryInput,
  DocumentText,
  SaveCatalogInput,
  StarResponse,
  UpdateCatalogInput,
  UpdateCategoryInput,
  UserProfile,
} from "./types";

const documentCache = new Map<string, DocumentText>();
let categoriesCache: CatalogCategory[] | null = null;
let categoriesInflight: Promise<CatalogCategory[]> | null = null;

export function clearCatalogDocumentCache(): void {
  documentCache.clear();
  categoriesCache = null;
  categoriesInflight = null;
  invalidateCatalogTaxonomyCaches();
}

export function invalidateCatalogCategoriesCache(): void {
  categoriesCache = null;
  categoriesInflight = null;
}

function cacheDocument(key: string, text: DocumentText): void {
  if (documentCache.size > 64) {
    const oldest = documentCache.keys().next().value;
    if (oldest) documentCache.delete(oldest);
  }
  documentCache.set(key, text);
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

export async function fetchCurrentUserProfile(): Promise<UserProfile | null> {
  const token = await readAccessToken();
  if (!token) return null;
  try {
    const res = await apiGet<{ user: UserProfile }>("/api/me", "required");
    return res.user;
  } catch {
    return null;
  }
}

export async function listCatalogItems(query: CatalogQuery = {}): Promise<CatalogListResponse> {
  const qs = buildQueryString(query);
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

/** Reads an item as its viewer, falling back to what everyone may see. */
async function readItem<T>(path: string): Promise<T> {
  if (await readAccessToken()) {
    try {
      return await apiGet<T>(`/api/items/${path}`, "required");
    } catch (err) {
      if (!(err instanceof CatalogApiError && err.status === 401)) throw err;
    }
  }
  return apiGet<T>(`/api/public/items/${path}`, "none");
}

export async function getCatalogItemDetail(slugOrId: string): Promise<CatalogItemDetail> {
  return readItem<CatalogItemDetail>(encodeURIComponent(slugOrId));
}

export interface DocumentRequest {
  /** Address of one part, such as `send-a`. The whole item when omitted. */
  part?: string;
  /** `updatedAt` of the item. Text already read for this version is reused. */
  version?: string;
  title?: string;
}

export async function fetchCatalogItemDocument(
  slugOrId: string,
  { part, version, title }: DocumentRequest = {}
): Promise<Record<string, unknown>> {
  const query = part ? `?part=${encodeURIComponent(part)}` : "";
  const path = `${encodeURIComponent(slugOrId)}/document${query}`;
  const key = version ? `${path} ${version}` : "";
  let text = documentCache.get(key);
  if (!text) {
    text = await readItem<DocumentText>(path);
    if (key) cacheDocument(key, text);
  }
  return agentTextToDocument(text.agentText, title);
}

export async function listCatalogCategories(
  kind?: ShareDocumentKind,
  forceRefresh = false
): Promise<CatalogCategory[]> {
  if (forceRefresh) invalidateCatalogCategoriesCache();
  if (!categoriesCache) {
    categoriesInflight ??= apiGet<{ categories: CatalogCategory[] }>(
      "/api/public/categories",
      "none"
    )
      .then((res) => {
        categoriesCache = res.categories;
        return res.categories;
      })
      .finally(() => {
        categoriesInflight = null;
      });
    await categoriesInflight;
  }
  const all = categoriesCache ?? [];
  return kind ? all.filter((c) => c.kind === kind) : all;
}

export async function createCatalogCategory(input: CreateCategoryInput): Promise<CatalogCategory> {
  const created = await apiSend<CatalogCategory>("POST", "/api/admin/categories", input);
  invalidateCatalogCategoriesCache();
  return created;
}

export async function updateCatalogCategory(
  id: string,
  input: UpdateCategoryInput
): Promise<CatalogCategory> {
  const updated = await apiSend<CatalogCategory>(
    "PUT",
    `/api/admin/categories/${encodeURIComponent(id)}`,
    input
  );
  invalidateCatalogCategoriesCache();
  return updated;
}

export async function deleteCatalogCategory(
  id: string,
  reassignTo?: string
): Promise<{ deleted: boolean; reassignedCount: number }> {
  const qs = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : "";
  const res = await apiSend<{ deleted: boolean; reassignedCount: number }>(
    "DELETE",
    `/api/admin/categories/${encodeURIComponent(id)}${qs}`
  );
  invalidateCatalogCategoriesCache();
  return res;
}

export async function saveCatalogItem(input: SaveCatalogInput): Promise<CatalogItemDetail> {
  const namedDoc = { ...input.doc, name: input.title.trim() || (input.doc.name as string) };
  return apiSend<CatalogItemDetail>("POST", "/api/items", {
    title: input.title.trim(),
    summary: input.summary.trim(),
    category: input.category.trim(),
    auditionNotes: input.auditionNotes ?? "",
    playHint: input.playHint ?? "",
    visibility: input.visibility,
    isOfficial: Boolean(input.isOfficial),
    isTutorial: Boolean(input.isTutorial),
    tutorialWorkspace: input.tutorialWorkspace?.trim() || undefined,
    tags: input.tags,
    agentText: documentToAgentText(namedDoc),
  });
}

function buildUpdatePayload(input: UpdateCatalogInput): Record<string, unknown> {
  const entries: [string, unknown][] = [
    ["title", input.title?.trim()],
    ["summary", input.summary?.trim()],
    ["category", input.category !== undefined ? input.category.trim() : undefined],
    ["auditionNotes", input.auditionNotes],
    ["playHint", input.playHint],
    ["visibility", input.visibility],
    ["isOfficial", input.isOfficial],
    ["isTutorial", input.isTutorial],
    ["tutorialWorkspace", input.tutorialWorkspace === null ? "" : input.tutorialWorkspace?.trim()],
    ["sortRank", input.sortRank],
    ["tags", input.tags],
  ];
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

export async function updateCatalogItem(
  id: string,
  input: UpdateCatalogInput
): Promise<CatalogItemDetail> {
  const payload = buildUpdatePayload(input);
  if (input.doc !== undefined) {
    payload.agentText = documentToAgentText(input.doc);
  }
  return apiSend<CatalogItemDetail>("PUT", `/api/items/${encodeURIComponent(id)}`, payload);
}

export async function deleteCatalogItem(id: string): Promise<void> {
  clearCatalogDocumentCache();
  await apiSend<void>("DELETE", `/api/items/${encodeURIComponent(id)}`);
}

export async function setCatalogItemStar(id: string, starred: boolean): Promise<StarResponse> {
  return apiSend<StarResponse>(
    starred ? "PUT" : "DELETE",
    `/api/items/${encodeURIComponent(id)}/star`
  );
}
