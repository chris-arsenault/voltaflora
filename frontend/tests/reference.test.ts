import { test, expect } from "vitest";
import { agentRegistry, reference } from "../src/documents/agentReference";
import { gzipText, sha256HexFromText, toBase64Url } from "../src/documents/agentGzip";
import { composeDocument, type ComponentBundle } from "../src/documents/componentGraph";

// Run `make reference` to rewrite agent-reference.md and agent_registry.json after changing a module.
test("agent-reference.md matches the module registry", async () => {
  await expect(reference()).toMatchFileSnapshot("../public/agent-reference.md");
});

test("backend/schema/agent_registry.json matches the module registry", async () => {
  await expect(agentRegistry()).toMatchFileSnapshot("../../backend/schema/agent_registry.json");
});

test("composeDocument loads Rust-decomposed MCP project and send_fx components", async () => {
  const projectText = [
    'Voltaflora project 1 "MCP Roundtrip"',
    "Master volume 0.7",
    "",
    'Patch "Lead"',
    "Voices 4",
    "Add osc as lead",
    "Add env",
    "Add vca",
    "Connect note.Pitch to lead.Pitch",
    "Connect note.Gate to env.Gate",
    "Connect lead.Out to vca.In",
    "Connect env.Env to vca.CV",
    "Connect vca.Out to instrument",
    "Send A",
    "Add reverb as tail in A",
    "Set tail.Mix to 100%",
    "Set strips.MainSendA to 30%",
    "Connect Ain.Stereo to tail.In",
    "Connect tail.Out to Aout.In",
    "",
    'Sketch "Groove"',
    "Bars 1",
    "Tempo 118",
    "Meter 4/4",
    "Play C4 at 0 for 4 velocity 0.8",
    "",
  ].join("\n");

  const fxText = [
    'Voltaflora fx 1 "Send A"',
    "Add reverb as tail",
    "Set tail.Mix to 100%",
    "Connect fxin.Stereo to tail.In",
    "Connect tail.Out to fxout.In",
    "",
  ].join("\n");

  const fxSha = await sha256HexFromText(fxText);
  const projSha = await sha256HexFromText(projectText);
  const bundle: ComponentBundle = {
    version: 2,
    rootSha256: projSha,
    name: "MCP Roundtrip",
    components: [
      {
        sha256: fxSha,
        kind: "fx",
        ownBytesB64: toBase64Url(await gzipText(fxText)),
        rawSize: new TextEncoder().encode(fxText).byteLength,
        refs: [],
      },
      {
        sha256: projSha,
        kind: "project",
        ownBytesB64: toBase64Url(await gzipText(projectText)),
        rawSize: new TextEncoder().encode(projectText).byteLength,
        refs: [{ role: "send_fx", slot: 0, childSha256: fxSha }],
      },
    ],
  };

  const composedProject = await composeDocument(bundle);
  expect(composedProject.kind).toBe("project");
  expect(composedProject.name).toBe("MCP Roundtrip");

  const composedFx = await composeDocument(bundle, fxSha, "Send A");
  expect(composedFx.kind).toBe("fx");
  expect(composedFx.name).toBe("Send A");
});
