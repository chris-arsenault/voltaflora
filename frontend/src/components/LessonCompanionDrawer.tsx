import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import {
  buildPathielEmbedUrl,
  buildPathielFullUrl,
  readInitialLesson,
  saveLessonToSession,
  syncLessonQueryParams,
  type LessonCompanionState,
} from "./lessonCompanionState";

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function dismissSpotlightAsync(): void {
  void import("../help/lessonSpotlight").then(({ dismissStudioSpotlight }) => {
    dismissStudioSpotlight();
  });
}

function resolveWorkspace(data: Record<string, unknown>, lesson: LessonCompanionState): string {
  return asOptionalString(data.workspace) ?? lesson.workspace ?? lesson.path ?? lesson.id;
}

function handleStudioActionMessage(
  type: string,
  data: Record<string, unknown>,
  lesson: LessonCompanionState
): boolean {
  if (type === "pathiel:vf-spotlight") {
    const target = asOptionalString(data.target);
    if (target) {
      void import("../help/lessonSpotlight").then(({ spotlightStudioTarget }) => {
        spotlightStudioTarget(target, asOptionalString(data.label));
      });
    }
    return true;
  }
  if (type === "pathiel:vf-dismiss-spotlight") {
    dismissSpotlightAsync();
    return true;
  }
  if (type === "pathiel:vf-open" || type === "pathiel:vf-workspace") {
    const slug = type === "pathiel:vf-open" ? asOptionalString(data.slug) : undefined;
    if (type === "pathiel:vf-open" && !slug) return true;
    const workspace = resolveWorkspace(data, lesson);
    void import("../storage/tutorialWorkspace").then(({ openOrCreateTutorialWorkspace }) => {
      void openOrCreateTutorialWorkspace({
        workspace,
        seedSlug: slug,
        componentSha256: asOptionalString(data.component),
        targetKind: asOptionalString(data.target),
      });
    });
    return true;
  }
  return false;
}

function handleCompanionMessage(
  data: Record<string, unknown>,
  lesson: LessonCompanionState,
  onLessonChanged: (next: Partial<LessonCompanionState> & { id: string }) => void
): void {
  const type = typeof data.type === "string" ? data.type : "";
  if (handleStudioActionMessage(type, data, lesson)) return;
  if (type !== "pathiel:lesson-changed") return;
  const id = asOptionalString(data.id);
  if (!id) return;
  onLessonChanged({
    id,
    title: asOptionalString(data.title),
    topic: asOptionalString(data.topic),
    section: asOptionalString(data.section),
    path: asOptionalString(data.path),
  });
}

function useCompanionBridge(
  lesson: LessonCompanionState | null,
  iframeRef: RefObject<HTMLIFrameElement | null>,
  setLesson: React.Dispatch<React.SetStateAction<LessonCompanionState | null>>
): void {
  useEffect(() => {
    if (!lesson) return;
    const allowedOrigin = lesson.origin;
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== allowedOrigin) return;
      if (iframeRef.current?.contentWindow && event.source !== iframeRef.current.contentWindow) {
        return;
      }
      if (!event.data || typeof event.data !== "object") return;
      handleCompanionMessage(event.data as Record<string, unknown>, lesson, (changed) => {
        setLesson((prev) => {
          if (!prev) return prev;
          const merged: LessonCompanionState = { ...prev, ...changed };
          syncLessonQueryParams(merged);
          return merged;
        });
      });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [iframeRef, lesson, setLesson]);
}

function CollapsedPill({
  title,
  onExpand,
  onClose,
}: {
  title?: string;
  onExpand: () => void;
  onClose: () => void;
}) {
  return (
    <div className="lessonDrawerPill" role="complementary" aria-label="Pathiel lesson companion">
      <button type="button" className="lessonDrawerExpand" onClick={onExpand}>
        <span>Lesson{title ? `: ${title}` : ""}</span>
      </button>
      <button
        type="button"
        className="lessonDrawerIconBtn"
        aria-label="Close lesson companion"
        title="Close lesson companion"
        onClick={onClose}
      >
        ×
      </button>
    </div>
  );
}

function DrawerHeader({
  lesson,
  onCollapse,
  onClose,
}: {
  lesson: LessonCompanionState;
  onCollapse: () => void;
  onClose: () => void;
}) {
  return (
    <div className="lessonDrawerHead">
      <strong className="lessonDrawerTitle" title={lesson.title || "Pathiel Lesson"}>
        {lesson.title || "Pathiel Lesson"}
      </strong>
      <div className="lessonDrawerActions">
        <a
          className="lessonDrawerLink"
          href={buildPathielFullUrl(lesson)}
          target="_blank"
          rel="noreferrer noopener"
          title="Open full lesson in Pathiel"
        >
          Open ↗
        </a>
        <button
          type="button"
          className="lessonDrawerIconBtn"
          aria-label="Collapse lesson drawer"
          title="Collapse drawer (try it on your own)"
          onClick={onCollapse}
        >
          ▸
        </button>
        <button
          type="button"
          className="lessonDrawerIconBtn"
          aria-label="Close lesson companion"
          title="Close lesson companion"
          onClick={onClose}
        >
          ×
        </button>
      </div>
    </div>
  );
}

export function LessonCompanionDrawer() {
  const [lesson, setLesson] = useState<LessonCompanionState | null>(() => readInitialLesson());
  // Keep initial iframe src stable so in-iframe prev/next navigation does not reload the frame.
  const [iframeSrc] = useState<string>(() => {
    const initial = readInitialLesson();
    return initial ? buildPathielEmbedUrl(initial) : "";
  });
  const [collapsed, setCollapsed] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const isOpen = Boolean(lesson && !collapsed);
  useEffect(() => {
    document.body.classList.toggle("has-lesson-drawer", isOpen);
    return () => document.body.classList.remove("has-lesson-drawer");
  }, [isOpen]);

  useEffect(() => {
    if (lesson) saveLessonToSession(lesson);
  }, [lesson]);

  useCompanionBridge(lesson, iframeRef, setLesson);

  const onCollapse = useCallback(() => {
    dismissSpotlightAsync();
    setCollapsed(true);
  }, []);
  const onExpand = useCallback(() => setCollapsed(false), []);
  const onClose = useCallback(() => {
    dismissSpotlightAsync();
    saveLessonToSession(null);
    syncLessonQueryParams(null);
    setLesson(null);
  }, []);

  if (!lesson) return null;
  if (collapsed) {
    return <CollapsedPill title={lesson.title} onExpand={onExpand} onClose={onClose} />;
  }

  return (
    <aside className="lessonDrawer" aria-label="Pathiel lesson companion">
      <DrawerHeader lesson={lesson} onCollapse={onCollapse} onClose={onClose} />
      <iframe
        ref={iframeRef}
        className="lessonDrawerFrame"
        src={iframeSrc}
        title="Pathiel lesson companion"
        allow="clipboard-write"
      />
    </aside>
  );
}
