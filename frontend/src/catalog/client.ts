import { agentTextToDocument, documentToAgentText } from "../documents/agentGzip";
import { mutationOptions, queryOptions, infiniteQueryOptions } from "@tanstack/react-query";
import { apiGet, apiSend, CatalogApiError } from "./api";
import { readAccessToken, useCatalogAuth } from "./auth";
import { queryClient } from "./queryClient";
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
} from "./types";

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

async function readPage(query: CatalogQuery, signal: AbortSignal): Promise<CatalogListResponse> {
  const qs = buildQueryString(query);
  const token = await readAccessToken();
  if (token) {
    try {
      return await apiGet<CatalogListResponse>(`/api/items${qs}`, "required", signal);
    } catch (err) {
      if (
        err instanceof CatalogApiError &&
        err.status === 401 &&
        query.scope !== "mine" &&
        query.scope !== "starred"
      ) {
        return apiGet<CatalogListResponse>(`/api/public/items${qs}`, "none", signal);
      }
      throw err;
    }
  }
  return apiGet<CatalogListResponse>(`/api/public/items${qs}`, "none", signal);
}

/** Reads an item as its viewer, falling back to what everyone may see. */
async function readItem<T>(path: string, signal: AbortSignal): Promise<T> {
  if (await readAccessToken()) {
    try {
      return await apiGet<T>(`/api/items/${path}`, "required", signal);
    } catch (err) {
      if (!(err instanceof CatalogApiError && err.status === 401)) throw err;
    }
  }
  return apiGet<T>(`/api/public/items/${path}`, "none", signal);
}

export function catalogPage(query: CatalogQuery, viewer: string | null) {
  return queryOptions({
    queryKey: ["items", "page", viewer, query],
    queryFn: ({ signal }) => readPage(query, signal),
  });
}

export function catalogBrowse(query: CatalogQuery, viewer: string | null) {
  return infiniteQueryOptions({
    queryKey: ["items", "browse", viewer, query],
    queryFn: ({ signal, pageParam }) => readPage({ ...query, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: (page, _pages, offset) => {
      const next = offset + page.items.length;
      return page.items.length && next < page.total ? next : undefined;
    },
  });
}

export function catalogDetail(slugOrId: string, viewer: string | null) {
  return queryOptions({
    queryKey: ["detail", viewer, slugOrId],
    queryFn: ({ signal }) => readItem<CatalogItemDetail>(encodeURIComponent(slugOrId), signal),
  });
}

export interface DocumentRequest {
  /** Address of one part, such as `send-a`. The whole item when omitted. */
  part?: string;
  /** `updatedAt` of the item. Text already read for this version is reused. */
  version?: string;
  title?: string;
}

export function catalogDocument(slugOrId: string, { part, version, title }: DocumentRequest = {}) {
  const query = part ? `?part=${encodeURIComponent(part)}` : "";
  const path = `${encodeURIComponent(slugOrId)}/document${query}`;
  return queryOptions({
    queryKey: ["document", useCatalogAuth.getState().sub, slugOrId, part, version, title],
    staleTime: version ? Infinity : 0,
    queryFn: async ({ signal }) => {
      const text = await readItem<DocumentText>(path, signal);
      return agentTextToDocument(text.agentText, title);
    },
  });
}

export const catalogCategories = queryOptions({
  queryKey: ["categories"],
  queryFn: ({ signal }) =>
    apiGet<{ categories: CatalogCategory[] }>("/api/public/categories", "none", signal),
  staleTime: Infinity,
});

export const editCategory = mutationOptions({
  mutationFn: async (
    input:
      | { create: CreateCategoryInput }
      | { id: string; update: UpdateCategoryInput }
      | { id: string; reassignTo?: string }
  ) => {
    if ("create" in input) {
      await apiSend<CatalogCategory>("POST", "/api/admin/categories", input.create);
      return `Added "${input.create.name}".`;
    }
    if ("update" in input) {
      await apiSend<CatalogCategory>(
        "PUT",
        `/api/admin/categories/${encodeURIComponent(input.id)}`,
        input.update
      );
      return `Updated "${input.update.name}".`;
    }
    const qs = input.reassignTo ? `?reassignTo=${encodeURIComponent(input.reassignTo)}` : "";
    const res = await apiSend<{ reassignedCount: number }>(
      "DELETE",
      `/api/admin/categories/${encodeURIComponent(input.id)}${qs}`
    );
    return res.reassignedCount > 0
      ? `Deleted category and moved ${res.reassignedCount} item(s).`
      : "Deleted category.";
  },
  onSuccess: () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: catalogCategories.queryKey }),
      invalidateCatalogItems(),
    ]),
});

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

export async function updateCatalogItem(
  id: string,
  { doc, title, summary, category, tutorialWorkspace, ...changes }: UpdateCatalogInput
): Promise<CatalogItemDetail> {
  return apiSend<CatalogItemDetail>("PUT", `/api/items/${encodeURIComponent(id)}`, {
    ...changes,
    title: title?.trim(),
    summary: summary?.trim(),
    category: category?.trim(),
    tutorialWorkspace: tutorialWorkspace === null ? "" : tutorialWorkspace?.trim(),
    agentText: doc === undefined ? undefined : documentToAgentText(doc),
  });
}

export async function deleteCatalogItem(id: string): Promise<void> {
  await apiSend<void>("DELETE", `/api/items/${encodeURIComponent(id)}`);
}

export async function setCatalogItemStar(id: string, starred: boolean): Promise<StarResponse> {
  return apiSend<StarResponse>(
    starred ? "PUT" : "DELETE",
    `/api/items/${encodeURIComponent(id)}/star`
  );
}

export async function invalidateCatalogItems() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["items"] }),
    queryClient.invalidateQueries({ queryKey: ["detail"] }),
  ]);
}

export async function invalidatePublishedItems() {
  await Promise.all([
    invalidateCatalogItems(),
    queryClient.invalidateQueries({ queryKey: ["categories"] }),
    queryClient.invalidateQueries({ queryKey: ["tags"] }),
    queryClient.invalidateQueries({ queryKey: ["modules"] }),
    queryClient.invalidateQueries({ queryKey: ["document"] }),
  ]);
}
