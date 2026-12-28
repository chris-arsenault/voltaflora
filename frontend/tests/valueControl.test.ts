import { expect, test } from "vitest";
import {
  FINE,
  KNOB_TRAVEL,
  faderDrag,
  keySteps,
  knobDrag,
  knobKey,
} from "../src/components/valueControl";

const at = (clientX: number, clientY: number, shiftKey = false) => ({ clientX, clientY, shiftKey });
const press = (key: string, extra = {}) => ({
  key,
  shiftKey: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  ...extra,
});

test("knobs rise up and right, fall down and left, and add both axes", () => {
  const quarter = KNOB_TRAVEL / 4;
  const after = (x: number, y: number) => knobDrag(at(0, 0), 0.5).move(at(x, y));
  expect(after(quarter, 0)).toBeCloseTo(0.75);
  expect(after(0, -quarter)).toBeCloseTo(0.75);
  expect(after(-quarter, 0)).toBeCloseTo(0.25);
  expect(after(0, quarter)).toBeCloseTo(0.25);
  expect(after(quarter / 2, -quarter / 2)).toBeCloseTo(0.75);
});

test("toggling Shift during a drag never moves the value", () => {
  const drag = knobDrag(at(0, 0), 0);
  const before = drag.move(at(100, 0));
  expect(drag.move(at(100, 0, true))).toBe(before);
  const fine = drag.move(at(108, 0, true));
  expect(fine - before).toBeCloseTo(8 / KNOB_TRAVEL / FINE);
  expect(drag.move(at(108, 0))).toBe(fine);
});

test("knobs respond at once when reversed past an end stop", () => {
  const drag = knobDrag(at(0, 0), 0.9);
  expect(drag.move(at(500, 0))).toBe(1);
  expect(drag.move(at(500 - KNOB_TRAVEL / 10, 0))).toBeCloseTo(0.9);
});

test("ranges scale travel, and span overrides it", () => {
  expect(knobDrag(at(0, 0), 0, { max: 100 }).move(at(KNOB_TRAVEL / 2, 0))).toBeCloseTo(50);
  const depth = knobDrag(at(0, 0), 0, { min: -1, max: 1, span: 1 });
  expect(depth.move(at(-KNOB_TRAVEL / 2, 0))).toBeCloseTo(-0.5);
});

test("faders ignore horizontal travel, follow the pointer past the ends, and snap", () => {
  const drag = faderDrag(at(0, 0), 0.5, { height: 100, snap: 0.8 });
  expect(drag.move(at(300, 0))).toBeCloseTo(0.5);
  expect(drag.move(at(300, -30.5))).toBeCloseTo(0.8);
  expect(drag.move(at(300, -90))).toBe(1);
  expect(drag.move(at(300, -60))).toBe(1);
  expect(drag.move(at(300, -40))).toBeCloseTo(0.9);
});

test("keys step, page, refine and reach the limits", () => {
  expect(knobKey(press("ArrowRight"), 0.5)).toBeCloseTo(0.51);
  expect(knobKey(press("ArrowDown"), 0.5)).toBeCloseTo(0.49);
  expect(knobKey(press("ArrowUp", { shiftKey: true }), 0.5)).toBeCloseTo(0.501);
  expect(knobKey(press("PageDown"), 0.5)).toBeCloseTo(0.4);
  expect(knobKey(press("Home"), 0.5, { min: 0.2 })).toBeCloseTo(0.2);
  expect(knobKey(press("End"), 0.5, { max: 0.8 })).toBeCloseTo(0.8);
  expect(knobKey(press("ArrowUp", { shiftKey: true }), 2, { max: 8, quantum: 1 })).toBe(3);
  expect(knobKey(press("a"), 0.5)).toBeNull();
  expect(keySteps(press("ArrowUp", { ctrlKey: true }))).toBeNull();
});
