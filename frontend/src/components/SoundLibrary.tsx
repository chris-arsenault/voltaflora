import { useState, useRef, useEffect, type MouseEventHandler } from "react";
import { listen, stopPreview } from "../library/listen";
import { starKey } from "../documents/libraryBackup";
import { type Sound, filterSounds } from "../library/soundSearch";
export interface Options<T extends Sound> {
  title: string;
  scope: string;
  items: T[];
  initial?: string;
  onPick?: (item: T) => void;
  onToggleStar?: (item: T, starred: boolean) => void;
}

const icons = {
  search: "M16 16l5 5M18 10a8 8 0 1 0-16 0 8 8 0 1 0 16 0",
  star: "M12 2l3 6.6 7 .9-5.2 5.1 1.3 7.1-6.1-3.4-6.1 3.4 1.3-7.1L2 9.5l7-.9z",
  play: "M7 4l12 8-12 8Z",
  stop: "M5 5h14v14H5z",
  more: "M8 4l8 8-8 8",
  all: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  sound: "M3 11v3m4-7v10m5-14v18m5-13v8m4-6v4",
};
const hues = ["#89dfbf", "#f5bb8e", "#b2a6fc", "#85cbee", "#dd98c0", "#cedb86"];
function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}
function ink(color: string) {
  return (el: HTMLElement | null) => {
    el?.style.setProperty("--ink", color);
  };
}

function readStars(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(starKey) ?? "[]"));
  } catch {
    return new Set();
  }
}

function usePreview() {
  const [playing, setPlaying] = useState<Sound | null>(null);
  const [message, setMessage] = useState("");
  const active = useRef<Sound | null>(null);
  useEffect(
    () => () => {
      active.current = null;
      stopPreview();
    },
    []
  );
  function stop() {
    stopPreview();
    active.current = null;
    setPlaying(null);
    setMessage("");
  }
  function error(value: unknown) {
    stop();
    setMessage(value instanceof Error ? value.message : String(value));
  }
  async function play(item: Sound) {
    stop();
    if (item === playing || !item.preview) return;
    setPlaying(item);
    active.current = item;
    setMessage("Preparing " + item.name + "…");
    try {
      await listen(
        item.preview,
        () => {
          if (active.current === item) setMessage("Playing " + item.name);
        },
        () => {
          if (active.current === item) stop();
        }
      );
    } catch (reason) {
      if (active.current === item) error(reason);
    }
  }
  return { stop, play, error, message, playing };
}

interface RowProps {
  item: Sound;
  index: number;
  color: string;
  favorite: boolean;
  playing: boolean;
  select: MouseEventHandler<HTMLButtonElement>;
}
function Entry({ item, index, color, favorite, playing, select }: RowProps) {
  return (
    <div className="sbEntry" ref={ink(color)}>
      {item.preview && (
        <button
          onClick={select}
          className={playing ? "sbPlay listening" : "sbPlay"}
          data-play={index}
          aria-label={"Preview " + item.name}
        >
          <Icon name={playing ? "stop" : "play"} />
        </button>
      )}
      <button
        onClick={select}
        className="sbPick"
        data-pick={index}
        data-do={item.action}
        aria-label={item.name}
      >
        <span>
          <b>{item.name}</b>
          {item.meta && <small>{item.meta}</small>}
        </span>
        <span className="sbDesc">{item.desc}</span>
      </button>
      <button
        onClick={select}
        data-star={index}
        aria-pressed={favorite}
        aria-label={"Favorite " + item.name}
      >
        <Icon name="star" />
      </button>
    </div>
  );
}

function emptyText(favorites: boolean, count: number) {
  if (favorites) return "Star an item to keep it here.";
  if (!count) return "Nothing saved here yet.";
  return "No matches. Try another category or search.";
}

function categoryIcon(index: number) {
  if (index === 0) return <Icon name="all" />;
  if (index === 1) return <Icon name="star" />;
  return <i />;
}

interface Selection<T extends Sound> extends Omit<Options<T>, "title" | "initial"> {
  stars: Set<string>;
  category: string;
  tag: string;
  query: string;
  preview: ReturnType<typeof usePreview>;
  key: (item: T) => string;
  setTag: (value: string) => void;
  setStars: (value: Set<string>) => void;
  setCategory: (value: string) => void;
}
function selectionHandler<T extends Sound>({
  items,
  stars,
  category,
  tag,
  scope,
  query,
  preview,
  key,
  setTag,
  setStars,
  setCategory,
  onPick,
  onToggleStar,
}: Selection<T>) {
  function favorite(item: T) {
    const next = new Set(stars);
    const id = key(item);
    const wasFav = Boolean(item.cloudStarred) || next.has(id);
    const nowFav = !wasFav;
    if (nowFav) next.add(id);
    else next.delete(id);
    if (item.cloudItemId) item.cloudStarred = nowFav;
    localStorage.setItem(starKey, JSON.stringify([...next]));
    setStars(next);
    onToggleStar?.(item, nowFav);
    if (!filterSounds(items, scope, next, query, category, tag).tags.includes(tag)) setTag("");
  }
  function choose(data: DOMStringMap) {
    if (data.section !== undefined) {
      setCategory(data.section);
      setTag("");
    }
    if (data.tag) setTag(data.tag === tag ? "" : data.tag);
    if (data.star !== undefined) favorite(items[+data.star]);
    if (data.pick !== undefined && !data.do) onPick?.(items[+data.pick]);
  }
  const select: MouseEventHandler<HTMLButtonElement> = (event) => {
    const data = event.currentTarget.dataset;
    if (!data.do) event.stopPropagation();
    if (data.play !== undefined) return void preview.play(items[+data.play]);
    preview.stop();
    try {
      choose(data);
    } catch (reason) {
      preview.error(reason);
    }
  };

  return select;
}
function useBrowser<T extends Sound>({
  items,
  scope,
  initial = "All",
  onPick,
  onToggleStar,
}: Options<T>) {
  const sections = [...new Set(items.map((item) => item.group))];
  const [category, setCategory] = useState(sections.includes(initial) ? initial : "All");
  const [tag, setTag] = useState("");
  const [stars, setStars] = useState(readStars);
  const [query, setQuery] = useState("");
  const preview = usePreview();
  const results = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { key, tags, group, visible } = filterSounds(items, scope, stars, query, category, tag);
  const categories = ["All", "Favorites", ...sections];
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    results.current?.scrollTo(0, 0);
  }, [category, tag, query]);

  const select = selectionHandler({
    items,
    stars,
    category,
    tag,
    scope,
    query,
    preview,
    key,
    setTag,
    setStars,
    setCategory,
    onPick,
    onToggleStar,
  });
  const empty = emptyText(category === "Favorites" && !stars.size, items.length);

  return {
    sections,
    category,
    tag,
    stars,
    query,
    preview,
    results,
    input,
    key,
    tags,
    group,
    visible,
    categories,
    select,
    empty,
    setQuery,
    setCategory,
    setTag,
  };
}
type BrowserState<T extends Sound> = ReturnType<typeof useBrowser<T>>;
function Search<T extends Sound>({
  title,
  total,
  state,
}: {
  title: string;
  total: number;
  state: BrowserState<T>;
}) {
  const { input, query, preview, setQuery, setCategory, setTag, results, visible } = state;
  return (
    <div className="sbSearch">
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        autoComplete="off"
        aria-label={"Search " + title}
        placeholder={"Search " + title + "…"}
        value={query}
        onChange={(e) => {
          e.stopPropagation();
          preview.stop();
          setQuery(e.target.value);
          setCategory("All");
          setTag("");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            results.current?.querySelector<HTMLButtonElement>("[data-pick]")?.click();
          }
        }}
      />
      <small>
        {visible.length} / {total}
      </small>
    </div>
  );
}
export function SoundLibrary<T extends Sound>(options: Options<T>) {
  const state = useBrowser(options);
  const { title, items } = options;
  const { sections, stars, preview, results, key, visible, select, empty } = state;
  return (
    <>
      <Search title={title} total={items.length} state={state} />
      <div className="sbBody" role="group" aria-label={title}>
        <Filters state={state} />
        <div className="sbPane">
          <Tags state={state} />
          <div className="sbResults" ref={results}>
            {sections.flatMap((name, j) => {
              const sounds = visible.filter((item) => item.group === name);
              if (!sounds.length) return [];
              return [
                <h3 key={name}>
                  {name}
                  <small>{sounds.length}</small>
                </h3>,
                ...sounds.map((item) => (
                  <Entry
                    select={select}
                    key={items.indexOf(item)}
                    item={item}
                    index={items.indexOf(item)}
                    favorite={Boolean(item.cloudStarred) || stars.has(key(item))}
                    playing={item === preview.playing}
                    color={item.color || hues[j % 6]}
                  />
                )),
              ];
            })}
            {!visible.length && (
              <div className="sbEmpty">
                <Icon name="sound" />
                {empty}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="sbMessage" role="status">
        {preview.message}
      </div>
    </>
  );
}
function Filters<T extends Sound>({ state }: { state: BrowserState<T> }) {
  const { categories, select, category, group } = state;
  return (
    <div className="sbRail">
      {categories.map((name, i) => (
        <button
          onClick={select}
          key={name}
          data-section={name}
          aria-pressed={category === name}
          ref={ink(hues[(i + 4) % 6])}
        >
          {categoryIcon(i)}
          <span>{name}</span>
          <small>{group(name).length}</small>
        </button>
      ))}
    </div>
  );
}
function Tags<T extends Sound>({ state }: { state: BrowserState<T> }) {
  const { tags, tag, select } = state;
  return (
    <div className="sbTags">
      {tags.length > 1 &&
        tags.map((t) => (
          <button onClick={select} key={t} data-tag={t} aria-pressed={t === tag}>
            {t}
          </button>
        ))}
    </div>
  );
}
