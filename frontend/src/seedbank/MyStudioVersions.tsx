import { useCallback, useState } from "react";
import { kindSingularLabel } from "./format";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import type { MarketAudioController } from "./useSeedbankAudio";
import {
  decodeStudioDoc,
  type StudioItemRecord,
  type VersionSnapshot,
} from "../storage/studioStore";
import { deletePinnedVersion } from "../storage/studioVersions";

export interface MyStudioVersionsProps {
  item: StudioItemRecord;
  audio: MarketAudioController;
}

function formatWhen(ts: number): string {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function VersionRow({
  item,
  version,
  audio,
}: {
  item: StudioItemRecord;
  version: VersionSnapshot;
  audio: MarketAudioController;
}) {
  const key = `ver:${item.id}:${version.id}`;
  const isPlaying = audio.playingKey === key;

  const handlePlay = useCallback(() => {
    audio.toggle(
      key,
      `${item.name} · ${version.tag}`,
      () => decodeStudioDoc(version.gzB64, item.name),
      item.kind === "project" ? "Project" : "Keys",
      { kindLabel: kindSingularLabel(item.kind) }
    );
  }, [audio, item.kind, item.name, key, version.gzB64, version.tag]);

  const handleRestore = useCallback(async () => {
    const { restoreLocalItemVersion } = await import("../storage/studioSessionBridge");
    await restoreLocalItemVersion(item.id, version.id);
  }, [item.id, version.id]);

  const handleFork = useCallback(async () => {
    const { forkLocalVersionAsProject } = await import("../storage/studioSessionBridge");
    await forkLocalVersionAsProject(item.id, version.id);
  }, [item.id, version.id]);

  const handleDelete = useCallback(() => {
    void deletePinnedVersion(item.id, version.id);
  }, [item.id, version.id]);

  return (
    <div className="mkVerRow">
      <button
        type="button"
        className={`mkPlayBtn mkVerPlay ${isPlaying ? "playing" : ""}`}
        aria-label={isPlaying ? `Stop ${version.tag}` : `Audition ${version.tag}`}
        onClick={handlePlay}
      >
        {isPlaying ? <StopIcon /> : <PlayIcon />}
      </button>
      <div className="mkVerMeta">
        <div className="mkVerTop">
          <strong>{version.tag}</strong>
          <small>{formatWhen(version.createdAt)}</small>
        </div>
        <span className="mkVerSummary">{version.summary}</span>
      </div>
      <div className="mkVerActions">
        <button type="button" className="mkBtn mkBtnSm mkBtnPrimary" onClick={handleRestore}>
          Restore
        </button>
        {item.kind === "project" && (
          <button type="button" className="mkBtn mkBtnSm mkBtnGhost" onClick={handleFork}>
            Fork
          </button>
        )}
        {version.pinned && (
          <button
            type="button"
            className="mkBtn mkBtnSm mkBtnGhost"
            aria-label={`Delete version ${version.tag}`}
            onClick={handleDelete}
          >
            ×
          </button>
        )}
      </div>
    </div>
  );
}

export function MyStudioVersions({ item, audio }: MyStudioVersionsProps) {
  const [showAuto, setShowAuto] = useState(false);

  return (
    <div className="mkVerPanel">
      <div className="mkVerSectionHead">
        <span>Pinned Versions ({item.pinnedVersions.length})</span>
      </div>
      {item.pinnedVersions.length === 0 ? (
        <p className="mkVerEmpty">
          No pinned versions yet. Press Ctrl/⌘+S to pin a tagged milestone.
        </p>
      ) : (
        <div className="mkVerList">
          {item.pinnedVersions.map((v) => (
            <VersionRow key={v.id} item={item} version={v} audio={audio} />
          ))}
        </div>
      )}

      {item.autoCheckpoints.length > 0 && (
        <div className="mkAutoSection">
          <button
            type="button"
            className="mkResetLink"
            onClick={() => setShowAuto((prev) => !prev)}
          >
            {showAuto ? "Hide" : "Show"} recent auto-checkpoints ({item.autoCheckpoints.length})
          </button>
          {showAuto && (
            <div className="mkVerList">
              {item.autoCheckpoints.map((cp) => (
                <VersionRow key={cp.id} item={item} version={cp} audio={audio} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
