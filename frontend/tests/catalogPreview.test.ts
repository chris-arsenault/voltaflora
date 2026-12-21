import { queryClient } from "../src/catalog/queryClient";
import { afterEach, expect, test } from "vitest";
import {
  useCatalogAuth,
  hasVoltafloraAdminRole,
  isOidcCallbackUrl,
  onBeforeAuthRedirect,
  resetCatalogAuthForTests,
} from "../src/catalog/auth";
import {
  deleteCatalogItem,
  catalogDocument,
  catalogCategories,
  catalogPage,
  saveCatalogItem,
  setCatalogItemStar,
} from "../src/catalog/client";
import {
  buildMarketplaceItemUrl,
  buildUseInVoltafloraUrl,
  hasCatalogApi,
  hasCognitoAuth,
} from "../src/catalog/config";
import { documentToAgentText } from "../src/documents/agentGzip";
import { renderAuditionOffline } from "../src/library/listen";
import { buildDocumentAuditionPlan, parseAuditionNotes } from "../src/library/listenDocument";
import { installBank } from "../src/samples/sampleBanks";
import { banks } from "../src/samples/banks";
import { buildOfficialCatalogSeeds } from "./fixtures/officialCatalog";

function installSyntheticSampleBanks(): void {
  const rate = 24000;
  for (const [key, spec] of Object.entries(banks)) {
    let maxEnd = 0.5;
    for (const z of spec.zones) maxEnd = Math.max(maxEnd, z.start + z.duration + 0.05);
    const len = Math.ceil(maxEnd * rate);
    const wave = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      wave[i] = Math.sin(i * 0.09) * Math.exp(-(i % 6000) / 1800) * 0.6;
    }
    installBank(key, { rate, left: wave, right: wave });
  }
}

afterEach(() => {
  delete (globalThis as { window?: unknown }).window;
  resetCatalogAuthForTests();
  queryClient.clear();
});

test("runtime config builds Use in Voltaflora and Marketplace URLs cleanly", () => {
  (globalThis as { window?: unknown }).window = {
    location: { origin: "https://market.voltaflora.ahara.io", search: "", pathname: "/", hash: "" },
    __APP_CONFIG__: {
      apiBaseUrl: "https://api.voltaflora.ahara.io/",
      synthBaseUrl: "https://voltaflora.ahara.io/",
      marketBaseUrl: "https://market.voltaflora.ahara.io/",
      authIssuer: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool",
      authDomain: "auth.ahara.io",
      cognitoClientId: "client-123",
    },
  };
  expect(hasCatalogApi()).toBe(true);
  expect(hasCognitoAuth()).toBe(true);
  expect(buildUseInVoltafloraUrl("copper-bells-project")).toBe(
    "https://voltaflora.ahara.io/?open=copper-bells-project"
  );
  expect(
    buildUseInVoltafloraUrl("copper-bells-project", {
      part: "send-a",
      targetKind: "fx",
    })
  ).toBe("https://voltaflora.ahara.io/?open=copper-bells-project&part=send-a&target=fx");
  expect(buildMarketplaceItemUrl("copper-tape-echo")).toBe(
    "https://market.voltaflora.ahara.io/items/copper-tape-echo"
  );
  expect(isOidcCallbackUrl("?code=abc&state=%2F%3Fopen%3Ddaybreak")).toBe(true);
  expect(isOidcCallbackUrl("?open=daybreak")).toBe(false);

  let flushed = 0;
  const unsub = onBeforeAuthRedirect(() => {
    flushed++;
  });
  unsub();
  expect(flushed).toBe(0);
  resetCatalogAuthForTests();
  expect(useCatalogAuth.getState().configured).toBe(true);
  expect(useCatalogAuth.getState().isAdmin).toBe(false);

  const makeTok = (claims: Record<string, unknown>) =>
    `e30.${btoa(JSON.stringify(claims)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}.sig`;
  expect(hasVoltafloraAdminRole(makeTok({ ahara_roles: ["voltaflora:admin"] }))).toBe(true);
  expect(
    hasVoltafloraAdminRole(makeTok({ ahara_roles: ["sulion:admin", "voltaflora:member"] }))
  ).toBe(false);
  expect(hasVoltafloraAdminRole(makeTok({}))).toBe(false);
  expect(hasVoltafloraAdminRole(undefined)).toBe(false);
});

function createMockCatalogFetch(
  documents: Record<string, string>,
  requested: string[]
): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/public/categories")) {
      return new Response(
        JSON.stringify({
          categories: [
            { id: "c1", kind: "patch", name: "Bass", sortOrder: 10, itemCount: 3 },
            { id: "c2", kind: "kit", name: "Hybrid Kits", sortOrder: 30, itemCount: 1 },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.includes("/api/public/items?")) {
      return new Response(
        JSON.stringify({
          items: [{ slug: "saved-hybrid-kit", kind: "kit", title: "Saved Hybrid Kit" }],
          total: 1,
          facets: {
            kinds: [],
            categories: [],
            modules: [],
            generators: [],
            controls: [],
            tags: [],
          },
        }),
        { status: 200 }
      );
    }
    const path = url.split("/api/public/items/")[1];
    if (path && documents[path]) {
      requested.push(path);
      return new Response(JSON.stringify({ agentText: documents[path] }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: "unexpected" }), { status: 404 });
  }) as typeof fetch;
}

test("catalog client lists items, opens whole items and single parts, and guards mutations", async () => {
  const seeds = buildOfficialCatalogSeeds();
  const hybridSeed = seeds.find((s) => s.slug === "hybrid-modular-kit")!;
  const chorusSeed = seeds.find((s) => s.slug === "wide-ensemble-chorus")!;
  const requested: string[] = [];
  const origFetch = globalThis.fetch;

  (globalThis as { window?: unknown }).window = {
    location: { origin: "https://voltaflora.ahara.io", search: "", pathname: "/", hash: "" },
    __APP_CONFIG__: { apiBaseUrl: "https://api.voltaflora.ahara.io" },
  };
  globalThis.fetch = createMockCatalogFetch(
    {
      "saved-hybrid-kit/document": documentToAgentText(hybridSeed.doc),
      "saved-hybrid-kit/document?part=kit-bus": documentToAgentText(chorusSeed.doc),
    },
    requested
  );

  try {
    await expect(
      saveCatalogItem({
        title: "Saved Hybrid Kit",
        summary: "Test kit",
        category: "Hybrid Kits",
        visibility: "public",
        tags: ["hybrid"],
        doc: hybridSeed.doc,
      })
    ).rejects.toThrow(/Sign in/);

    const list = await queryClient.fetchQuery(catalogPage({ kind: "kit" }, null));
    expect(list.total).toBe(1);

    const { categories: allCats } = await queryClient.fetchQuery(catalogCategories);
    expect(allCats.filter((c) => c.kind === "patch").map((c) => c.name)).toEqual(["Bass"]);
    expect(allCats).toHaveLength(2);

    const doc = await queryClient.fetchQuery(catalogDocument("saved-hybrid-kit"));
    expect(doc.kind).toBe("kit");

    const part = "kit-bus";
    const fxDoc = await queryClient.fetchQuery(
      catalogDocument("saved-hybrid-kit", { part, title: "Chorus" })
    );
    expect(fxDoc.kind).toBe("fx");
    expect(fxDoc.name).toBe("Chorus");

    // The same version is read once. A newer version is read again.
    requested.length = 0;
    for (const version of ["1", "1", "2"])
      await queryClient.fetchQuery(catalogDocument("saved-hybrid-kit", { version }));
    expect(requested).toHaveLength(2);

    await expect(setCatalogItemStar("id-1", true)).rejects.toThrow(/Sign in/);
    await expect(deleteCatalogItem("id-1")).rejects.toThrow(/Sign in/);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("all 7 Voltaflora document kinds render non-silent stereo audio previews", () => {
  installSyntheticSampleBanks();
  const seeds = buildOfficialCatalogSeeds();
  const slugsByKind = [
    ["project", "copper-bells-project"],
    ["patch", "confluence"],
    ["fx", "cathedral-hall"],
    ["fx", "saturated-slapback"],
    ["kit", "hybrid-modular-kit"],
    ["sketch", "daybreak-sequence"],
    ["notes", "glasshouse-progression"],
    ["drums", "broken-studio-groove"],
  ] as const;

  for (const [expectedKind, slug] of slugsByKind) {
    const seed = seeds.find((s) => s.slug === slug)!;
    expect(seed.kind).toBe(expectedKind);
    const plan = buildDocumentAuditionPlan(seed.doc);
    const rendered = renderAuditionOffline(plan, 24000);
    expect(rendered.peak).toBeGreaterThan(1e-4);
    expect(rendered.left.some((v) => Math.abs(v) > 0.01)).toBe(true);
    expect(rendered.right.some((v) => Math.abs(v) > 0.01)).toBe(true);
  }

  // Custom 1-bar agent-syntax audition notes render cleanly for both patch and fx,
  // and out-of-bar notes are rejected in strict mode.
  const customPhrase =
    "Tempo 120\nPlay C3 at 0 for 4 velocity 0.9\nPlay G3 at 8 for 4 velocity 0.85";
  const parsed = parseAuditionNotes(customPhrase, true);
  expect(parsed.isCustom).toBe(true);
  expect(parsed.bpm).toBe(120);
  expect(parsed.notes).toHaveLength(2);
  expect(() => parseAuditionNotes("Play C4 at 12 for 6", true)).toThrow(/one 4\/4 bar/);

  const fxSeed = seeds.find((s) => s.slug === "cathedral-hall")!;
  const fxRendered = renderAuditionOffline(
    buildDocumentAuditionPlan(fxSeed.doc, customPhrase),
    24000
  );
  expect(fxRendered.peak).toBeGreaterThan(1e-4);
});
