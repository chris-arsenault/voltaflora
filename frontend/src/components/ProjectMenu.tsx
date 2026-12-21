import { useCallback, useEffect, useRef, useState } from "react";
import { documentToAgentText, gzipText } from "../documents/agentGzip";
import { documentOf, nameOf } from "../documents/documents";
import { openImportSheet, openMarketDrawer, openPinVersionModal } from "../seedbank/seedbankBridge";
import { useStudioStore, type StudioItemRecord } from "../storage/studioStore";

function cleanFilename(raw: string): string {
  return (
    raw
      .replace(/[\\/:*?"<>|]/g, "_")
      .trim()
      .slice(0, 96) || "Voltaflora"
  );
}

async function runProjectExport(mode: "txt" | "gz"): Promise<void> {
  const [{ studioState }, { download }] = await Promise.all([
    import("../editor/state"),
    import("../editor/files"),
  ]);
  const title = nameOf(studioState.g, "project");
  const doc = documentOf(
    studioState.g,
    "project",
    title,
    studioState.alternate,
    studioState.bank
  ) as Record<string, unknown>;
  const text = documentToAgentText(doc, title);
  if (mode === "txt") {
    download(text, `${cleanFilename(title)}.txt`, "text/plain");
    return;
  }
  download(await gzipText(text), `${cleanFilename(title)}.project.vf.gz`, "application/gzip");
}

function ProjectMenuIoSection({ act }: { act: (fn: () => Promise<unknown> | void) => () => void }) {
  return (
    <div className="projMenuSection">
      <button type="button" role="menuitem" onClick={act(openImportSheet)}>
        <span>Import Agent Text / File…</span>
      </button>
      <button type="button" role="menuitem" onClick={act(() => runProjectExport("txt"))}>
        <span>Export Agent Text (.txt)</span>
      </button>
      <button type="button" role="menuitem" onClick={act(() => runProjectExport("gz"))}>
        <span>Export Compressed (.vf.gz)</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={act(async () => (await import("../editor/files")).renderAudio("wav"))}
      >
        <span>Render Audio (.wav)</span>
      </button>
      <button
        type="button"
        role="menuitem"
        onClick={act(async () => (await import("../editor/files")).renderAudio("mp3"))}
      >
        <span>Export to MP3</span>
      </button>
    </div>
  );
}

function ProjectRecentSection({
  projects,
  activeId,
  act,
}: {
  projects: StudioItemRecord[];
  activeId: string | null;
  act: (fn: () => Promise<unknown> | void) => () => void;
}) {
  if (projects.length <= 1) return null;
  return (
    <div className="projMenuSection">
      <div className="projMenuLabel">Recent Projects</div>
      {projects.map((p) => (
        <button
          key={p.id}
          type="button"
          role="menuitem"
          className={p.id === activeId ? "is-current" : ""}
          onClick={act(async () =>
            (await import("../storage/studioSessionBridge")).switchToLocalProject(p.id)
          )}
        >
          <span>{p.name}</span>
          {p.id === activeId && <small>Active</small>}
        </button>
      ))}
    </div>
  );
}

function ProjectMenuPopover({
  projects,
  active,
  activeId,
  onClose,
}: {
  projects: StudioItemRecord[];
  active: StudioItemRecord | undefined;
  activeId: string | null;
  onClose: () => void;
}) {
  const act = useCallback(
    (fn: () => Promise<unknown> | void) => () => {
      onClose();
      void fn();
    },
    [onClose]
  );

  return (
    <div className="projMenuPopover" role="menu">
      <div className="projMenuSection">
        <button
          type="button"
          role="menuitem"
          onClick={act(async () =>
            (await import("../storage/studioSessionBridge")).createNewBlankProject()
          )}
        >
          <span>+ New Project</span>
        </button>
        <button
          type="button"
          role="menuitem"
          data-help-id="pin-version"
          onClick={act(openPinVersionModal)}
        >
          <span>Pin Version…</span>
          <kbd>⌘S</kbd>
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={act(() => openMarketDrawer({ tab: "studio" }))}
        >
          <span>Projects &amp; History</span>
          {active && active.pinnedVersions.length > 0 && (
            <small>{active.pinnedVersions.length} pinned</small>
          )}
        </button>
        {active && (
          <button
            type="button"
            role="menuitem"
            onClick={act(async () =>
              (await import("../storage/studioSessionBridge")).duplicateLocalProject(active.id)
            )}
          >
            <span>Duplicate Project</span>
          </button>
        )}
      </div>
      <ProjectRecentSection projects={projects} activeId={activeId} act={act} />
      <ProjectMenuIoSection act={act} />
    </div>
  );
}

export function ProjectMenu() {
  const store = useStudioStore();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const projects = store.items.filter((i) => i.kind === "project").slice(0, 6);
  const active = store.items.find((i) => i.id === store.activeProjectId);

  return (
    <div className="projMenuWrap" ref={wrapRef}>
      <button
        type="button"
        className="projMenuBtn"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Project menu, versions, import & export"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="projSaveDot" data-status={store.saveStatus} />
        <span className="projSaveLabel">{store.saveStatus === "saving" ? "Saving…" : "Saved"}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <ProjectMenuPopover
          projects={projects}
          active={active}
          activeId={store.activeProjectId}
          onClose={close}
        />
      )}
    </div>
  );
}
