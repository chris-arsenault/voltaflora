import { expect, test } from "vitest";
import { TOUR_STOPS } from "../src/help/stops";
import { HELP_TOPICS, SHORTCUT_GROUPS, SHORTCUTS_TOPIC, searchHelp } from "../src/help/topics";

test("tour stops have unique ids, complete copy, and interactive try-it stops", () => {
  const ids = new Set<string>();
  for (const stop of TOUR_STOPS) {
    expect(ids.has(stop.id)).toBe(false);
    ids.add(stop.id);
    expect(stop.title.trim().length).toBeGreaterThan(3);
    expect(stop.text.trim().length).toBeGreaterThan(20);
  }
  expect(TOUR_STOPS[0].selector).toBe("");
  expect(TOUR_STOPS.slice(1).every((s) => s.selector.length > 0)).toBe(true);
  expect(TOUR_STOPS.some((s) => s.tryIt)).toBe(true);
  for (const expected of [
    "transport",
    "notes",
    "patching",
    "variations",
    "drums",
    "sends",
    "mixer",
    "roll",
    "patterns",
    "drum-steps",
    "automation",
    "scratchpad",
    "monitors",
    "files",
    "help",
  ]) {
    expect(ids.has(expected)).toBe(true);
  }
});

test("help search indexes guides and keyboard/pointer shortcuts with multi-word filtering", () => {
  expect(HELP_TOPICS.length).toBeGreaterThanOrEqual(6);
  expect(SHORTCUT_GROUPS.length).toBeGreaterThanOrEqual(3);
  expect(searchHelp("   ")).toEqual([]);
  expect(searchHelp("nonexistent-xyzzy-term")).toEqual([]);

  const microtonal = searchHelp("microtonal fold");
  expect(microtonal.length).toBeGreaterThan(0);
  expect(microtonal[0].topicId).toBe("sequence-patterns");

  const agent = searchHelp("agent-reference.md");
  expect(agent.some((hit) => hit.topicId === "files-sharing")).toBe(true);

  const shortcut = searchHelp("undo ctrl");
  expect(shortcut.some((hit) => hit.topicId === SHORTCUTS_TOPIC)).toBe(true);
});
