import { expect, test } from "vitest";
import { buildDocumentPreviewModel } from "../src/seedbank/seedbankPreviewModel";

test("extracts topological module graph and caps large patches at 8 nodes", () => {
  const nodes = Array.from({ length: 11 }, (_, i) => ({
    id: `m${i}`,
    t: i % 2 === 0 ? "osc" : "filter",
    p: { freq: 440 + i * 10, res: 0.4 },
    scope: "voice",
  }));
  const wires = nodes.slice(0, -1).map((n, i) => [`${n.id}.Out`, `${nodes[i + 1].id}.In`]);
  const model = buildDocumentPreviewModel("patch", {
    patch: {
      nodes: [
        { id: "sendA", t: "sendin", p: {}, scope: "bus" },
        ...nodes,
        { id: "returnA", t: "sendout", p: {}, scope: "bus" },
        { id: "out", t: "out", p: {}, scope: "bus" },
      ],
      wires,
      mods: [],
    },
  });

  expect(model?.kind).toBe("patch");
  if (model?.kind !== "patch") return;
  expect(model.nodes).toHaveLength(8);
  expect(model.totalNodes).toBe(11);
  expect(model.hiddenNodes).toBe(3);
  expect(model.cables.length).toBeGreaterThan(0);
  expect(model.nodes[0].col).toBeLessThan(model.nodes[model.nodes.length - 1].col);
});

test("extracts notes piano roll and caps visible window at 4 bars", () => {
  const model = buildDocumentPreviewModel("notes", {
    notes: {
      bars: 8,
      meter: [4, 4],
      notes: [
        [0, 60, 1, 0.9],
        [4, 67, 0.5, 0.7],
        [20, 72, 1, 0.8], // beyond bar 4
      ],
    },
  });

  expect(model?.kind).toBe("notes");
  if (model?.kind !== "notes") return;
  expect(model.visibleBars).toBe(4);
  expect(model.totalBars).toBe(8);
  expect(model.totalNotes).toBe(3);
  expect(model.notes).toHaveLength(2);
  expect(model.lowLabel).toMatch(/^[A-G]#?-?\d$/);
});

test("extracts drum rows, kit pads, and arrangement lanes", () => {
  const drums = buildDocumentPreviewModel("drums", {
    drums: {
      drums: [
        { sound: 0, division: "1/16", hits: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0] },
        { sound: 1, division: "1/16", hits: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0] },
      ],
    },
  });
  expect(drums?.kind).toBe("drums");
  if (drums?.kind === "drums") {
    expect(drums.rows).toHaveLength(2);
    expect(drums.rows[0].label).toBe("Kick");
    expect(drums.stepCount).toBe(16);
  }

  const kit = buildDocumentPreviewModel("kit", {
    kit: {
      pads: [
        {
          patch: { name: "Kick 808", nodes: [{ id: "k", t: "kick", p: {}, scope: "voice" }] },
          choke: 0,
          level: 0.9,
        },
        {
          patch: { name: "HiHat", nodes: [{ id: "s", t: "sampler", p: {}, scope: "voice" }] },
          choke: 1,
          level: 0.7,
        },
      ],
      bus: { nodes: [{ id: "c", t: "comp", p: {}, scope: "bus" }] },
    },
  });
  expect(kit?.kind).toBe("kit");
  if (kit?.kind === "kit") {
    expect(kit.pads).toHaveLength(16);
    expect(kit.activePads).toBe(2);
    expect(kit.pads[0].mode).toBe("synth");
    expect(kit.pads[1].mode).toBe("sample");
    expect(kit.pads[1].choke).toBe(1);
    expect(kit.hasBusFx).toBe(true);
  }

  const project = buildDocumentPreviewModel("project", {
    project: {
      name: "Daybreak",
      bpm: 104,
      bars: 2,
      meter: [4, 4],
      notes: [
        [
          [0, 60, 1, 0.8],
          [4, 64, 1, 0.8],
        ],
      ],
      drums: [{ sound: 0, division: "1/16", hits: [1, 0, 0, 0] }],
      fx: { a: { nodes: [{ id: "d", t: "syncdelay", p: {}, scope: "bus" }] } },
    },
  });
  expect(project?.kind).toBe("project");
  if (project?.kind === "project") {
    expect(project.bpm).toBe(104);
    expect(project.lanes.length).toBeGreaterThanOrEqual(2);
    expect(project.sendNames).toContain("Send A");
  }
});
