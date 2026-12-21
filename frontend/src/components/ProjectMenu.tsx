import { useCallback, useEffect, useRef, useState } from "react";
import { openMarketDrawer, openPinVersionModal, shareActiveProject } from "../seedbank/marketStore";
import { useStudioStore } from "../storage/studioStore";

interface MenuEntry {
  label: string;
  keys?: string;
  helpId?: string;
  run: () => Promise<unknown> | void;
}

// Everything that acts on a saved project lives in My Studio. This menu holds
// the few actions worth reaching without opening it.
const MENU: MenuEntry[] = [
  {
    label: "New project",
    run: async () => (await import("../storage/studioSessionBridge")).createNewBlankProject(),
  },
  { label: "Pin version…", keys: "⌘S", helpId: "pin-version", run: openPinVersionModal },
  { label: "Share or export…", helpId: "share-export", run: shareActiveProject },
  { label: "All projects in My Studio", run: () => openMarketDrawer({ tab: "studio" }) },
];

function useDismiss(
  open: boolean,
  wrapRef: React.RefObject<HTMLDivElement | null>,
  close: () => void
) {
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    document.addEventListener("mousedown", onDocClick);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      window.removeEventListener("keydown", onKey);
    };
  }, [close, open, wrapRef]);
}

export function ProjectMenu() {
  const saveStatus = useStudioStore((s) => s.saveStatus);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, wrapRef, close);

  return (
    <div className="projMenuWrap" ref={wrapRef}>
      <button
        type="button"
        className="projMenuBtn"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Your project saves automatically. Open for versions, sharing and export."
        onClick={() => setOpen((v) => !v)}
      >
        <span className="projSaveDot" data-status={saveStatus} />
        <span className="projSaveLabel">{saveStatus === "saving" ? "Saving…" : "Saved"}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="projMenuPopover" role="menu">
          {MENU.map((entry) => (
            <button
              key={entry.label}
              type="button"
              role="menuitem"
              data-help-id={entry.helpId}
              onClick={() => {
                close();
                void entry.run();
              }}
            >
              <span>{entry.label}</span>
              {entry.keys && <kbd>{entry.keys}</kbd>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
