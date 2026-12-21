import { useCallback, useEffect, useMemo, useState } from "react";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { kindSingularLabel } from "./format";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import { LocalCutRow, ProjectPartsDrawer } from "./MyStudioParts";
import { MyStudioShare } from "./MyStudioShare";
import { MyStudioVersions } from "./MyStudioVersions";
import { openShareView, type DrawerTargetContext } from "./seedbankBridge";
import type { MarketAudioController } from "./useSeedbankAudio";
import {
  decodeStudioDoc,
  deleteStudioItem,
  initStudioStore,
  useStudioStore,
  type StudioItemRecord,
} from "../storage/studioStore";

async function studioBridge() {
  return import("../storage/studioSessionBridge");
}

export interface MyStudioPanelProps {
  searchQuery: string;
  drawerTarget: DrawerTargetContext | null;
  audio: MarketAudioController;
  onOpenPin: () => void;
  onOpenImport: () => void;
  shareItemId: string | null;
  onShared: () => void;
  onViewItem: (slug: string) => void;
}

const CUT_KINDS: Array<{ value: Exclude<ShareDocumentKind, "project"> | "all"; label: string }> = [
  { value: "all", label: "All Cuts" },
  { value: "patch", label: "Patches" },
  { value: "fx", label: "Effects" },
  { value: "kit", label: "Kits" },
  { value: "sketch", label: "Sequences" },
  { value: "notes", label: "Notes" },
  { value: "drums", label: "Drums" },
];

function DetachButton({ item }: { item: StudioItemRecord }) {
  return (
    <button
      type="button"
      className="mkBtn mkBtnSm mkBtnGhost"
      title={`Detach from Pathiel tutorial (${item.tutorialWorkspace})`}
      onClick={() =>
        void import("../storage/tutorialWorkspace").then((m) =>
          m.detachTutorialWorkspace(item.id, true)
        )
      }
    >
      Detach
    </button>
  );
}

function LocalProjectActions({
  item,
  isActive,
  panel,
  onTogglePanel,
}: {
  item: StudioItemRecord;
  isActive: boolean;
  panel: "none" | "versions" | "parts";
  onTogglePanel: (next: "versions" | "parts") => void;
}) {
  return (
    <div className="mkLocalActions">
      {!isActive && (
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnPrimary"
          onClick={() => void studioBridge().then((b) => b.switchToLocalProject(item.id))}
        >
          Open
        </button>
      )}
      {item.tutorialWorkspace && <DetachButton item={item} />}
      <button type="button" className="mkBtn mkBtnSm" onClick={() => openShareView(item.id)}>
        Share
      </button>
      <button
        type="button"
        className="mkBtn mkBtnSm mkBtnGhost"
        aria-pressed={panel === "parts"}
        onClick={() => onTogglePanel("parts")}
      >
        Parts
      </button>
      <button
        type="button"
        className="mkBtn mkBtnSm mkBtnGhost"
        aria-pressed={panel === "versions"}
        onClick={() => onTogglePanel("versions")}
      >
        History
      </button>
      <button
        type="button"
        className="mkBtn mkBtnSm mkBtnGhost"
        title="Duplicate project"
        onClick={() => void studioBridge().then((b) => b.duplicateLocalProject(item.id))}
      >
        Dup
      </button>
      {!isActive && (
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnGhost"
          aria-label={`Delete ${item.name}`}
          onClick={() => void deleteStudioItem(item.id)}
        >
          ×
        </button>
      )}
    </div>
  );
}

function ProjectBadges({ item, isActive }: { item: StudioItemRecord; isActive: boolean }) {
  return (
    <>
      {isActive && <span className="mkActivePill">Active</span>}
      {item.tutorialWorkspace && (
        <span
          className="mkTutorialPill"
          title={`Linked Pathiel tutorial target: ${item.tutorialWorkspace}`}
        >
          Tutorial
        </span>
      )}
      {item.pinnedVersions.length > 0 && (
        <span className="mkPinCount">{item.pinnedVersions.length} pinned</span>
      )}
      {Boolean(item.shares?.length) && <span className="mkSharedPill">Shared</span>}
    </>
  );
}

function LocalProjectRow({
  item,
  isActive,
  drawerTarget,
  audio,
}: {
  item: StudioItemRecord;
  isActive: boolean;
  drawerTarget: DrawerTargetContext | null;
  audio: MarketAudioController;
}) {
  const [panel, setPanel] = useState<"none" | "versions" | "parts">("none");
  const playKey = `loc:${item.id}`;
  const isPlaying = audio.playingKey === playKey;
  const togglePanel = useCallback(
    (next: "versions" | "parts") => setPanel((p) => (p === next ? "none" : next)),
    []
  );

  const handlePlay = useCallback(() => {
    audio.toggle(playKey, item.name, () => decodeStudioDoc(item.draftGzB64, item.name), "", {
      kindLabel: "Project",
    });
  }, [audio, item.draftGzB64, item.name, playKey]);

  return (
    <div className={`mkLocalCard ${isActive ? "is-active" : ""}`}>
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
            <strong>{item.name}</strong>
            <ProjectBadges item={item} isActive={isActive} />
          </div>
          <span className="mkVerSummary">{item.summary}</span>
        </div>
        <LocalProjectActions
          item={item}
          isActive={isActive}
          panel={panel}
          onTogglePanel={togglePanel}
        />
      </div>
      {panel === "versions" && <MyStudioVersions item={item} audio={audio} />}
      {panel === "parts" && (
        <ProjectPartsDrawer item={item} drawerTarget={drawerTarget} audio={audio} />
      )}
    </div>
  );
}

function MyStudioCutsSection({
  cuts,
  cutFilter,
  saveTargetKind,
  drawerTarget,
  audio,
  onSelectFilter,
}: {
  cuts: StudioItemRecord[];
  cutFilter: Exclude<ShareDocumentKind, "project"> | "all";
  saveTargetKind: Exclude<ShareDocumentKind, "project">;
  drawerTarget: DrawerTargetContext | null;
  audio: MarketAudioController;
  onSelectFilter: (next: Exclude<ShareDocumentKind, "project"> | "all") => void;
}) {
  return (
    <section className="mkStudioSection" aria-label="Saved cuts">
      <div className="mkStudioSectionHead">
        <h3>My Cuts</h3>
        <span className="mkResultsCount">{cuts.length} saved</span>
      </div>
      <div className="mkCutFilterRow">
        {CUT_KINDS.map((k) => (
          <button
            key={k.value}
            type="button"
            className="mkChip"
            aria-pressed={cutFilter === k.value}
            onClick={() => onSelectFilter(k.value)}
          >
            {k.label}
          </button>
        ))}
      </div>
      {cuts.length === 0 ? (
        <p className="mkVerEmpty">
          No saved {cutFilter === "all" ? "cuts" : `${kindSingularLabel(cutFilter).toLowerCase()}s`}{" "}
          yet. Use Keep {kindSingularLabel(saveTargetKind)} above or expand any Project’s Parts.
        </p>
      ) : (
        <div className="mkLocalList">
          {cuts.map((item) => (
            <LocalCutRow key={item.id} item={item} drawerTarget={drawerTarget} audio={audio} />
          ))}
        </div>
      )}
    </section>
  );
}

function MyStudioToolbar({
  saveTargetKind,
  onOpenPin,
  onOpenImport,
}: {
  saveTargetKind: Exclude<ShareDocumentKind, "project">;
  onOpenPin: () => void;
  onOpenImport: () => void;
}) {
  return (
    <div className="mkStudioToolbar">
      <button
        type="button"
        className="mkBtn mkBtnSm mkBtnPrimary"
        onClick={() => void studioBridge().then((b) => b.createNewBlankProject())}
      >
        + New Project
      </button>
      <button type="button" className="mkBtn mkBtnSm" onClick={onOpenPin}>
        Pin Version
      </button>
      <button
        type="button"
        className="mkBtn mkBtnSm"
        onClick={() => void studioBridge().then((b) => b.saveCurrentPartToMyCuts(saveTargetKind))}
      >
        Keep {kindSingularLabel(saveTargetKind)}
      </button>
      <button type="button" className="mkBtn mkBtnSm mkBtnGhost" onClick={onOpenImport}>
        Import…
      </button>
    </div>
  );
}

export function MyStudioPanel({
  shareItemId,
  onShared,
  onViewItem,
  ...listProps
}: MyStudioPanelProps) {
  const store = useStudioStore();
  const shareItem = shareItemId ? store.items.find((i) => i.id === shareItemId) : undefined;

  useEffect(() => {
    void initStudioStore();
  }, []);

  if (shareItem) {
    return (
      <MyStudioShare
        key={shareItem.id}
        item={shareItem}
        audio={listProps.audio}
        onShared={onShared}
        onViewItem={onViewItem}
      />
    );
  }
  return <MyStudioLibrary {...listProps} />;
}

function MyStudioLibrary({
  searchQuery,
  drawerTarget,
  audio,
  onOpenPin,
  onOpenImport,
}: Omit<MyStudioPanelProps, "shareItemId" | "onShared" | "onViewItem">) {
  const store = useStudioStore();
  const [cutFilter, setCutFilter] = useState<Exclude<ShareDocumentKind, "project"> | "all">(
    drawerTarget?.kind && drawerTarget.kind !== "project" ? drawerTarget.kind : "all"
  );

  const q = searchQuery.trim().toLowerCase();
  const projects = useMemo(
    () =>
      store.items.filter(
        (i) =>
          i.kind === "project" &&
          (!q || i.name.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q))
      ),
    [q, store.items]
  );
  const cuts = useMemo(
    () =>
      store.items.filter(
        (i) =>
          i.kind !== "project" &&
          (cutFilter === "all" || i.kind === cutFilter) &&
          (!q || i.name.toLowerCase().includes(q) || i.summary.toLowerCase().includes(q))
      ),
    [cutFilter, q, store.items]
  );
  const saveTargetKind: Exclude<ShareDocumentKind, "project"> =
    drawerTarget?.kind && drawerTarget.kind !== "project" ? drawerTarget.kind : "patch";

  return (
    <div className="mkStudioPanel">
      <MyStudioToolbar
        saveTargetKind={saveTargetKind}
        onOpenPin={onOpenPin}
        onOpenImport={onOpenImport}
      />
      <section className="mkStudioSection" aria-label="Local projects">
        <div className="mkStudioSectionHead">
          <h3>Projects</h3>
          <span className="mkResultsCount">{projects.length} auto-saved</span>
        </div>
        <div className="mkLocalList">
          {projects.map((item) => (
            <LocalProjectRow
              key={item.id}
              item={item}
              isActive={item.id === store.activeProjectId}
              drawerTarget={drawerTarget}
              audio={audio}
            />
          ))}
        </div>
      </section>
      <MyStudioCutsSection
        cuts={cuts}
        cutFilter={cutFilter}
        saveTargetKind={saveTargetKind}
        drawerTarget={drawerTarget}
        audio={audio}
        onSelectFilter={setCutFilter}
      />
    </div>
  );
}
