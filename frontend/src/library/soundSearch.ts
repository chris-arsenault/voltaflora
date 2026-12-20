import type { Patch } from "../engine/model";

export interface SoundPreviewPayload {
  patch?: Patch;
  doc?: Record<string, unknown>;
  auditionNotes?: string;
}

export interface Sound {
  group: string;
  name: string;
  id?: string | number;
  desc?: string;
  tags?: string[];
  keywords?: string;
  color?: string;
  action?: string;
  meta?: string;
  cloudItemId?: string;
  cloudStarred?: boolean;
  preview?: (() => SoundPreviewPayload | Promise<SoundPreviewPayload>) | null;
}

const clean = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function filterSounds<T extends Sound>(
  items: T[],
  scope: string,
  stars: Set<string>,
  query: string,
  category: string,
  tag: string
) {
  const key = (item: T) => scope + "/" + (item.id ?? item.group + "/" + item.name);
  const terms = clean(query).split(" ");
  const matches = items.filter((item) => {
    const words = clean(
      [item.name, item.group, item.desc, item.tags?.join(" "), item.keywords, item.id].join(" ")
    );
    return terms.every((term) => words.includes(term));
  });
  function group(name: string) {
    if (name === "All") return matches;
    if (name === "Favorites") {
      return matches.filter((item) => Boolean(item.cloudStarred) || stars.has(key(item)));
    }
    return matches.filter((item) => item.group === name);
  }
  const selected = group(category);
  const all = selected.flatMap((item) => item.tags ?? []);
  const tags = [...new Set(all)].filter(
    (t) => category !== "All" || all.length < 24 || all.indexOf(t) !== all.lastIndexOf(t)
  );
  const visible = selected.filter((item) => !tag || item.tags?.includes(tag));
  return { key, group, tags, visible };
}
