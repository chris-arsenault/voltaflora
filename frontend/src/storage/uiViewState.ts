export type StudioTab = "Rack" | "Composer" | "Perform";
export type DeskPage = "Roll" | "Drums" | "Automation";
export type DrumViewMode = "grid" | "circle";

export interface UiViewState {
  tab: StudioTab;
  folded: string[];
  deskPage: DeskPage;
  drumView: DrumViewMode;
}

const STORAGE_KEY = "voltaflora.uiView.v1";
const VALID_TABS = new Set<StudioTab>(["Rack", "Composer", "Perform"]);
const VALID_PAGES = new Set<DeskPage>(["Roll", "Drums", "Automation"]);
const VALID_DRUM_VIEWS = new Set<DrumViewMode>(["grid", "circle"]);

function storage(): Storage | null {
  try {
    return typeof globalThis.localStorage === "object" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

function pickValid<T extends string>(val: unknown, valid: ReadonlySet<T>): T | undefined {
  return typeof val === "string" && valid.has(val as T) ? (val as T) : undefined;
}

export function loadUiViewState(): Partial<UiViewState> {
  const store = storage();
  if (!store) return {};
  try {
    const raw = store.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<UiViewState> = {};
    const tab = pickValid(parsed.tab, VALID_TABS);
    if (tab) out.tab = tab;
    if (Array.isArray(parsed.folded)) {
      out.folded = parsed.folded.filter((k): k is string => typeof k === "string");
    }
    const deskPage = pickValid(parsed.deskPage, VALID_PAGES);
    if (deskPage) out.deskPage = deskPage;
    const drumView = pickValid(parsed.drumView, VALID_DRUM_VIEWS);
    if (drumView) out.drumView = drumView;
    return out;
  } catch {
    return {};
  }
}

export function saveUiViewState(patch: Partial<UiViewState>): void {
  const store = storage();
  if (!store) return;
  try {
    const current = loadUiViewState();
    const next: Partial<UiViewState> = { ...current, ...patch };
    store.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota or private-mode storage failures.
  }
}
