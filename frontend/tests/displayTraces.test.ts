import { expect, test } from "vitest";
import { visualFeed } from "../src/audio/visualFeed";
import { Ensemble } from "../src/engine/ensemble";
import type { Session } from "../src/engine/model";
import { starterSession } from "../src/editor/starter";

const BLOCK = 128;

function traces(g: Session, perSample: boolean): unknown[] {
  const engine = new Ensemble(48000);
  engine.set(g);
  engine.running = true;
  const [part] = engine.parts;
  const feed = visualFeed(part, { ids: g.nodes.map((n) => n.id) });
  part.visuals = perSample ? { ...feed, sampleWatchBlock: undefined } : feed;
  const left = new Float32Array(BLOCK);
  const right = new Float32Array(BLOCK);
  const reports: unknown[] = [];
  for (let i = 1; i <= 1200; i++) {
    engine.render(left, right);
    if (i % 50 === 0) reports.push(structuredClone(part.visuals.read().panels));
  }
  return reports;
}

test("displays show their own signal while voices release", () => {
  const g = starterSession();
  expect(traces(structuredClone(g), false)).toEqual(traces(structuredClone(g), true));
});
