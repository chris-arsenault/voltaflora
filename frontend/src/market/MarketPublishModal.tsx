import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { saveCatalogItem } from "../catalog/client";
import type { CatalogItemDetail } from "../catalog/types";
import { parseUploadedInputToDocument } from "./format";
import type { MarketAudioController } from "./useMarketAudio";

export interface MarketPublishModalProps {
  audio: MarketAudioController;
  onClose: () => void;
  onPublished: (created: CatalogItemDetail) => void;
}

interface PublishMetaFieldsProps {
  title: string;
  summary: string;
  category: string;
  tagsText: string;
  visibility: "public" | "private";
  onTitle: (v: string) => void;
  onSummary: (v: string) => void;
  onCategory: (v: string) => void;
  onTags: (v: string) => void;
  onVis: (v: "public" | "private") => void;
}

function PublishMetaFields(p: PublishMetaFieldsProps) {
  const hTitle = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onTitle(e.target.value), [p]);
  const hCat = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onCategory(e.target.value), [p]);
  const hTags = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onTags(e.target.value), [p]);
  const hSum = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onSummary(e.target.value), [p]);
  const hVis = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) =>
      p.onVis(e.target.value === "private" ? "private" : "public"),
    [p]
  );

  return (
    <>
      <div className="mkModalGrid">
        <label>
          Title
          <input
            maxLength={96}
            placeholder="e.g. Velvet Bell Pad"
            value={p.title}
            onChange={hTitle}
          />
        </label>
        <label>
          Visibility
          <select value={p.visibility} onChange={hVis}>
            <option value="public">Shared (public Marketplace &amp; library)</option>
            <option value="private">Private (only visible to me)</option>
          </select>
        </label>
        <label>
          Category
          <input maxLength={48} value={p.category} onChange={hCat} />
        </label>
        <label>
          Tags
          <input
            maxLength={120}
            placeholder="fm, pad, ambient"
            value={p.tagsText}
            onChange={hTags}
          />
        </label>
      </div>
      <label className="mkFullField">
        Summary
        <input
          maxLength={240}
          placeholder="Musical character, macro controls, or playing tips…"
          value={p.summary}
          onChange={hSum}
        />
      </label>
    </>
  );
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
        Or paste a #v1. share link, recipe text, or JSON
        <textarea
          rows={5}
          placeholder='Paste https://voltaflora.ahara.io/#v1.... or Voltaflora patch 1 "My sound"...'
          value={rawSource}
          onChange={onSource}
        />
      </label>
    </>
  );
}

async function submitPublishedDraft(params: {
  rawSource: string;
  title: string;
  summary: string;
  category: string;
  tagsText: string;
  visibility: "public" | "private";
}): Promise<CatalogItemDetail> {
  const doc = await parseUploadedInputToDocument(params.rawSource);
  const resolvedTitle = params.title.trim() || String(doc.name || "Untitled");
  const tags = params.tagsText
    .split(/[,\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return saveCatalogItem({
    title: resolvedTitle,
    summary: params.summary,
    category: params.category.trim() || "General",
    visibility: params.visibility,
    tags,
    doc,
  });
}

function usePublishModalForm(
  audio: MarketAudioController,
  onPublished: (created: CatalogItemDetail) => void
) {
  const [rawSource, setRawSource] = useState("");
  const [title, setTitle] = useState("");
  const [summary, setSummary] = useState("");
  const [category, setCategory] = useState("General");
  const [tagsText, setTagsText] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const handleFileChange = useCallback(async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const content = await file.text();
    setRawSource(content);
    try {
      const parsed = await parseUploadedInputToDocument(content);
      if (typeof parsed.name === "string" && parsed.name.trim())
        setTitle((prev) => prev || String(parsed.name));
      setErrorMsg("");
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Invalid Voltaflora file.");
    }
  }, []);

  const handleSourceChange = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => setRawSource(e.target.value),
    []
  );
  const handleAudition = useCallback(() => {
    audio.toggle("draft:upload", title || "Draft", () => parseUploadedInputToDocument(rawSource));
  }, [audio, rawSource, title]);

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setErrorMsg("");
      try {
        onPublished(
          await submitPublishedDraft({ rawSource, title, summary, category, tagsText, visibility })
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Could not save catalog item.");
      } finally {
        setBusy(false);
      }
    },
    [category, onPublished, rawSource, summary, tagsText, title, visibility]
  );

  return {
    rawSource,
    meta: {
      title,
      summary,
      category,
      tagsText,
      visibility,
      onTitle: setTitle,
      onSummary: setSummary,
      onCategory: setCategory,
      onTags: setTagsText,
      onVis: setVisibility,
    },
    busy,
    errorMsg,
    handleFileChange,
    handleSourceChange,
    handleAudition,
    handleSubmit,
  };
}

export function MarketPublishModal({ audio, onClose, onPublished }: MarketPublishModalProps) {
  const form = usePublishModalForm(audio, onPublished);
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
        <form className="mkModalForm" onSubmit={form.handleSubmit}>
          <PublishSourceFields
            rawSource={form.rawSource}
            onSource={form.handleSourceChange}
            onFile={form.handleFileChange}
          />
          <PublishMetaFields {...form.meta} />
          {form.errorMsg && <div className="mkAudioBanner error">{form.errorMsg}</div>}
          <div className="mkDetailActions">
            <button type="button" className="mkBtn" onClick={form.handleAudition}>
              ▶ Preview Audio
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
