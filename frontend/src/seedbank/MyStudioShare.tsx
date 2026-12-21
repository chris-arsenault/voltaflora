import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { startSignIn, useCatalogAuth } from "../catalog/auth";
import { hasCatalogApi } from "../catalog/config";
import { exportDocumentText, type TextExportFormat } from "../storage/studioExport";
import { readShareDocument, WHOLE_ITEM } from "../storage/studioShares";
import {
  decodeStudioDoc,
  extractProjectSubParts,
  useStudioStore,
  type StudioItemRecord,
  type StudioProjectPart,
} from "../storage/studioStore";
import { kindSingularLabel } from "./format";
import { ShareFields } from "./MyStudioShareFields";
import { closeShareView } from "./seedbankBridge";
import { PlayIcon, StopIcon } from "./SeedbankIcons";
import type { MarketAudioController } from "./useSeedbankAudio";
import { UnlistedPill } from "./UnlistedPill";
import { useStudioShare, type ShareSubject } from "./useStudioShare";

interface ShareCallbacks {
  onShared: () => void;
  onViewItem: (slug: string) => void;
}

function useProjectParts(item: StudioItemRecord): StudioProjectPart[] {
  const [parts, setParts] = useState<StudioProjectPart[]>([]);
  useEffect(() => {
    if (item.kind !== "project") return;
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
  }, [item.draftGzB64, item.kind, item.name]);
  return parts;
}

function LinkedItemBar({
  share,
  onViewItem,
}: {
  share: ReturnType<typeof useStudioShare>;
  onViewItem: (slug: string) => void;
}) {
  const { linked } = share;
  if (!linked) return null;
  return (
    <div className="mkShareLinked">
      <span>
        Shared as <strong>{linked.title}</strong>
        <UnlistedPill visibility={linked.visibility} />
      </span>
      <div className="mkLocalActions">
        {linked.visibility !== "private" && (
          <button type="button" className="mkBtn mkBtnSm" onClick={() => void share.copy()}>
            Copy link
          </button>
        )}
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnGhost"
          onClick={() => onViewItem(linked.slug)}
        >
          View in Seedbank
        </button>
      </div>
    </div>
  );
}

function publishLabel(share: ReturnType<typeof useStudioShare>): string {
  if (share.busy) return share.linked ? "Updating…" : "Sharing…";
  if (share.linked) return "Update shared copy";
  return share.draft.visibility === "private" ? "Save to my account" : "Share and copy link";
}

function SeedbankShareForm({
  subject,
  audio,
  onShared,
  onViewItem,
}: ShareCallbacks & { subject: ShareSubject; audio: MarketAudioController }) {
  const auth = useCatalogAuth();
  const share = useStudioShare(subject, onShared);
  const { publish, draft } = share;
  const playKey = `share:${subject.item.id}:${subject.partKey}`;
  const isPlaying = audio.playingKey === playKey;

  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      void publish();
    },
    [publish]
  );
  const handlePlay = () =>
    audio.toggle(
      playKey,
      draft.title || subject.name,
      () => readShareDocument(subject.item.id, subject.partKey),
      draft.auditionNotes,
      { kindLabel: kindSingularLabel(subject.kind) }
    );

  if (share.checking) return <p className="mkVerEmpty">Checking your shared copy…</p>;

  return (
    <form className="mkShareForm" onSubmit={handleSubmit} aria-label="Share to Seedbank">
      <LinkedItemBar share={share} onViewItem={onViewItem} />
      <ShareFields
        kind={subject.kind}
        draft={draft}
        categories={share.categories}
        categoriesLoading={share.categoriesLoading}
        isAdmin={auth.isAdmin}
        handle={auth.handle}
        tutorialWorkspace={
          subject.partKey === WHOLE_ITEM ? subject.item.tutorialWorkspace : undefined
        }
        onChange={share.onChange}
      />
      <div className="mkShareActions">
        <button type="submit" className="mkBtn mkBtnPrimary" disabled={share.blocked}>
          {publishLabel(share)}
        </button>
        <button type="button" className="mkBtn mkBtnGhost" onClick={handlePlay}>
          {isPlaying ? <StopIcon /> : <PlayIcon />}
          <span>{isPlaying ? "Stop" : "Preview"}</span>
        </button>
        {share.linked && (
          <button type="button" className="mkResetLink" onClick={share.unlink}>
            Share as a separate item
          </button>
        )}
      </div>
      {share.error && (
        <p className="mkFormError" role="alert">
          {share.error}
        </p>
      )}
      {share.message && (
        <p className="mkShareDone" role="status">
          {share.message}
        </p>
      )}
    </form>
  );
}

function SeedbankShareSection(
  props: ShareCallbacks & {
    subject: ShareSubject;
    audio: MarketAudioController;
  }
) {
  const auth = useCatalogAuth();
  if (!hasCatalogApi() || !auth.configured) {
    return (
      <p className="mkVerEmpty">
        Seedbank isn’t set up in this environment. You can still export below.
      </p>
    );
  }
  if (!auth.authenticated) {
    return (
      <div className="mkShareSignIn">
        <p className="mkVerEmpty">
          Sign in to share this with a link, or save a private copy to your account.
        </p>
        <button type="button" className="mkBtn mkBtnPrimary" onClick={() => void startSignIn()}>
          Sign in to share
        </button>
      </div>
    );
  }
  return <SeedbankShareForm {...props} />;
}

const TEXT_EXPORTS: Array<{ format: TextExportFormat; label: string; title: string }> = [
  { format: "txt", label: "Agent text (.txt)", title: "Readable Voltaflora text" },
  { format: "gz", label: "Compact file (.vf.gz)", title: "Compressed file for Import" },
  { format: "copy", label: "Copy as text", title: "Compressed text to paste into chat or email" },
];

function ExportSection({ subject, isActive }: { subject: ShareSubject; isActive: boolean }) {
  const [status, setStatus] = useState("");
  const { item, partKey, name } = subject;
  const wholeProject = item.kind === "project" && partKey === WHOLE_ITEM;

  const exportText = useCallback(
    async (format: TextExportFormat) => {
      try {
        const doc = await readShareDocument(item.id, partKey);
        setStatus(await exportDocumentText(doc, name, format));
      } catch (err) {
        setStatus(err instanceof Error ? err.message : "Could not export this.");
      }
    },
    [item.id, name, partKey]
  );
  const exportAudio = (format: "mp3" | "wav") =>
    void import("../editor/files").then((m) => m.renderAudio(format));

  return (
    <section className="mkStudioSection" aria-label="Export">
      <div className="mkStudioSectionHead">
        <h3>Export</h3>
      </div>
      <div className="mkShareExports">
        {wholeProject && isActive && (
          <>
            <button type="button" className="mkBtn mkBtnSm" onClick={() => exportAudio("mp3")}>
              MP3 audio
            </button>
            <button type="button" className="mkBtn mkBtnSm" onClick={() => exportAudio("wav")}>
              WAV audio
            </button>
          </>
        )}
        {TEXT_EXPORTS.map((x) => (
          <button
            key={x.format}
            type="button"
            className="mkBtn mkBtnSm"
            title={x.title}
            onClick={() => void exportText(x.format)}
          >
            {x.label}
          </button>
        ))}
      </div>
      {wholeProject && !isActive && (
        <p className="mkVerEmpty">Open this project to export it as audio.</p>
      )}
      {status && (
        <p className="mkVerEmpty" role="status">
          {status}
        </p>
      )}
    </section>
  );
}

function PartPicker({
  parts,
  value,
  onSelect,
}: {
  parts: StudioProjectPart[];
  value: string;
  onSelect: (key: string) => void;
}) {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => onSelect(e.target.value),
    [onSelect]
  );
  return (
    <label className="mkFullField">
      What to share
      <select value={value} onChange={handleChange}>
        <option value={WHOLE_ITEM}>Whole project</option>
        {parts.map((p) => (
          <option key={p.key} value={p.key}>
            {p.label === p.name ? p.label : `${p.label}: ${p.name}`}
          </option>
        ))}
      </select>
    </label>
  );
}

export function MyStudioShare({
  item,
  audio,
  onShared,
  onViewItem,
}: ShareCallbacks & { item: StudioItemRecord; audio: MarketAudioController }) {
  const { activeProjectId } = useStudioStore();
  const [partKey, setPartKey] = useState(WHOLE_ITEM);
  const parts = useProjectParts(item);
  const part = parts.find((p) => p.key === partKey);
  const kind = part?.kind ?? item.kind;
  const name = part?.name ?? item.name;
  const subject = useMemo<ShareSubject>(
    () => ({ item, partKey: part?.key ?? WHOLE_ITEM, kind, name }),
    [item, kind, name, part?.key]
  );

  return (
    <div className="mkStudioPanel mkSharePanel">
      <div className="mkShareHead">
        <button type="button" className="mkBtn mkBtnSm mkBtnGhost" onClick={closeShareView}>
          ← My Studio
        </button>
        <h2>Share “{item.name}”</h2>
      </div>
      <div className="mkShareForm">
        {item.kind === "project" && (
          <PartPicker parts={parts} value={subject.partKey} onSelect={setPartKey} />
        )}
        <SeedbankShareSection
          key={subject.partKey}
          subject={subject}
          audio={audio}
          onShared={onShared}
          onViewItem={onViewItem}
        />
      </div>
      <ExportSection subject={subject} isActive={activeProjectId === item.id} />
    </div>
  );
}
