import { test, expect } from "vitest";
import { reference } from "../src/documents/agentReference";

// Run `make reference` to rewrite the file after changing a module.
test("agent-reference.md matches the module registry", async () => {
  await expect(reference()).toMatchFileSnapshot("../public/agent-reference.md");
});
