import { expect, test } from "vitest";
import {
  backup,
  reviewBackup,
  storageKey,
  starKey,
  soundKey,
  projectKey,
} from "../src/documents/libraryBackup";
import { scratchKey } from "../src/documents/recovery";
import { documentOf } from "../src/documents/documents";
import { bloom } from "../src/library/sketch";

class StorageStub {
  values = new Map<string, string>();
  full = false;
  getItem(key: string) {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    if (this.full && key === starKey) throw Error("quota");
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}
const session = bloom();
const project = documentOf(session, "project", "Working copy");
test("backup includes named saves, legacy projects and instruments, favorites and recovery only", () => {
  const source = new StorageStub();
  source.setItem(storageKey, JSON.stringify([documentOf(session, "kit")]));
  source.setItem(starKey, '["Piano"]');
  source.setItem(soundKey, JSON.stringify([{ ...session, label: "Legacy voice" }]));
  source.setItem(projectKey, JSON.stringify([session]));
  source.setItem(scratchKey, JSON.stringify({ ...project, name: "Recovered" }));
  source.setItem("foreign", "unrelated");
  const data = backup(source, project);
  expect(data).not.toContain("unrelated");
  const target = new StorageStub();
  target.setItem(starKey, '["Synth"]');
  target.setItem(scratchKey, "original");
  target.setItem(storageKey, JSON.stringify([{ ...project, volume: 0.1234 }]));
  const prior = new Map(target.values);
  const pending = reviewBackup(target, session, data);
  expect(target.values).toEqual(prior);
  expect(pending.files).toBe(5);
  pending.apply();
  expect(target.getItem(scratchKey)).toBe("original");
  expect(target.getItem(starKey)).toBe('["Synth","Piano"]');
  expect(target.getItem(storageKey)).toContain("Working copy (imported 1)");
  expect(target.getItem(storageKey)).toContain("Legacy voice");
  expect(reviewBackup(target, session, data).files).toBe(0);
});
test("quota errors, invalid files and stale reviews leave existing saves alone", () => {
  const target = new StorageStub();
  const raw = backup(target, project);
  expect(() => reviewBackup(target, session, backup(target, {}))).toThrow();
  target.full = true;
  expect(() => reviewBackup(target, session, raw).apply()).toThrow("quota");
  expect(target.values.size).toBe(0);
  const proposal = reviewBackup(target, session, raw);
  target.setItem(storageKey, "[]");
  expect(() => proposal.apply()).toThrow("changed");
  expect(target.getItem(storageKey)).toBe("[]");
});
