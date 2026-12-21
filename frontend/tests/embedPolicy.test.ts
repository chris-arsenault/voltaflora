import { expect, test } from "vitest";
import type { RackConnection } from "../src/audio/protocol";
import { decomposeDocument } from "../src/documents/componentGraph";
import { blankRack } from "../src/documents/documents";
import {
  buildExerciseBlueprint,
  clampParamByPolicy,
  countEditableCapabilities,
  getParamAccess,
  isAnalogEditable,
  isBypassEditable,
  isModEditable,
  isPortEditable,
  type RackExercisePolicy,
} from "../src/embed";
import { make } from "../src/modules/modules";
import { banks, installBank, loadBanks } from "../src/samples/sampleBanks";

const SUBTRACTIVE_AGENT_TEXT = `Voltaflora patch 1 "Subtractive DSP Exercise"
Voices 4

Add osc as osc
Set osc.Wave to Saw
Add filter as filter
Set filter.Cutoff to 900
Set filter.Res to 0.35
Add env as env
Set env.Attack to 15
Set env.Decay to 260
Set env.Sustain to 0.4
Set env.Release to 220
Add vca as vca
Set vca.Level to 0.75

Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to filter.In
Connect filter.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument

Map env.Env to filter.Cutoff by 0.45
`;

test("defaults every parameter, socket, mod, analog, and bypass switch to locked", async () => {
  const bp = await buildExerciseBlueprint({ agentText: SUBTRACTIVE_AGENT_TEXT });
  expect(bp.title).toBe("Subtractive DSP Exercise");
  expect(bp.visibleIds).toEqual(["osc", "filter", "env", "vca"]);
  expect(bp.notePorts).toEqual(["Pitch", "Gate"]);
  expect(bp.terminalPort).toBe("strips.Main");

  expect(getParamAccess(undefined, "filter.Cutoff")).toEqual({
    editable: false,
    min: 0,
    max: 1,
  });
  expect(isPortEditable(undefined, "osc.Out")).toBe(false);
  expect(isAnalogEditable(undefined, "filter")).toBe(false);
  expect(isBypassEditable(undefined, "filter")).toBe(false);
  expect(
    isModEditable(undefined, {
      src: "env.Env",
      dest: "filter.Cutoff",
      depth: 0.45,
      curve: 1,
    })
  ).toBe(false);
  expect(countEditableCapabilities(undefined, bp.session.nodes)).toBe(0);
});

test("a lesson addresses modules by the names written in the patch", async () => {
  const agentText = SUBTRACTIVE_AGENT_TEXT.replaceAll("env", "fenv").replace(
    "Add fenv as fenv",
    "Add env as fenv\nAdd osc as osc2"
  );
  const policy = { modules: ["osc2", "fenv"] };
  const bp = await buildExerciseBlueprint({ agentText, policy });
  expect(bp.visibleIds).toEqual(["osc2", "fenv"]);
});

test("enforces allowlisted controls, normalized range clamps, module filtering, and Seedbank bundles", async () => {
  const baseBlueprint = await buildExerciseBlueprint({ agentText: SUBTRACTIVE_AGENT_TEXT });
  const patchDoc = {
    voltaflora: 1,
    kind: "patch",
    name: "Bundled Exercise",
    patch: baseBlueprint.session,
  };
  const bundle = await decomposeDocument(patchDoc);

  const policy: RackExercisePolicy = {
    modules: ["osc", "filter"],
    editable: {
      params: {
        "filter.Cutoff": [0.2, 0.75],
        "filter.Res": true,
      },
      wires: ["osc.Out", "filter.In"],
      mods: ["env.Env->filter.Cutoff"],
      analog: ["filter"],
      bypass: ["filter"],
    },
    inspect: ["scope", "spectrum"],
    style: "Bass",
  };

  const bp = await buildExerciseBlueprint({ bundle, policy });
  expect(bp.title).toBe("Bundled Exercise");
  expect(bp.visibleIds).toEqual(["osc", "filter"]);

  expect(getParamAccess(policy, "filter.Cutoff")).toEqual({
    editable: true,
    min: 0.2,
    max: 0.75,
  });
  expect(clampParamByPolicy(policy, "filter.Cutoff", 0.05)).toBeCloseTo(0.2, 5);
  expect(clampParamByPolicy(policy, "filter.Cutoff", 0.95)).toBeCloseTo(0.75, 5);
  expect(getParamAccess(policy, "filter.Res").editable).toBe(true);
  expect(getParamAccess(policy, "osc.Wave").editable).toBe(false);

  expect(isPortEditable(policy, "osc.Out")).toBe(true);
  expect(isPortEditable(policy, "filter.In")).toBe(true);
  expect(isPortEditable(policy, "vca.In")).toBe(false);
  expect(isAnalogEditable(policy, "filter")).toBe(true);
  expect(isAnalogEditable(policy, "osc")).toBe(false);
  expect(isBypassEditable(policy, "filter")).toBe(true);
  expect(
    isModEditable(policy, {
      src: "env.Env",
      dest: "filter.Cutoff",
      depth: 0.45,
      curve: 1,
    })
  ).toBe(true);
});

test("delivers cached sample banks independently to every mounted AudioWorklet connection", async () => {
  const bankKey = Object.keys(banks).find((k) => k !== "grand" && k !== "release")!;
  const pcm = new Float32Array(44100 * 4);
  pcm[0] = 0.5;
  installBank(bankKey, { rate: 44100, left: pcm, right: pcm });

  const session = blankRack("Multi-Worklet Sample Test");
  const sampler = make("sampler", "smp");
  sampler.sample = { bank: bankKey, version: 1, name: banks[bankKey].name };
  session.nodes.unshift(sampler);

  const postedA: unknown[] = [];
  const postedB: unknown[] = [];
  const workA: RackConnection = {
    context: { sampleRate: 48000 },
    port: { postMessage: (msg: unknown) => postedA.push(msg) },
  };
  const workB: RackConnection = {
    context: { sampleRate: 48000 },
    port: { postMessage: (msg: unknown) => postedB.push(msg) },
  };

  await loadBanks(session, workA);
  await loadBanks(session, workB);

  const hasTargetBank = (msgs: unknown[]) =>
    msgs.some(
      (m) => typeof m === "object" && m !== null && (m as { bank?: string }).bank === bankKey
    );

  expect(hasTargetBank(postedA)).toBe(true);
  expect(hasTargetBank(postedB)).toBe(true);
});
