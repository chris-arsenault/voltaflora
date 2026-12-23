import { useLayoutEffect, useMemo, useRef } from "react";
import { paths } from "../components/icons";
import { InspectStrip } from "./InspectStrip";
import { RackSurface } from "./RackSurface";
import type { EmbeddedRackProps, ExerciseBlueprint } from "./types";
import { useEmbeddedRack, type EmbeddedRackController } from "./useEmbeddedRack";

const DEFAULT_HEIGHT = 440;
const DEFAULT_INSPECT_HEIGHT = 560;

function ToolbarIcon({ name, filled = false }: { name: string; filled?: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] || paths.Scope} />
    </svg>
  );
}

interface ExerciseToolbarProps {
  blueprint: ExerciseBlueprint;
  running: boolean;
  editableCount: number;
  hasEditableWires: boolean;
  openInVoltafloraUrl?: string;
  onTogglePlay: () => void;
  onReset: () => void;
}

function formatPolicyLabel(editableCount: number, hasEditableWires: boolean): string {
  if (editableCount > 0) {
    const countWord = editableCount === 1 ? "control" : "controls";
    return hasEditableWires
      ? `${editableCount} unlocked ${countWord} + patching`
      : `${editableCount} unlocked ${countWord}`;
  }
  return hasEditableWires ? "Patching unlocked" : "Read-only audition";
}

function ExerciseToolbar({
  blueprint,
  running,
  editableCount,
  hasEditableWires,
  openInVoltafloraUrl,
  onTogglePlay,
  onReset,
}: ExerciseToolbarProps) {
  const playCls = running ? "vf-btn vf-btn-active" : "vf-btn vf-btn-primary";
  const policyLabel = formatPolicyLabel(editableCount, hasEditableWires);

  return (
    <header className="vf-toolbar">
      <button
        type="button"
        className={playCls}
        data-testid="vf-play-toggle"
        aria-pressed={running}
        onClick={onTogglePlay}
      >
        <ToolbarIcon name={running ? "stop" : "play"} filled={true} />
        <span>{running ? "Stop" : "Play"}</span>
      </button>

      <button
        type="button"
        className="vf-btn"
        data-testid="vf-reset"
        title="Reset exercise controls to initial Seedbank snapshot"
        onClick={onReset}
      >
        <span>Reset</span>
      </button>

      <div className="vf-meta">
        <strong className="vf-title">{blueprint.title}</strong>
        <small className="vf-phrase">{blueprint.phraseSummary}</small>
      </div>

      <span className="vf-policy-tag" data-testid="vf-policy-tag">
        {policyLabel}
      </span>

      {openInVoltafloraUrl && (
        <a
          className="vf-open-link"
          href={openInVoltafloraUrl}
          target="_blank"
          rel="noreferrer noopener"
          data-testid="vf-open-link"
        >
          Open in Voltaflora ↗
        </a>
      )}
    </header>
  );
}

function EmbeddedRackContent({
  ctrl,
  inspectTargets,
  openInVoltafloraUrl,
}: {
  ctrl: EmbeddedRackController;
  inspectTargets: readonly string[];
  openInVoltafloraUrl?: string;
}) {
  if (ctrl.error) {
    return (
      <div className="vf-status vf-status-error" role="alert">
        {ctrl.error}
      </div>
    );
  }
  if (!ctrl.blueprint || !ctrl.cardContext) {
    return <div className="vf-status">Loading synthesizer exercise…</div>;
  }
  return (
    <>
      <ExerciseToolbar
        blueprint={ctrl.blueprint}
        running={ctrl.running}
        editableCount={ctrl.editableCount}
        hasEditableWires={ctrl.cardContext.editablePorts.size > 0}
        openInVoltafloraUrl={openInVoltafloraUrl}
        onTogglePlay={ctrl.togglePlay}
        onReset={ctrl.resetExercise}
      />
      {ctrl.audioError && (
        <div className="vf-audio-alert" role="alert">
          {ctrl.audioError}
        </div>
      )}
      <InspectStrip targets={inspectTargets} session={ctrl.blueprint.session} />
      <RackSurface
        blueprint={ctrl.blueprint}
        visibleNodes={ctrl.visibleNodes}
        ctx={ctrl.cardContext}
        handlers={ctrl.handlers}
        revision={ctrl.revision}
      />
    </>
  );
}

export function EmbeddedRack(props: EmbeddedRackProps) {
  const { policy, height, openInVoltafloraUrl, className } = props;
  const inspectTargets = useMemo(() => policy?.inspect ?? [], [policy?.inspect]);
  const defaultH = inspectTargets.length > 0 ? DEFAULT_INSPECT_HEIGHT : DEFAULT_HEIGHT;
  const resolvedHeight = height ?? defaultH;

  const rootRef = useRef<HTMLDivElement>(null);
  const ctrl = useEmbeddedRack(props, rootRef);

  useLayoutEffect(() => {
    rootRef.current?.style.setProperty("--vf-embed-height", `${Math.round(resolvedHeight)}px`);
  }, [resolvedHeight]);

  const rootClasses = className ? `vf-embed ${className}` : "vf-embed";
  const title = ctrl.blueprint?.title;
  const ariaLabel = title ? `${title} synthesizer exercise` : "Synthesizer exercise";

  return (
    <section
      ref={rootRef}
      className={rootClasses}
      data-testid="voltaflora-embedded-rack"
      aria-label={ariaLabel}
      onChange={(event) => {
        if ((event.target as HTMLElement).matches("[data-spectrum-range]")) ctrl.repaint();
      }}
    >
      <EmbeddedRackContent
        ctrl={ctrl}
        inspectTargets={inspectTargets}
        openInVoltafloraUrl={openInVoltafloraUrl}
      />
    </section>
  );
}
