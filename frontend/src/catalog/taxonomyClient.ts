import { apiGet, apiSend } from "./api";
import type {
  CatalogModuleMeta,
  CatalogModulesResponse,
  CatalogTag,
  CreateModuleCategoryInput,
  CreateModuleTagInput,
  CreateTagInput,
  ModuleCategory,
  ModuleTag,
  UpdateModuleCategoryInput,
  UpdateModuleMetaInput,
  UpdateModuleTagInput,
  UpdateTagInput,
} from "./types";

let tagsCache: CatalogTag[] | null = null;
let tagsInflight: Promise<CatalogTag[]> | null = null;
let modulesCache: CatalogModulesResponse | null = null;
let modulesInflight: Promise<CatalogModulesResponse> | null = null;

export function invalidateCatalogTaxonomyCaches(): void {
  tagsCache = null;
  tagsInflight = null;
  modulesCache = null;
  modulesInflight = null;
}

export async function listCatalogTags(forceRefresh = false): Promise<CatalogTag[]> {
  if (forceRefresh) {
    tagsCache = null;
    tagsInflight = null;
  }
  if (!tagsCache) {
    tagsInflight ??= apiGet<{ tags: CatalogTag[] }>("/api/public/tags", "none")
      .then((res) => {
        tagsCache = res.tags;
        return res.tags;
      })
      .finally(() => {
        tagsInflight = null;
      });
    await tagsInflight;
  }
  return tagsCache ?? [];
}

export async function createCatalogTag(input: CreateTagInput): Promise<CatalogTag> {
  const created = await apiSend<CatalogTag>("POST", "/api/admin/tags", input);
  tagsCache = null;
  return created;
}

export async function updateCatalogTag(id: string, input: UpdateTagInput): Promise<CatalogTag> {
  const updated = await apiSend<CatalogTag>(
    "PUT",
    `/api/admin/tags/${encodeURIComponent(id)}`,
    input
  );
  tagsCache = null;
  return updated;
}

export async function deleteCatalogTag(
  id: string,
  reassignTo?: string
): Promise<{ deleted: boolean; reassignedCount: number }> {
  const qs = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : "";
  const res = await apiSend<{ deleted: boolean; reassignedCount: number }>(
    "DELETE",
    `/api/admin/tags/${encodeURIComponent(id)}${qs}`
  );
  tagsCache = null;
  return res;
}

export async function listCatalogModules(forceRefresh = false): Promise<CatalogModulesResponse> {
  if (forceRefresh) {
    modulesCache = null;
    modulesInflight = null;
  }
  if (!modulesCache) {
    modulesInflight ??= apiGet<CatalogModulesResponse>("/api/public/modules", "none")
      .then((res) => {
        modulesCache = res;
        return res;
      })
      .finally(() => {
        modulesInflight = null;
      });
    await modulesInflight;
  }
  return modulesCache ?? { modules: [], categories: [], tags: [] };
}

export async function createModuleCategory(
  input: CreateModuleCategoryInput
): Promise<ModuleCategory> {
  const created = await apiSend<ModuleCategory>("POST", "/api/admin/module-categories", input);
  modulesCache = null;
  return created;
}

export async function updateModuleCategory(
  id: string,
  input: UpdateModuleCategoryInput
): Promise<ModuleCategory> {
  const updated = await apiSend<ModuleCategory>(
    "PUT",
    `/api/admin/module-categories/${encodeURIComponent(id)}`,
    input
  );
  modulesCache = null;
  return updated;
}

export async function deleteModuleCategory(
  id: string,
  reassignTo?: string
): Promise<{ deleted: boolean; reassignedCount: number }> {
  const qs = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : "";
  const res = await apiSend<{ deleted: boolean; reassignedCount: number }>(
    "DELETE",
    `/api/admin/module-categories/${encodeURIComponent(id)}${qs}`
  );
  modulesCache = null;
  return res;
}

export async function createModuleTag(input: CreateModuleTagInput): Promise<ModuleTag> {
  const created = await apiSend<ModuleTag>("POST", "/api/admin/module-tags", input);
  modulesCache = null;
  return created;
}

export async function updateModuleTag(
  id: string,
  input: UpdateModuleTagInput
): Promise<ModuleTag> {
  const updated = await apiSend<ModuleTag>(
    "PUT",
    `/api/admin/module-tags/${encodeURIComponent(id)}`,
    input
  );
  modulesCache = null;
  return updated;
}

export async function deleteModuleTag(
  id: string,
  reassignTo?: string
): Promise<{ deleted: boolean; reassignedCount: number }> {
  const qs = reassignTo ? `?reassignTo=${encodeURIComponent(reassignTo)}` : "";
  const res = await apiSend<{ deleted: boolean; reassignedCount: number }>(
    "DELETE",
    `/api/admin/module-tags/${encodeURIComponent(id)}${qs}`
  );
  modulesCache = null;
  return res;
}

export async function updateModuleMeta(
  slug: string,
  input: UpdateModuleMetaInput
): Promise<CatalogModuleMeta> {
  const updated = await apiSend<CatalogModuleMeta>(
    "PUT",
    `/api/admin/modules/${encodeURIComponent(slug)}`,
    input
  );
  modulesCache = null;
  return updated;
}
