import type { Session, Patch } from "../engine/model";
import { documentOf, prepare } from "./documents";

// One browser-local working copy, independent of named saves.
export const scratchKey = "voltaflora-scratch-1";
export function recovery(
  current: () => { g: Session; alternate: Patch | null; bank: string; patchOriginals?: string[] },
  warn: (message: string) => void,
  storage: () => Pick<Storage, "getItem" | "setItem"> = () => localStorage
) {
  let timer: ReturnType<typeof setTimeout> | undefined,
    last: string | undefined,
    blocked = false,
    failed = false;
  function read() {
    try {
      const data = storage().getItem(scratchKey);
      if (!data) return;
      const doc = JSON.parse(data);
      if (doc.kind !== "project") throw Error("Invalid scratch");
      const patchOriginals: string[] = Array.isArray(doc.patchOriginals) ? doc.patchOriginals : [];
      return { ...prepare(current().g, doc), patchOriginals };
    } catch {
      blocked = true;
      warn("Could not restore local work. Autosave paused to protect the previous copy.");
    }
  }
  function serialize() {
    const { g, alternate, bank, patchOriginals } = current();
    return JSON.stringify({
      ...documentOf(g, "project", undefined, alternate, bank),
      patchOriginals,
    });
  }
  function flush() {
    clearTimeout(timer);
    if (blocked) return;
    try {
      const data = serialize();
      if (data === last) return;
      storage().setItem(scratchKey, data);
      last = data;
      failed = false;
    } catch {
      if (!failed)
        warn("Local autosave failed. Export the project from Files to keep your changes.");
      failed = true;
    }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(flush, 500);
  }
  return {
    read,
    flush,
    schedule,
    baseline() {
      last = serialize();
    },
  };
}
