import type { CatalogQuery } from "../catalog/types";
import { isDocumentKind } from "../documents/documentKinds";
export function marketRootPath() {
  return "/seedbank";
}
export function defaultCatalogQuery(): CatalogQuery {
  return {
    q: "",
    author: undefined,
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
  const kind = params.get("kind");
  return {
    q: params.get("q") ?? "",
    kind: isDocumentKind(kind) ? kind : "all",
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

function putOptionalParam(params: URLSearchParams, key: string, value?: string): void {
  const clean = value?.trim();
  if (clean) params.set(key, clean);
}

function appendListParams(params: URLSearchParams, key: string, values?: string[]): void {
  for (const val of values ?? []) params.append(key, val);
}

function putIfNotDefault(
  params: URLSearchParams,
  key: string,
  value: string | undefined,
  defaultVal: string
): void {
  if (value && value !== defaultVal) params.set(key, value);
}

export function syncCatalogBrowseUrl(query: CatalogQuery, push = false): void {
  const params = new URLSearchParams();
  putOptionalParam(params, "q", query.q);
  putIfNotDefault(params, "kind", query.kind, "all");
  putOptionalParam(params, "category", query.category);
  putOptionalParam(params, "moduleCategory", query.moduleCategory);
  putOptionalParam(params, "moduleTag", query.moduleTag);
  if (query.hasControl !== undefined) params.set("hasControl", String(query.hasControl));
  if (query.isTutorial !== undefined) params.set("isTutorial", String(query.isTutorial));
  if (query.includeTutorials !== undefined) {
    params.set("includeTutorials", String(query.includeTutorials));
  }
  appendListParams(params, "tag", query.tags);
  appendListParams(params, "module", query.modules);
  appendListParams(params, "generator", query.generators);
  appendListParams(params, "control", query.controls);
  putIfNotDefault(params, "scope", query.scope, "all");
  putIfNotDefault(params, "sort", query.sort, "featured");
  const qs = params.toString();
  const base = marketRootPath();
  const url = qs ? `${base}?${qs}` : base;
  if (push) window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}
