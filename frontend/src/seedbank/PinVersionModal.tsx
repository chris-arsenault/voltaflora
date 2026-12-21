import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { getStudioItem, useStudioStore } from "../storage/studioStore";

export interface PinVersionModalProps {
  onClose: () => void;
}

function RetainTutorialField({
  workspace,
  checked,
  onChange,
}: {
  workspace?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  if (!workspace) return null;
  return (
    <label className="mkFullField mkCheckField">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>Retain as Pathiel tutorial target ({workspace})</span>
    </label>
  );
}

async function commitPinVersion(opts: {
  tag: string;
  activeId: string | null;
  tutorialWorkspace?: string;
  retainTutorial: boolean;
}): Promise<void> {
  const { pinCurrentProjectVersion } = await import("../storage/studioSessionBridge");
  await pinCurrentProjectVersion(opts.tag);
  if (opts.activeId && opts.tutorialWorkspace && !opts.retainTutorial) {
    const { detachTutorialWorkspace } = await import("../storage/tutorialWorkspace");
    await detachTutorialWorkspace(opts.activeId, true);
  }
}

function useEscapeClose(onClose: () => void, inputRef: React.RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inputRef, onClose]);
}

function PinVersionActions({ busy, onClose }: { busy: boolean; onClose: () => void }) {
  return (
    <div className="mkDetailActions">
      <button type="submit" className="mkBtn mkBtnPrimary" disabled={busy}>
        {busy ? "Pinning…" : "Pin Version"}
      </button>
      <button type="button" className="mkBtn mkBtnGhost" onClick={onClose}>
        Cancel
      </button>
    </div>
  );
}

export function PinVersionModal({ onClose }: PinVersionModalProps) {
  const store = useStudioStore();
  const active = getStudioItem(store.activeProjectId);
  const nextDefault = `v${(active?.pinnedVersions.length ?? 0) + 1}`;
  const [tag, setTag] = useState("");
  const [retainTutorial, setRetainTutorial] = useState(true);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEscapeClose(onClose, inputRef);

  const activeId = active?.id ?? null;
  const activeTutorialWorkspace = active?.tutorialWorkspace;
  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        await commitPinVersion({
          tag: tag.trim() || nextDefault,
          activeId,
          tutorialWorkspace: activeTutorialWorkspace,
          retainTutorial,
        });
        onClose();
      } finally {
        setBusy(false);
      }
    },
    [activeId, activeTutorialWorkspace, busy, nextDefault, onClose, retainTutorial, tag]
  );

  return (
    <div className="mkModalBackdrop" role="presentation">
      <div
        className="mkModal mkPinModal"
        role="dialog"
        aria-modal="true"
        aria-label="Pin project version"
      >
        <div className="mkModalHead">
          <h2>Pin Version</h2>
          <button type="button" className="mkBtn mkBtnSm" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <p className="mkPinSub">
          Stamp a tagged milestone on <strong>{active?.name ?? "current project"}</strong>. Your
          live draft continues auto-saving separately.
        </p>
        <form className="mkModalForm" onSubmit={handleSubmit}>
          <label className="mkFullField">
            <span>Version tag (optional)</span>
            <input
              ref={inputRef}
              type="text"
              value={tag}
              onChange={(e) => setTag(e.target.value)}
              placeholder={`${nextDefault} — e.g. before bass rewrite, club mix`}
              maxLength={80}
            />
          </label>
          <RetainTutorialField
            workspace={activeTutorialWorkspace}
            checked={retainTutorial}
            onChange={setRetainTutorial}
          />
          <PinVersionActions busy={busy} onClose={onClose} />
        </form>
      </div>
    </div>
  );
}
