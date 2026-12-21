import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import { saveCatalogItem } from "../catalog/client";
import type { CatalogItemDetail } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { parseUploadedInputToDocument } from "./format";
import { readLiveStudioDocument } from "./seedbankBridge";
import { getStudioItem, useStudioStore } from "../storage/studioStore";
import { PlayIcon } from "./SeedbankIcons";
import { PublishMetaFields, type PublishMetaFieldsProps } from "./SeedbankPublishFields";
import { useCatalogCategories } from "./useCatalogCategories";
import { useCatalogTags } from "./useCatalogTaxonomy";
import type { MarketAudioController } from "./useSeedbankAudio";

export interface MarketPublishModalProps {
  audio: MarketAudioController;
  studioBooted?: boolean;
  onClose: () => void;
  onPublished: (created: CatalogItemDetail) => void;
}

const VALID_KINDS = new Set<ShareDocumentKind>([
  "project",
  "patch",
  "fx",
  "kit",
  "sketch",
  "notes",
  "drums",
]);

function detectKindFromRawText(raw: string): ShareDocumentKind | null {
  for (const line of raw.split("\n", 16)) {
    const parts = line.trim().split(" ").filter(Boolean);
    if (parts.length >= 3 && parts[0].toLowerCase() === "voltaflora" && parts[2] === "1") {
      const candidate = parts[1].toLowerCase() as ShareDocumentKind;
      if (VALID_KINDS.has(candidate)) return candidate;
    }
  }
  return null;
}

function PublishSourceFields({
  rawSource,
  onSource,
  onFile,
}: {
  rawSource: string;
  onSource: (e: ChangeEvent<HTMLTextAreaElement>) => void;
  onFile: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <>
      <label className="mkFullField">
        Import .txt / .json file
        <input type="file" accept=".txt,.json,.vf,text/plain,application/json" onChange={onFile} />
      </label>
      <label className="mkFullField">
        Or paste gzipped agent text (vfgz:…), recipe text, or JSON
        <textarea
          aria-label="Document source"
          rows={5}
          placeholder='Paste vfgz:... or Voltaflora patch 1 "My sound"...'
          value={rawSource}
          onChange={onSource}
        />
      </label>
    </>
  );
}

async function submitPublishedDraft(params: {
  sourceMode: "studio" | "import";
  studioKind: ShareDocumentKind;
  rawSource: string;
  title: string;
  summary: string;
  category: string;
  auditionNotes: string;
  playHint: string;
  tags: string[];
  visibility: "public" | "private";
  isOfficial: boolean;
  isTutorial: boolean;
}): Promise<CatalogItemDetail> {
  const doc =
    params.sourceMode === "studio"
      ? (await readLiveStudioDocument(params.studioKind))?.doc
      : await parseUploadedInputToDocument(params.rawSource);
  if (!doc) throw Error("Studio session is not open yet. Switch to Import or open Voltaflora.");
  const resolvedTitle = params.title.trim() || String(doc.name || "Untitled");
  return saveCatalogItem({
    title: resolvedTitle,
    summary: params.summary,
    category: params.category.trim(),
    auditionNotes: params.auditionNotes,
    playHint: params.playHint,
    visibility: params.isOfficial ? "public" : params.visibility,
    isOfficial: params.isOfficial,
    isTutorial: params.isTutorial,
    tags: params.tags,
    doc,
  });
}

function StudioCaptureFields({
  studioKind,
  onKindChange,
}: {
  studioKind: ShareDocumentKind;
  onKindChange: (e: ChangeEvent<HTMLSelectElement>) => void;
}) {
  return (
    <label className="mkFullField">
      Capture from live Voltaflora Studio
      <select value={studioKind} onChange={onKindChange} aria-label="Studio source kind">
        <option value="project">Full Project (all instruments, mixer, sends &amp; sequence)</option>
        <option value="patch">Current Synth Patch</option>
        <option value="fx">Current Effect Rack</option>
        <option value="kit">Drum Kit</option>
        <option value="sketch">Sequence (notes + drums)</option>
        <option value="notes">Notes Track</option>
        <option value="drums">Drum Pattern</option>
      </select>
    </label>
  );
}

function usePublishSourceState(
  studioBooted: boolean,
  setTitle: React.Dispatch<React.SetStateAction<string>>,
  setErrorMsg: (msg: string) => void
) {
  const [sourceMode, setSourceMode] = useState<"studio" | "import">(
    studioBooted ? "studio" : "import"
  );
  const [studioKind, setStudioKind] = useState<ShareDocumentKind>("patch");
  const [importKind, setImportKind] = useState<ShareDocumentKind>("patch");
  const [rawSource, setRawSource] = useState("");

  const handleFileChange = useCallback(
    async (e: ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const content = await file.text();
      setRawSource(content);
      try {
        const parsed = await parseUploadedInputToDocument(content);
        if (typeof parsed.name === "string" && parsed.name.trim())
          setTitle((prev) => prev || String(parsed.name));
        if (typeof parsed.kind === "string" && VALID_KINDS.has(parsed.kind as ShareDocumentKind)) {
          setImportKind(parsed.kind as ShareDocumentKind);
        }
        setErrorMsg("");
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Invalid Voltaflora file.");
      }
    },
    [setErrorMsg, setTitle]
  );

  const handleSourceChange = useCallback((e: ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setRawSource(val);
    const detected = detectKindFromRawText(val);
    if (detected) setImportKind(detected);
  }, []);
  const handleKindChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => setStudioKind(e.target.value as ShareDocumentKind),
    []
  );
  const handleModeStudio = useCallback(() => setSourceMode("studio"), []);
  const handleModeImport = useCallback(() => setSourceMode("import"), []);

  return {
    sourceMode,
    studioKind,
    activeKind: sourceMode === "studio" ? studioKind : importKind,
    rawSource,
    handleFileChange,
    handleSourceChange,
    handleKindChange,
    handleModeStudio,
    handleModeImport,
  };
}

function usePublishMetaState(
  activeKind: ShareDocumentKind,
  isAdmin: boolean,
  handle: string | null
) {
  const { categories, loading: categoriesLoading } = useCatalogCategories(activeKind);
  const { tags: availableTags, loading: tagsLoading } = useCatalogTags();
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [category, setCategory] = useState("");
  const [auditionNotes, setAuditionNotes] = useState("");
  const [playHint, setPlayHint] = useState("");
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [isOfficial, setIsOfficial] = useState(false);
  const [isTutorial, setIsTutorial] = useState(false);

  const effectiveCategory = categories.some((c) => c.name === category)
    ? category
    : (categories[0]?.name ?? "");

  const onOfficial = useCallback((official: boolean) => {
    setIsOfficial(official);
    if (official) setVisibility("public");
  }, []);

  const effectiveOfficial = isAdmin && isOfficial;
  const meta: PublishMetaFieldsProps = {
    kind: activeKind,
    title,
    summary,
    category: effectiveCategory,
    categories,
    categoriesLoading,
    auditionNotes,
    playHint,
    selectedTags,
    availableTags,
    tagsLoading,
    visibility,
    isAdmin,
    handle,
    isOfficial: effectiveOfficial,
    isTutorial,
    onTitle: setTitle,
    onSummary: setSummary,
    onCategory: setCategory,
    onAuditionNotes: setAuditionNotes,
    onPlayHint: setPlayHint,
    onTags: setSelectedTags,
    onVis: setVisibility,
    onOfficial,
    onTutorial: setIsTutorial,
  };
  return {
    title,
    summary,
    category: effectiveCategory,
    auditionNotes,
    playHint,
    selectedTags,
    visibility,
    isOfficial: effectiveOfficial,
    isTutorial,
    setTitle,
    meta,
  };
}

async function readAuditionDraftDoc(
  sourceMode: "studio" | "import",
  studioKind: ShareDocumentKind,
  rawSource: string
): Promise<Record<string, unknown>> {
  if (sourceMode === "studio") {
    const snap = await readLiveStudioDocument(studioKind);
    if (!snap) throw Error("Studio session is not open.");
    return snap.doc;
  }
  return parseUploadedInputToDocument(rawSource);
}

function usePublishModalForm(
  audio: MarketAudioController,
  studioBooted: boolean,
  onPublished: (created: CatalogItemDetail) => void
) {
  const auth = useCatalogAuth();
  const activeProject = getStudioItem(useStudioStore().activeProjectId);
  const activeProjectId = activeProject?.id ?? null;
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [titleSeed, setTitleSeed] = useState("");
  const [retainTutorial, setRetainTutorial] = useState(false);
  const src = usePublishSourceState(studioBooted, setTitleSeed, setErrorMsg);
  const m = usePublishMetaState(src.activeKind, auth.isAdmin, auth.handle);
  const activeTutorialWorkspace =
    src.sourceMode === "studio" && src.studioKind === "project"
      ? activeProject?.tutorialWorkspace
      : undefined;

  useEffect(() => {
    if (titleSeed) m.setTitle((prev) => prev || titleSeed);
  }, [m, titleSeed]);

  const handleAudition = useCallback(() => {
    audio.toggle(
      "draft:upload",
      m.title || "Draft",
      () => readAuditionDraftDoc(src.sourceMode, src.studioKind, src.rawSource),
      m.auditionNotes
    );
  }, [audio, m.auditionNotes, m.title, src.rawSource, src.sourceMode, src.studioKind]);

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setErrorMsg("");
      try {
        const created = await submitPublishedDraft({
          sourceMode: src.sourceMode,
          studioKind: src.studioKind,
          rawSource: src.rawSource,
          title: m.title,
          summary: m.summary,
          category: m.category,
          auditionNotes: m.auditionNotes,
          playHint: m.playHint,
          tags: m.selectedTags,
          visibility: m.visibility,
          isOfficial: m.isOfficial,
          isTutorial: m.isTutorial,
        });
        if (activeProjectId && activeTutorialWorkspace && !retainTutorial) {
          void (await import("../storage/tutorialWorkspace")).detachTutorialWorkspace(
            activeProjectId,
            true
          );
        }
        onPublished(created);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Could not save catalog item.");
      } finally {
        setBusy(false);
      }
    },
    [activeProjectId, activeTutorialWorkspace, m, onPublished, retainTutorial, src]
  );

  const meta: PublishMetaFieldsProps = {
    ...m.meta,
    tutorialWorkspace: activeTutorialWorkspace,
    retainTutorialTarget: retainTutorial,
    onRetainTutorialTarget: setRetainTutorial,
  };
  return { ...src, meta, busy, errorMsg, handleAudition, handleSubmit };
}

export function MarketPublishModal({
  audio,
  studioBooted = false,
  onClose,
  onPublished,
}: MarketPublishModalProps) {
  const form = usePublishModalForm(audio, studioBooted, onPublished);
  return (
    <div
      className="mkModalBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Publish to catalog"
    >
      <div className="mkModal">
        <div className="mkModalHead">
          <h2>Save or Share Voltaflora Item</h2>
          <button type="button" className="mkBtn mkBtnSm" onClick={onClose}>
            Close
          </button>
        </div>
        {studioBooted && (
          <div className="mkPublishTabs" role="tablist">
            <button
              type="button"
              className="mkBtn mkBtnSm"
              aria-pressed={form.sourceMode === "studio"}
              onClick={form.handleModeStudio}
            >
              From Current Studio
            </button>
            <button
              type="button"
              className="mkBtn mkBtnSm"
              aria-pressed={form.sourceMode === "import"}
              onClick={form.handleModeImport}
            >
              Import File / Link
            </button>
          </div>
        )}
        <form className="mkModalForm" onSubmit={form.handleSubmit}>
          {form.sourceMode === "studio" ? (
            <StudioCaptureFields
              studioKind={form.studioKind}
              onKindChange={form.handleKindChange}
            />
          ) : (
            <PublishSourceFields
              rawSource={form.rawSource}
              onSource={form.handleSourceChange}
              onFile={form.handleFileChange}
            />
          )}
          <PublishMetaFields {...form.meta} />
          {form.errorMsg && <div className="mkAudioBanner error">{form.errorMsg}</div>}
          <div className="mkDetailActions">
            <button type="button" className="mkBtn" onClick={form.handleAudition}>
              <PlayIcon />
              <span>Preview Audio</span>
            </button>
            <button type="submit" className="mkBtn mkBtnPrimary" disabled={form.busy}>
              {form.busy ? "Saving…" : "Save to Catalog"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
