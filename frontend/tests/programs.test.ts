import { describe, expect, test } from "vitest";
import { Ensemble, project } from "../src/engine/ensemble";
import type { Session } from "../src/engine/model";
import { compileSession, type SessionPrograms } from "../src/engine/programs";
import { make } from "../src/modules/modules";
import { factory } from "./fixtures/presets";

const SR = 48000;

function session(): Session {
  const g = project(factory());
  g.nodes.push(make("convolver", "room"), make("sampler", "keys"));
  g.wires.push(["note.Pitch", "keys.Pitch"], ["note.Trigger", "keys.Trigger"]);
  return g;
}

function render(g: Session, programs?: SessionPrograms): Float32Array {
  const engine = new Ensemble(SR);
  engine.set(structuredClone(g), programs);
  engine.running = true;
  const left = new Float32Array(SR / 4);
  engine.render(left, new Float32Array(left.length));
  expect(left.some((x) => Math.abs(x) > 1e-3)).toBe(true);
  return left;
}

describe("session programs", () => {
  test("sound the same after crossing threads", () => {
    const g = session();
    const posted = structuredClone(compileSession(g, SR));
    expect(render(g, posted)).toEqual(render(g));
  });

  test("are reused for parts whose structure did not change", () => {
    const g = session();
    const before = compileSession(g, SR);
    g.wires = g.wires.slice(0, -1);
    const after = compileSession(g, SR, before);
    const changed = Object.keys(after).filter((place) => after[place] !== before[place]);
    expect(changed).toEqual(["inst0"]);
  });

  test("pick up controls moved since they were compiled", () => {
    const g = session();
    const stale = compileSession(g, SR);
    for (const n of g.nodes) for (const k in n.p) n.p[k] = n.p[k] * 0.8 + 0.1;
    for (const m of g.mods) m.depth *= 0.5;
    expect(render(g, stale)).toEqual(render(g));
  });

  test("are required for every part when supplied", () => {
    expect(() => render(session(), {})).toThrow("No compiled program for inst0.");
  });
});
