export interface LessonCompanionState {
  id: string;
  title?: string;
  workspace?: string;
  topic?: string;
  section?: string;
  path?: string;
  origin: string;
}

const DEFAULT_PATHIEL_ORIGIN = "https://pathiel.ahara.io";
const SESSION_KEY = "voltaflora.lessonCompanion.v1";

/** Accepts `https://pathiel.ahara.io`, `https://*.ahara.io`, or loopback dev origins. */
export function resolvePathielOrigin(raw?: string | null): string {
  const candidate = raw?.trim();
  if (!candidate) return DEFAULT_PATHIEL_ORIGIN;
  try {
    const url = new URL(candidate);
    if (url.protocol === "https:" && url.hostname.endsWith(".ahara.io")) {
      return url.origin;
    }
    if (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    ) {
      return url.origin;
    }
  } catch {
    return DEFAULT_PATHIEL_ORIGIN;
  }
  return DEFAULT_PATHIEL_ORIGIN;
}

export function readInitialLesson(): LessonCompanionState | null {
  return readLessonFromUrl() ?? readLessonFromSession();
}

function readParam(params: URLSearchParams, key: string): string | undefined {
  return params.get(key)?.trim() || undefined;
}

function readLessonFromUrl(): LessonCompanionState | null {
  const params = new URLSearchParams(window.location.search);
  const id = readParam(params, "lesson");
  if (!id) return null;
  return {
    id,
    workspace: readParam(params, "workspace"),
    topic: readParam(params, "topic"),
    section: readParam(params, "section"),
    path: readParam(params, "path"),
    origin: resolvePathielOrigin(params.get("pathielOrigin")),
  };
}

function readLessonFromSession(): LessonCompanionState | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LessonCompanionState>;
    if (typeof parsed.id !== "string" || !parsed.id.trim()) return null;
    return {
      id: parsed.id.trim(),
      title: typeof parsed.title === "string" ? parsed.title : undefined,
      workspace: typeof parsed.workspace === "string" ? parsed.workspace : undefined,
      topic: typeof parsed.topic === "string" ? parsed.topic : undefined,
      section: typeof parsed.section === "string" ? parsed.section : undefined,
      path: typeof parsed.path === "string" ? parsed.path : undefined,
      origin: resolvePathielOrigin(parsed.origin),
    };
  } catch {
    return null;
  }
}

export function saveLessonToSession(state: LessonCompanionState | null): void {
  try {
    if (!state) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return;
    }
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or sandbox restrictions.
  }
}

export function syncLessonQueryParams(state: LessonCompanionState | null): void {
  const url = new URL(window.location.href);
  if (!state) {
    url.searchParams.delete("lesson");
    url.searchParams.delete("topic");
    url.searchParams.delete("section");
    url.searchParams.delete("path");
    url.searchParams.delete("pathielOrigin");
  } else {
    url.searchParams.set("lesson", state.id);
    if (state.topic) url.searchParams.set("topic", state.topic);
    else url.searchParams.delete("topic");
    if (state.section) url.searchParams.set("section", state.section);
    else url.searchParams.delete("section");
    if (state.path) url.searchParams.set("path", state.path);
    else url.searchParams.delete("path");
  }
  const next = url.pathname + (url.search ? url.search : "") + url.hash;
  window.history.replaceState(null, "", next);
}

export function buildPathielEmbedUrl(lesson: LessonCompanionState): string {
  const params = new URLSearchParams({ theme: "dark" });
  if (lesson.topic) params.set("topic", lesson.topic);
  if (lesson.section) params.set("section", lesson.section);
  if (lesson.path) params.set("path", lesson.path);
  return `${lesson.origin}/embed/lesson/${encodeURIComponent(lesson.id)}?${params.toString()}`;
}

export function buildPathielFullUrl(lesson: LessonCompanionState): string {
  const params = new URLSearchParams();
  if (lesson.topic) params.set("topic", lesson.topic);
  if (lesson.section) params.set("section", lesson.section);
  if (lesson.path) params.set("path", lesson.path);
  const q = params.toString();
  const base = `${lesson.origin}/knowledge/${encodeURIComponent(lesson.id)}`;
  return q ? `${base}?${q}` : base;
}
