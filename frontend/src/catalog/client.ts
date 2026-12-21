import {
  composeDocument,
  decomposeDocument,
  type ComponentBundle,
} from "../documents/componentGraph";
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
  SaveCatalogInput,
  StarResponse,
  UpdateCatalogInput,
  UpdateCategoryInput,
  UserProfile,
} from "./types";

const bundleCache = new Map<string, ComponentBundle>();
let categoriesCache: CatalogCategory[] | null = null;
let categoriesInflight: Promise<CatalogCategory[]> | null = null;

export function clearCatalogBundleCache(): void {
  bundleCache.clear();
  categoriesCache = null;
  categoriesInflight = null;
  invalidateCatalogTaxonomyCaches();
}

export function invalidateCatalogCategoriesCache(): void {
  categoriesCache = null;
  categoriesInflight = null;
}

function setCachedBundle(key: string, bundle: ComponentBundle): void {
  if (bundleCache.size > 64) {
    const oldest = bundleCache.keys().next().value;
    if (oldest) bundleCache.delete(oldest);
  }
  bundleCache.set(key, bundle);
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

export async function getCatalogItemDetail(slugOrId: string): Promise<CatalogItemDetail> {
  const enc = encodeURIComponent(slugOrId);
  const token = await readAccessToken();
  if (token) {
    try {
      return await apiGet<CatalogItemDetail>(`/api/items/${enc}`, "required");
    } catch (err) {
      if (err instanceof CatalogApiError && err.status === 401) {
        return apiGet<CatalogItemDetail>(`/api/public/items/${enc}`, "none");
      }
      throw err;
    }
  }
  return apiGet<CatalogItemDetail>(`/api/public/items/${enc}`, "none");
}

export async function fetchCatalogItemBundle(
  slugOrId: string,
  expectedSha256?: string
): Promise<ComponentBundle> {
  const cacheKey = expectedSha256 ? `item:${slugOrId}:${expectedSha256}` : "";
  if (cacheKey && bundleCache.has(cacheKey)) {
    return bundleCache.get(cacheKey)!;
  }
  const enc = encodeURIComponent(slugOrId);
  const token = await readAccessToken();
  let bundle: ComponentBundle;
  if (token) {
    try {
      bundle = await apiGet<ComponentBundle>(`/api/items/${enc}/bundle`, "required");
    } catch (err) {
      if (err instanceof CatalogApiError && err.status === 401) {
        bundle = await apiGet<ComponentBundle>(`/api/public/items/${enc}/bundle`, "none");
      } else {
        throw err;
      }
    }
  } else {
    bundle = await apiGet<ComponentBundle>(`/api/public/items/${enc}/bundle`, "none");
  }
  const resolvedKey = `item:${slugOrId}:${bundle.rootSha256}`;
  setCachedBundle(resolvedKey, bundle);
  setCachedBundle(`sha:${bundle.rootSha256}`, bundle);
  return bundle;
}

export async function fetchCatalogItemDocument(
  slugOrId: string,
  options?: { expectedSha256?: string; titleOverride?: string }
): Promise<Record<string, unknown>> {
  const bundle = await fetchCatalogItemBundle(slugOrId, options?.expectedSha256);
  return composeDocument(bundle, bundle.rootSha256, options?.titleOverride ?? bundle.name);
}

export async function fetchSubComponentDocument(
  sha256: string,
  displayName?: string
): Promise<Record<string, unknown>> {
  const cacheKey = `sha:${sha256}`;
  let bundle = bundleCache.get(cacheKey);
  if (!bundle) {
    const enc = encodeURIComponent(sha256);
    const token = await readAccessToken();
    if (token) {
      try {
        bundle = await apiGet<ComponentBundle>(`/api/components/${enc}/bundle`, "required");
      } catch (err) {
        if (err instanceof CatalogApiError && err.status === 401) {
          bundle = await apiGet<ComponentBundle>(`/api/public/components/${enc}/bundle`, "none");
        } else {
          throw err;
        }
      }
    } else {
      bundle = await apiGet<ComponentBundle>(`/api/public/components/${enc}/bundle`, "none");
    }
    setCachedBundle(cacheKey, bundle);
  }
  return composeDocument(bundle, sha256, displayName ?? bundle.name);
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
  const bundle = await decomposeDocument(namedDoc);
  const created = await apiSend<CatalogItemDetail>("POST", "/api/items", {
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
    bundle,
  });
  setCachedBundle(`item:${created.item.slug}:${bundle.rootSha256}`, bundle);
  setCachedBundle(`sha:${bundle.rootSha256}`, bundle);
  return created;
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
    payload.bundle = await decomposeDocument(input.doc);
  }
  return apiSend<CatalogItemDetail>("PUT", `/api/items/${encodeURIComponent(id)}`, payload);
}

export async function deleteCatalogItem(id: string): Promise<void> {
  clearCatalogBundleCache();
  await apiSend<void>("DELETE", `/api/items/${encodeURIComponent(id)}`);
}

export async function setCatalogItemStar(id: string, starred: boolean): Promise<StarResponse> {
  return apiSend<StarResponse>(
    starred ? "PUT" : "DELETE",
    `/api/items/${encodeURIComponent(id)}/star`
  );
}
