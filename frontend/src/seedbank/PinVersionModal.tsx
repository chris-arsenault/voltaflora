import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { getStudioItem, useStudioStore } from "../storage/studioStore";

export interface PinVersionModalProps {
  onClose: () => void;
}

export function PinVersionModal({ onClose }: PinVersionModalProps) {
  const store = useStudioStore();
  const active = getStudioItem(store.activeProjectId);
  const nextDefault = `v${(active?.pinnedVersions.length ?? 0) + 1}`;
  const [tag, setTag] = useState("");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (busy) return;
      setBusy(true);
      try {
        const { pinCurrentProjectVersion } = await import("../storage/studioSessionBridge");
        await pinCurrentProjectVersion(tag.trim() || nextDefault);
        onClose();
      } finally {
        setBusy(false);
      }
    },
    [busy, nextDefault, onClose, tag]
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
          <div className="mkDetailActions">
            <button type="submit" className="mkBtn mkBtnPrimary" disabled={busy}>
              {busy ? "Pinning…" : "Pin Version"}
            </button>
            <button type="button" className="mkBtn mkBtnGhost" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
