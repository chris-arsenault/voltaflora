import { useCallback, useEffect, useState } from "react";
import { kindSingularLabel } from "./format";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import { MyStudioVersions } from "./MyStudioVersions";
import type { DrawerTargetContext } from "./seedbankBridge";
import type { MarketAudioController } from "./useSeedbankAudio";
import {
  decodeStudioDoc,
  deleteStudioItem,
  extractProjectSubParts,
  type StudioItemRecord,
  type StudioProjectPart,
} from "../storage/studioStore";

async function studioBridge() {
  return import("../storage/studioSessionBridge");
}

export function ProjectPartsDrawer({
  item,
  drawerTarget,
  audio,
}: {
  item: StudioItemRecord;
  drawerTarget: DrawerTargetContext | null;
  audio: MarketAudioController;
}) {
  const [parts, setParts] = useState<StudioProjectPart[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    decodeStudioDoc(item.draftGzB64, item.name)
      .then((doc) => {
        if (!cancelled) setParts(extractProjectSubParts(doc));
      })
      .catch(() => {
        if (!cancelled) setParts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [item.draftGzB64, item.name]);

  if (!parts) return <p className="mkVerEmpty">Reading project parts…</p>;
  if (parts.length === 0) return <p className="mkVerEmpty">No extractable parts found.</p>;

  return (
    <div className="mkPartsList">
      {parts.map((part) => {
        const key = `part:${item.id}:${part.key}`;
        const isPlaying = audio.playingKey === key;
        return (
          <div key={part.key} className="mkPartRow">
            <button
              type="button"
              className={`mkPlayBtn mkVerPlay ${isPlaying ? "playing" : ""}`}
              aria-label={isPlaying ? `Stop ${part.name}` : `Audition ${part.name}`}
              onClick={() =>
                audio.toggle(key, part.name, async () => part.doc, "Keys", {
                  kindLabel: kindSingularLabel(part.kind),
                })
              }
            >
              {isPlaying ? <StopIcon /> : <PlayIcon />}
            </button>
            <div className="mkVerMeta">
              <div className="mkVerTop">
                <span className={`mkKindBadge kind-${part.kind}`}>
                  {kindSingularLabel(part.kind)}
                </span>
                <strong>{part.name}</strong>
              </div>
              <span className="mkVerSummary">{part.label}</span>
            </div>
            <button
              type="button"
              className="mkBtn mkBtnSm mkBtnPrimary"
              onClick={() =>
                void studioBridge().then((b) =>
                  b.loadDocumentLossless(part.doc, {
                    targetKind: part.kind,
                    titleOverride: part.name,
                    fxTarget: part.kind === "fx" ? drawerTarget?.fxTarget : undefined,
                    padIndex: part.kind === "patch" ? drawerTarget?.padIndex : undefined,
                  })
                )
              }
            >
              Load
            </button>
          </div>
        );
      })}
    </div>
  );
}

function CutRowActions({
  item,
  showVersions,
  onLoad,
  onToggleVersions,
}: {
  item: StudioItemRecord;
  showVersions: boolean;
  onLoad: () => void;
  onToggleVersions: () => void;
}) {
  return (
    <div className="mkLocalActions">
      <button type="button" className="mkBtn mkBtnSm mkBtnPrimary" onClick={onLoad}>
        Load
      </button>
      {item.pinnedVersions.length > 0 && (
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnGhost"
          aria-pressed={showVersions}
          onClick={onToggleVersions}
        >
          History
        </button>
      )}
      <button
        type="button"
        className="mkBtn mkBtnSm mkBtnGhost"
        aria-label={`Delete ${item.name}`}
        onClick={() => void deleteStudioItem(item.id)}
      >
        ×
      </button>
    </div>
  );
}

export function LocalCutRow({
  item,
  drawerTarget,
  audio,
}: {
  item: StudioItemRecord;
  drawerTarget: DrawerTargetContext | null;
  audio: MarketAudioController;
}) {
  const [showVersions, setShowVersions] = useState(false);
  const playKey = `cut:${item.id}`;
  const isPlaying = audio.playingKey === playKey;
  const toggleVersions = useCallback(() => setShowVersions((v) => !v), []);

  const handleLoad = useCallback(() => {
    void Promise.all([decodeStudioDoc(item.draftGzB64, item.name), studioBridge()]).then(
      ([doc, bridge]) =>
        bridge.loadDocumentLossless(doc, {
          targetKind: item.kind,
          titleOverride: item.name,
          fxTarget: item.kind === "fx" ? drawerTarget?.fxTarget : undefined,
          padIndex: item.kind === "patch" ? drawerTarget?.padIndex : undefined,
        })
    );
  }, [drawerTarget?.fxTarget, drawerTarget?.padIndex, item.draftGzB64, item.kind, item.name]);

  const handlePlay = useCallback(() => {
    audio.toggle(playKey, item.name, () => decodeStudioDoc(item.draftGzB64, item.name), "Keys", {
      kindLabel: kindSingularLabel(item.kind),
    });
  }, [audio, item.draftGzB64, item.kind, item.name, playKey]);

  return (
    <div className="mkLocalCard">
      <div className="mkLocalRow">
        <button
          type="button"
          className={`mkPlayBtn mkVerPlay ${isPlaying ? "playing" : ""}`}
          aria-label={isPlaying ? `Stop ${item.name}` : `Audition ${item.name}`}
          onClick={handlePlay}
        >
          {isPlaying ? <StopIcon /> : <PlayIcon />}
        </button>
        <div className="mkLocalInfo">
          <div className="mkLocalTitleLine">
            <span className={`mkKindBadge kind-${item.kind}`}>{kindSingularLabel(item.kind)}</span>
            <strong>{item.name}</strong>
          </div>
          <span className="mkVerSummary">{item.summary}</span>
        </div>
        <CutRowActions
          item={item}
          showVersions={showVersions}
          onLoad={handleLoad}
          onToggleVersions={toggleVersions}
        />
      </div>
      {showVersions && <MyStudioVersions item={item} audio={audio} />}
    </div>
  );
}
