import { queryClient } from "./queryClient";
import { invalidateCatalogItems } from "./client";
import { mutationOptions, queryOptions } from "@tanstack/react-query";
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

export const catalogTags = queryOptions({
  queryKey: ["tags"],
  queryFn: ({ signal }) => apiGet<{ tags: CatalogTag[] }>("/api/public/tags", "none", signal),
  staleTime: Infinity,
});

export const catalogModules = queryOptions({
  queryKey: ["modules"],
  queryFn: ({ signal }) => apiGet<CatalogModulesResponse>("/api/public/modules", "none", signal),
  staleTime: Infinity,
});

export const editTag = mutationOptions({
  mutationFn: async (
    input:
      | { create: CreateTagInput }
      | { id: string; update: UpdateTagInput }
      | { id: string; reassignTo?: string }
  ) => {
    if ("create" in input) {
      const created = await apiSend<CatalogTag>("POST", "/api/admin/tags", input.create);
      return `Added #${created.slug} in ${created.group}.`;
    }
    if ("update" in input) {
      const updated = await apiSend<CatalogTag>(
        "PUT",
        `/api/admin/tags/${encodeURIComponent(input.id)}`,
        input.update
      );
      return `Updated #${updated.slug}.`;
    }
    const qs = input.reassignTo ? `?reassignTo=${encodeURIComponent(input.reassignTo)}` : "";
    const res = await apiSend<{ reassignedCount: number }>(
      "DELETE",
      `/api/admin/tags/${encodeURIComponent(input.id)}${qs}`
    );
    return input.reassignTo
      ? `Merged into target tag (${res.reassignedCount} item(s) updated) and deleted.`
      : "Deleted tag.";
  },
  onSuccess: () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: catalogTags.queryKey }),
      invalidateCatalogItems(),
    ]),
});

export const editModuleCategory = mutationOptions({
  mutationFn: async (
    input:
      | { create: CreateModuleCategoryInput }
      | { id: string; update: UpdateModuleCategoryInput }
      | { id: string; reassignTo?: string }
  ) => {
    if ("create" in input) {
      await apiSend<ModuleCategory>("POST", "/api/admin/module-categories", input.create);
      return `Added module category "${input.create.name}".`;
    }
    if ("update" in input) {
      await apiSend<ModuleCategory>(
        "PUT",
        `/api/admin/module-categories/${encodeURIComponent(input.id)}`,
        input.update
      );
      return `Updated module category "${input.update.name}".`;
    }
    const qs = input.reassignTo ? `?reassignTo=${encodeURIComponent(input.reassignTo)}` : "";
    const res = await apiSend<{ reassignedCount: number }>(
      "DELETE",
      `/api/admin/module-categories/${encodeURIComponent(input.id)}${qs}`
    );
    return `Deleted module category (${res.reassignedCount} reassigned).`;
  },
  onSuccess: invalidateModuleMetadata,
});

export const editModuleTag = mutationOptions({
  mutationFn: async (
    input:
      | { create: CreateModuleTagInput }
      | { id: string; update: UpdateModuleTagInput }
      | { id: string }
  ) => {
    if ("create" in input) {
      const created = await apiSend<ModuleTag>("POST", "/api/admin/module-tags", input.create);
      return `Added module tag #${created.slug}.`;
    }
    if ("update" in input) {
      const updated = await apiSend<ModuleTag>(
        "PUT",
        `/api/admin/module-tags/${encodeURIComponent(input.id)}`,
        input.update
      );
      return `Updated module tag #${updated.slug}.`;
    }
    await apiSend<{ reassignedCount: number }>(
      "DELETE",
      `/api/admin/module-tags/${encodeURIComponent(input.id)}`
    );
    return "Deleted module tag.";
  },
  onSuccess: invalidateModuleMetadata,
});

export const editModuleMetadata = mutationOptions({
  mutationFn: ({ slug, ...input }: UpdateModuleMetaInput & { slug: string }) =>
    apiSend<CatalogModuleMeta>("PUT", `/api/admin/modules/${encodeURIComponent(slug)}`, input),
  onSuccess: invalidateModuleMetadata,
});

async function invalidateModuleMetadata() {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: catalogModules.queryKey }),
    invalidateCatalogItems(),
  ]);
}
