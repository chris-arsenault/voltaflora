import { expect, test } from "vitest";
import { types } from "../src/modules/modules";
import { MODULE_TYPES } from "../src/documents/shareRegistry";
import { bloom } from "./fixtures/presets";
import { readDocument, describe } from "../src/documents/recipe";
import { documentOf, prepare } from "../src/documents/documents";
import documents from "./fixtures/documents.json";

test("registered module IDs cover the share registry", () => {
  expect(Object.keys(types)).toEqual(expect.arrayContaining([...MODULE_TYPES]));
});
test.each(documents)("opens and round trips v1 $kind JSON and text", ({ kind, json, text }) => {
  for (const data of [JSON.stringify(json), text]) {
    const original = readDocument(data);
    const first = prepare(bloom(), original);
    const saved = documentOf(first.g, kind, original.name, first.alternate, first.bank);
    const second = prepare(bloom(), readDocument(JSON.stringify(saved)));
    expect(documentOf(second.g, kind, original.name, second.alternate, second.bank)).toEqual(saved);
    expect(
      readDocument(describe(first.g, kind, original.name, first.alternate, first.bank)).kind
    ).toBe(kind);
  }
});
