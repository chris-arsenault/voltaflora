import { parseJSON, fromLegacy, partOf, prepare } from "./documents";
import { scratchKey } from "./recovery";
import type { Session } from "../engine/model";

export const storageKey = "voltaflora-library-1";
export const starKey = "voltaflora-stars-1";
export const soundKey = "vfSketchSounds12";
export const projectKey = "voltaflora-sketch-v12";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type Entry = { name: string; kind: string };

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw Error("Invalid library list.");
  return value;
}
function stars(value: unknown): string[] {
  return array(value).map((item) => {
    if (typeof item !== "string") throw Error("Invalid favorite.");
    return item;
  });
}
function list(storage: Store, key: string) {
  return array(parseJSON(storage.getItem(key) ?? "[]"));
}

export function backup(storage: Store, workingCopy: unknown) {
  const scratch = storage.getItem(scratchKey);
  const files = list(storage, storageKey);
  for (const sound of list(storage, soundKey)) {
    const patch = partOf(fromLegacy(sound), "patch");
    if (sound && typeof sound === "object" && "label" in sound && sound.label)
      patch.name = sound.label;
    files.push(patch);
  }
  files.push(...list(storage, projectKey).map(fromLegacy));
  if (scratch) files.push(parseJSON(scratch));
  files.push(workingCopy);
  return JSON.stringify({ voltafloraLibrary: 1, files, favorites: stars(list(storage, starKey)) });
}

function validate(session: Session, file: unknown): asserts file is Entry {
  prepare(session, file);
}
function merge(items: Entry[], file: Entry) {
  let name = file.name;
  const matches = items.filter((item) => item.kind === file.kind);
  for (let n = 1; ; n++) {
    const conflict = matches.find((item) => item.name === name);
    const addition = { ...file, name };
    if (!conflict) {
      items.push(addition);
      return;
    }
    if (JSON.stringify(conflict) === JSON.stringify(addition)) return;
    name = file.name + " (imported " + n + ")";
  }
}

export function reviewBackup(storage: Store, session: Session, raw: string) {
  const data = parseJSON(raw);
  if (data?.voltafloraLibrary !== 1) throw Error("Unsupported library backup.");
  const library = storage.getItem(storageKey);
  const favorites = storage.getItem(starKey);
  const files = array(parseJSON(library ?? "[]")) as Entry[];
  const start = files.length;
  for (const file of array(data.files)) {
    validate(session, file);
    merge(files, file);
  }
  const combined = new Set(stars(parseJSON(favorites ?? "[]")));
  const count = combined.size;
  for (const key of stars(data.favorites)) combined.add(key);
  return {
    files: files.length - start,
    favorites: combined.size - count,
    apply() {
      if (storage.getItem(storageKey) !== library || storage.getItem(starKey) !== favorites)
        throw Error("Your library changed. Review this backup again.");
      storage.setItem(storageKey, JSON.stringify(files));
      try {
        storage.setItem(starKey, JSON.stringify([...combined]));
      } catch (error) {
        if (library === null) storage.removeItem(storageKey);
        else storage.setItem(storageKey, library);
        throw error;
      }
    },
  };
}
