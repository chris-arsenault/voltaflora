import { useCallback } from "react";
import { StopIcon } from "./SeedbankIcons";
import { UseStudioLink } from "./UseStudioLink";
import type { ActiveAudioMeta, MarketAudioController } from "./useSeedbankAudio";

export interface MarketPlayerDockProps {
  audio: MarketAudioController;
  activeSlug: string | null;
  onOpenDetail: (slug: string) => void;
}

function DockVisualizer({ phase }: { phase: MarketAudioController["phase"] }) {
  if (phase === "loading") {
    return (
      <span className="mkDockIndicator loading" aria-hidden="true">
        <span className="mkSpinRing" />
      </span>
    );
  }
  if (phase === "error") {
    return (
      <span className="mkDockIndicator error" aria-hidden="true">
        !
      </span>
    );
  }
  return (
    <span className="mkDockIndicator playing" aria-hidden="true">
      <span className="mkEqBar b1" />
      <span className="mkEqBar b2" />
      <span className="mkEqBar b3" />
      <span className="mkEqBar b4" />
    </span>
  );
}

function DockTextBlock({
  meta,
  statusMessage,
  isError,
}: {
  meta: ActiveAudioMeta | null;
  statusMessage: string;
  isError: boolean;
}) {
  const showAuthor = Boolean(meta?.authorLabel) && !isError;
  return (
    <div className="mkDockText">
      <div className="mkDockTitleLine">
        {meta?.kindLabel && <span className="mkDockKind">{meta.kindLabel}</span>}
        <strong className="mkDockStatusText">{statusMessage}</strong>
      </div>
      {showAuthor && (
        <span className="mkDockSub">{meta?.authorLabel} · Synthesized live via Web Audio</span>
      )}
    </div>
  );
}

function DockStopButton({ playing, onStop }: { playing: boolean; onStop: () => void }) {
  if (!playing) {
    return (
      <button type="button" className="mkBtn mkBtnSm" onClick={onStop}>
        <span>Dismiss</span>
      </button>
    );
  }
  return (
    <button type="button" className="mkBtn mkBtnSm mkDockStopBtn" onClick={onStop}>
      <StopIcon />
      <span>Stop Audio</span>
    </button>
  );
}

function DockActionButtons({ audio, activeSlug, onOpenDetail }: MarketPlayerDockProps) {
  const targetSlug = audio.activeMeta?.slug;
  const useHref = audio.activeMeta?.useHref;
  const showInspect = Boolean(targetSlug && targetSlug !== activeSlug) && !audio.isError;
  const showUse = Boolean(useHref) && !audio.isError;

  const handleInspect = useCallback(() => {
    if (targetSlug) onOpenDetail(targetSlug);
  }, [onOpenDetail, targetSlug]);

  return (
    <div className="mkDockActions">
      {showInspect && (
        <button type="button" className="mkBtn mkBtnSm" onClick={handleInspect}>
          Inspect
        </button>
      )}
      {showUse && targetSlug && (
        <UseStudioLink slug={targetSlug} className="mkBtn mkBtnSm mkBtnPrimary">
          Use in Voltaflora ↗
        </UseStudioLink>
      )}
      <DockStopButton playing={Boolean(audio.playingKey)} onStop={audio.stop} />
    </div>
  );
}

export function MarketPlayerDock({ audio, activeSlug, onOpenDetail }: MarketPlayerDockProps) {
  if (!audio.statusMessage) return null;
  const dockClass = audio.isError
    ? "mkPlayerDock mkAudioBanner error"
    : "mkPlayerDock mkAudioBanner";

  return (
    <aside className={dockClass} role="status" aria-live="polite">
      <div className="mkDockInfo">
        <DockVisualizer phase={audio.phase} />
        <DockTextBlock
          meta={audio.activeMeta}
          statusMessage={audio.statusMessage}
          isError={audio.isError}
        />
      </div>
      <DockActionButtons audio={audio} activeSlug={activeSlug} onOpenDetail={onOpenDetail} />
    </aside>
  );
}
