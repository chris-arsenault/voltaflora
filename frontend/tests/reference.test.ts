import { test, expect } from "vitest";
import { agentRegistry, reference } from "../src/documents/agentReference";

// Run `make reference` to rewrite agent-reference.md and agent_registry.json after changing a module.
test("agent-reference.md matches the module registry", async () => {
  await expect(reference()).toMatchFileSnapshot("../public/agent-reference.md");
});

test("backend/schema/agent_registry.json matches the module registry", async () => {
  await expect(agentRegistry()).toMatchFileSnapshot("../../backend/schema/agent_registry.json");
});
