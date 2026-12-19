import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { Icon } from "./Icon";
import { closeHelp, launchTour, openHelp } from "../help/helpStore";
import {
  CONTENTS_TOPIC,
  DEFAULT_TOPIC,
  HELP_TOPICS,
  SHORTCUT_GROUPS,
  SHORTCUTS_TOPIC,
  searchHelp,
  type HelpTopic,
} from "../help/topics";

function CompassGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <polygon points="15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2" />
    </svg>
  );
}

function SearchResults({ query, onSelect }: { query: string; onSelect: (id: string) => void }) {
  const results = useMemo(() => searchHelp(query), [query]);
  if (!results.length) {
    return <p className="helpEmpty">No guide section or shortcut matches that search.</p>;
  }
  return (
    <ul className="helpResults" aria-label="Search results">
      {results.map((hit) => (
        <li key={`${hit.topicId}:${hit.title}`}>
          <button type="button" onClick={() => onSelect(hit.topicId)}>
            <small>{hit.category}</small>
            <strong>{hit.title}</strong>
            <span>{hit.snippet}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function ShortcutsArticle() {
  return (
    <article className="helpArticle helpShortcuts">
      <p className="helpCrumb">Reference</p>
      <h2>Shortcuts and gestures</h2>
      <p>
        Hover any control, socket or cable in the workspace for live signal details and contextual
        gestures.
      </p>
      {SHORTCUT_GROUPS.map((group) => (
        <section key={group.title}>
          <h3>{group.title}</h3>
          <dl>
            {group.entries.map((entry) => (
              <div key={entry.label}>
                <dt>
                  <span>{entry.label}</span>
                  {entry.keys.map((k) => (
                    <kbd key={k}>{k}</kbd>
                  ))}
                </dt>
                <dd>{entry.detail}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </article>
  );
}

function GuideArticle({ topic, onSelect }: { topic: HelpTopic; onSelect: (id: string) => void }) {
  const index = HELP_TOPICS.indexOf(topic);
  const previous = HELP_TOPICS[index - 1];
  const next = HELP_TOPICS[index + 1];
  return (
    <article className="helpArticle">
      <p className="helpCrumb">Guide</p>
      <h2>{topic.title}</h2>
      <p className="helpLead">{topic.summary}</p>
      {topic.blocks.map((block) => (
        <section key={block.heading}>
          <h3>{block.heading}</h3>
          {block.paragraphs.map((p) => (
            <p key={p.slice(0, 32)}>{p}</p>
          ))}
          {block.bullets && (
            <ul>
              {block.bullets.map((item) => (
                <li key={item.slice(0, 32)}>{item}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
      {topic.id === "files-sharing" && (
        <p className="helpLinks">
          <a href="/agent-guide.md" target="_blank" rel="noreferrer">
            Authoring guide (/agent-guide.md)
          </a>
          {" · "}
          <a href="/agent-reference.md" target="_blank" rel="noreferrer">
            Module reference (/agent-reference.md)
          </a>
        </p>
      )}
      <nav className="helpPager" aria-label="Guide pages">
        {previous && (
          <button type="button" onClick={() => onSelect(previous.id)}>
            ← {previous.title}
          </button>
        )}
        {next && (
          <button type="button" className="helpNext" onClick={() => onSelect(next.id)}>
            {next.title} →
          </button>
        )}
      </nav>
    </article>
  );
}

function TopicNav({
  activeId,
  onSelect,
  onTour,
}: {
  activeId: string;
  onSelect: (id: string) => void;
  onTour: () => void;
}) {
  return (
    <nav className="helpTopics" aria-label="Help topics">
      <div className="helpStart">
        <button type="button" className="helpTourBtn" onClick={onTour}>
          <CompassGlyph />
          Take the tour
        </button>
        <button
          type="button"
          aria-current={activeId === SHORTCUTS_TOPIC ? "page" : undefined}
          onClick={() => onSelect(SHORTCUTS_TOPIC)}
        >
          <Icon name="keys" />
          Shortcuts and gestures
        </button>
      </div>
      <h3>Guides</h3>
      <ul>
        {HELP_TOPICS.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              aria-current={activeId === item.id ? "page" : undefined}
              onClick={() => onSelect(item.id)}
            >
              {item.title}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function HelpPaneBody({
  query,
  shownId,
  guide,
  onSelect,
}: {
  query: string;
  shownId: string;
  guide: HelpTopic;
  onSelect: (id: string) => void;
}) {
  if (query.trim()) return <SearchResults query={query} onSelect={onSelect} />;
  if (shownId === SHORTCUTS_TOPIC) return <ShortcutsArticle />;
  return <GuideArticle topic={guide} onSelect={onSelect} />;
}

export function HelpDialog({ topic }: { topic: string }) {
  const [query, setQuery] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const node = dialogRef.current;
    if (!node) return;
    const stopKey = (event: KeyboardEvent) => event.stopPropagation();
    node.addEventListener("keydown", stopKey);
    if (!node.open) node.showModal();
    return () => node.removeEventListener("keydown", stopKey);
  }, []);

  const selectTopic = useCallback((next: string) => {
    setQuery("");
    openHelp(next);
    requestAnimationFrame(() => {
      bodyRef.current?.scrollTo({ top: 0 });
      if (document.activeElement?.getAttribute("type") !== "search") {
        bodyRef.current?.focus({ preventScroll: true });
      }
    });
  }, []);

  const handleCancel = useCallback(
    (event: SyntheticEvent<HTMLDialogElement>) => {
      if (!query) return;
      event.preventDefault();
      setQuery("");
    },
    [query]
  );

  const handleClose = useCallback(() => dialogRef.current?.close(), []);
  const shownId = topic === CONTENTS_TOPIC ? DEFAULT_TOPIC : topic;
  const viewMode = topic === CONTENTS_TOPIC && !query.trim() ? "topics" : "content";
  const currentGuide = HELP_TOPICS.find((item) => item.id === shownId) ?? HELP_TOPICS[0];
  const highlightedId = query.trim() ? "" : shownId;

  return (
    <dialog
      ref={dialogRef}
      className="helpDialog"
      aria-labelledby="helpHeading"
      data-view={viewMode}
      onCancel={handleCancel}
      onClose={closeHelp}
    >
      <header className="helpHeader">
        <h2 id="helpHeading">Help</h2>
        <input
          type="search"
          aria-label="Search help"
          placeholder="Search guides and shortcuts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" className="ghost" aria-label="Close help" onClick={handleClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="helpLayout">
        <TopicNav activeId={highlightedId} onSelect={selectTopic} onTour={launchTour} />
        <div className="helpBody" ref={bodyRef} tabIndex={-1}>
          <button type="button" className="helpBack" onClick={() => selectTopic(CONTENTS_TOPIC)}>
            ← Topics
          </button>
          <HelpPaneBody
            query={query}
            shownId={shownId}
            guide={currentGuide}
            onSelect={selectTopic}
          />
        </div>
      </div>
    </dialog>
  );
}
