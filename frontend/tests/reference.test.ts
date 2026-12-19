import { test, expect } from "vitest";
import { reference } from "../src/documents/agentReference";
import { shareRegistryJson } from "../src/documents/shareSchema";

// Run `make reference` to rewrite the generated files after changing a module.
test("agent-reference.md matches the module registry", async () => {
  await expect(reference()).toMatchFileSnapshot("../public/agent-reference.md");
});

test("backend/schema/share-registry.json matches the binary codec registry", async () => {
  await expect(shareRegistryJson()).toMatchFileSnapshot("../../backend/schema/share-registry.json");
});
