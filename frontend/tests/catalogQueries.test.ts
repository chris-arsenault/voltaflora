import { MutationObserver, InfiniteQueryObserver, isCancelledError } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  catalogBrowse,
  catalogCategories,
  catalogDetail,
  editCategory,
  invalidateCatalogItems,
  invalidatePublishedItems,
} from "../src/catalog/client";
import { queryClient } from "../src/catalog/queryClient";
import * as auth from "../src/catalog/auth";

beforeEach(() => {
  vi.stubGlobal("window", {
    location: { origin: "https://studio.test" },
    __APP_CONFIG__: { apiBaseUrl: "https://catalog.test" },
  });
});

afterEach(() => {
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("Seedbank requests the next offset only on demand and stops at the total", async () => {
  const offsets: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const params = new URL(url).searchParams;
    expect(params.get("kind")).toBe("fx");
    const offset = params.get("offset")!;
    offsets.push(offset);
    return Response.json({ items: [{ id: offset }], total: 2 });
  });
  const observer = new InfiniteQueryObserver(
    queryClient,
    catalogBrowse({ kind: "fx", limit: 1 }, null)
  );
  await observer.refetch();
  expect(observer.getCurrentResult().hasNextPage).toBe(true);
  expect(offsets).toEqual(["0"]);
  const second = await observer.fetchNextPage();
  expect(second.hasNextPage).toBe(false);
  expect(second.data?.pages).toHaveLength(2);
  expect(offsets).toEqual(["0", "1"]);
});

test("cancelling a detail query aborts the HTTP request", async () => {
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        signal = init.signal!;
        signal.addEventListener("abort", () => reject(signal?.reason));
      })
  );
  const detail = catalogDetail("bright", null);
  const pending = queryClient.fetchQuery(detail).catch((err: unknown) => err);
  await vi.waitFor(() => expect(signal).toBeDefined());
  await queryClient.cancelQueries({ queryKey: detail.queryKey });
  expect(isCancelledError(await pending)).toBe(true);
  expect(signal?.aborted).toBe(true);
  expect(queryClient.getQueryData(detail.queryKey)).toBeUndefined();
});

test("catalog invalidation leaves inactive queries idle and refreshes changed vocabulary on demand", async () => {
  const fetch = vi.fn(async () => Response.json({ categories: [] }));
  vi.stubGlobal("fetch", fetch);
  await Promise.all([
    queryClient.fetchQuery(catalogCategories),
    queryClient.fetchQuery(catalogCategories),
  ]);
  await invalidateCatalogItems();
  await queryClient.fetchQuery(catalogCategories);
  expect(fetch).toHaveBeenCalledTimes(1);
  await invalidatePublishedItems();
  expect(fetch).toHaveBeenCalledTimes(1);
  await queryClient.fetchQuery(catalogCategories);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("an admin category merge invalidates the vocabulary, list and detail without speculative reads", async () => {
  vi.spyOn(auth, "readAccessToken").mockResolvedValue("test-access-token");
  const fetch = vi.fn(async () => Response.json({ reassignedCount: 2 }));
  vi.stubGlobal("fetch", fetch);
  const keys = [
    catalogCategories.queryKey,
    catalogBrowse({ kind: "fx" }, null).queryKey,
    catalogDetail("echo", null).queryKey,
  ];
  for (const queryKey of keys) queryClient.getQueryCache().build(queryClient, { queryKey });
  const merge = new MutationObserver(queryClient, editCategory);
  await merge.mutate({ id: "old name", reassignTo: "new name" });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(
    "https://catalog.test/api/admin/categories/old%20name?reassignTo=new%20name",
    expect.objectContaining({ method: "DELETE" })
  );
  for (const key of keys) expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
});
