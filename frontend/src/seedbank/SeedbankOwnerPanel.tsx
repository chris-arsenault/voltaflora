import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import { deleteCatalogItem, updateCatalogItem } from "../catalog/client";
import type {
  CatalogCategory,
  CatalogItemDetail,
  CatalogItemSummary,
  UpdateCatalogInput,
} from "../catalog/types";
import { readLiveStudioDocument, useMarketBridge } from "./seedbankBridge";
import { AuditionStyleField, CategorySelectField, PublishAsField } from "./SeedbankPublishFields";
import { useCatalogCategories } from "./useCatalogCategories";

export interface MarketOwnerPanelProps {
  detail: CatalogItemDetail;
  onUpdated: (next: CatalogItemDetail) => void;
  onDeleted: () => void;
}

interface OwnerFieldsProps {
  title: string;
  summary: string;
  category: string;
  categories: CatalogCategory[];
  categoriesLoading: boolean;
  auditionStyle: string;
  playHint: string;
  sortRankText: string;
  tagsText: string;
  visibility: "private" | "public";
  isAdmin: boolean;
  isOfficial: boolean;
  personalLabel: string;
  studioBooted: boolean;
  replaceSound: boolean;
  itemKind: string;
  onTitle: (e: ChangeEvent<HTMLInputElement>) => void;
  onSummary: (e: ChangeEvent<HTMLInputElement>) => void;
  onCategory: (next: string) => void;
  onAuditionStyle: (next: string) => void;
  onPlayHint: (e: ChangeEvent<HTMLInputElement>) => void;
  onSortRank: (e: ChangeEvent<HTMLInputElement>) => void;
  onTags: (e: ChangeEvent<HTMLInputElement>) => void;
  onVis: (e: ChangeEvent<HTMLSelectElement>) => void;
  onOfficial: (next: boolean) => void;
  onReplaceSound: (e: ChangeEvent<HTMLInputElement>) => void;
}

function OwnerFields(p: OwnerFieldsProps) {
  return (
    <>
      <label>
        Title
        <input maxLength={96} value={p.title} onChange={p.onTitle} />
      </label>
      <label>
        Visibility
        <select
          value={p.isOfficial ? "public" : p.visibility}
          disabled={p.isOfficial}
          onChange={p.onVis}
          aria-label="Item visibility"
        >
          <option value="public">Shared (Seedbank &amp; library)</option>
          <option value="private">Private (only me)</option>
        </select>
      </label>
      {p.isAdmin && (
        <PublishAsField
          label={p.personalLabel}
          isOfficial={p.isOfficial}
          onOfficial={p.onOfficial}
        />
      )}
      <CategorySelectField
        value={p.category}
        categories={p.categories}
        loading={p.categoriesLoading}
        onChange={p.onCategory}
      />
      <AuditionStyleField value={p.auditionStyle} onChange={p.onAuditionStyle} />
      {p.isAdmin && (
        <label>
          Featured sort rank
          <input
            type="number"
            min={0}
            max={9999}
            value={p.sortRankText}
            onChange={p.onSortRank}
            aria-label="Featured sort rank"
          />
        </label>
      )}
      <label>
        Tags
        <input maxLength={120} value={p.tagsText} onChange={p.onTags} />
      </label>
      <label className="mkFullField">
        Summary
        <input maxLength={240} value={p.summary} onChange={p.onSummary} />
      </label>
      <label className="mkFullField">
        Playing hint
        <input
          maxLength={120}
          placeholder="Short cue shown under the audio preview…"
          value={p.playHint}
          onChange={p.onPlayHint}
        />
      </label>
      {p.studioBooted && (
        <label className="mkFullField mkCheckField">
          <input type="checkbox" checked={p.replaceSound} onChange={p.onReplaceSound} />
          <span>Replace stored {p.itemKind} document with current live Studio session</span>
        </label>
      )}
    </>
  );
}

function ownerPanelHeading(isOfficial: boolean, isOwner: boolean): string {
  if (isOfficial) return "Manage Official Item";
  if (isOwner) return "Manage Your Item";
  return "Manage Community Item";
}

function useOwnerDraftFields(
  item: CatalogItemSummary,
  isAdmin: boolean,
  handle: string | null,
  studioBooted: boolean
) {
  const { categories, loading: categoriesLoading } = useCatalogCategories(item.kind);
  const [title, setTitle] = useState(item.title);
  const [summary, setSummary] = useState(item.summary);
  const [category, setCategory] = useState(item.category);
  const [auditionStyle, setAuditionStyle] = useState(item.auditionStyle);
  const [playHint, setPlayHint] = useState(item.playHint);
  const [sortRankText, setSortRankText] = useState(String(item.sortRank ?? 100));
  const [tagsText, setTagsText] = useState(item.tags.join(", "));
  const [visibility, setVisibility] = useState<"private" | "public">(item.visibility);
  const [isOfficial, setIsOfficial] = useState(item.isOfficial);
  const [replaceSound, setReplaceSound] = useState(false);

  const onVis = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setVisibility(e.target.value === "private" ? "private" : "public");
  }, []);
  const onOfficial = useCallback((next: boolean) => {
    setIsOfficial(next);
    if (next) setVisibility("public");
  }, []);

  const fields: OwnerFieldsProps = {
    title,
    summary,
    category,
    categories,
    categoriesLoading,
    auditionStyle,
    playHint,
    sortRankText,
    tagsText,
    visibility,
    isAdmin,
    isOfficial,
    personalLabel: handle ? `Personal (@${handle})` : "Personal / community",
    studioBooted,
    replaceSound,
    itemKind: item.kind,
    onTitle: useCallback((e: ChangeEvent<HTMLInputElement>) => setTitle(e.target.value), []),
    onSummary: useCallback((e: ChangeEvent<HTMLInputElement>) => setSummary(e.target.value), []),
    onCategory: setCategory,
    onAuditionStyle: setAuditionStyle,
    onPlayHint: useCallback((e: ChangeEvent<HTMLInputElement>) => setPlayHint(e.target.value), []),
    onSortRank: useCallback(
      (e: ChangeEvent<HTMLInputElement>) => setSortRankText(e.target.value),
      []
    ),
    onTags: useCallback((e: ChangeEvent<HTMLInputElement>) => setTagsText(e.target.value), []),
    onVis,
    onOfficial,
    onReplaceSound: useCallback(
      (e: ChangeEvent<HTMLInputElement>) => setReplaceSound(e.target.checked),
      []
    ),
  };

  return {
    title,
    summary,
    category,
    auditionStyle,
    playHint,
    sortRankText,
    tagsText,
    visibility,
    isOfficial,
    replaceSound,
    setReplaceSound,
    fields,
  };
}

async function buildOwnerUpdatePatch(
  item: CatalogItemSummary,
  draft: ReturnType<typeof useOwnerDraftFields>,
  isAdmin: boolean
): Promise<UpdateCatalogInput> {
  const tags = draft.tagsText
    .split(/[,\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  const patch: UpdateCatalogInput = {
    title: draft.title,
    summary: draft.summary,
    category: draft.category,
    auditionStyle: draft.auditionStyle,
    playHint: draft.playHint,
    visibility: draft.isOfficial ? "public" : draft.visibility,
    tags,
  };
  if (isAdmin) {
    patch.isOfficial = draft.isOfficial;
    const parsedRank = Number.parseInt(draft.sortRankText, 10);
    if (!Number.isNaN(parsedRank)) patch.sortRank = parsedRank;
  }
  if (draft.replaceSound) {
    const snap = await readLiveStudioDocument(item.kind);
    if (!snap) throw Error("Open Voltaflora Studio first to replace the stored document.");
    patch.doc = snap.doc;
  }
  return patch;
}

function useOwnerFormState({ detail, onUpdated, onDeleted }: MarketOwnerPanelProps) {
  const auth = useCatalogAuth();
  const bridge = useMarketBridge();
  const { item } = detail;
  const draft = useOwnerDraftFields(item, auth.isAdmin, auth.handle, bridge.studioBooted);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const handleSave = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setNotice("");
      try {
        const patch = await buildOwnerUpdatePatch(item, draft, auth.isAdmin);
        onUpdated(await updateCatalogItem(item.id, patch));
        draft.setReplaceSound(false);
        setNotice("Saved changes.");
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Could not update item.");
      } finally {
        setBusy(false);
      }
    },
    [auth.isAdmin, draft, item, onUpdated]
  );

  const handleDelete = useCallback(async () => {
    setBusy(true);
    try {
      await deleteCatalogItem(item.id);
      onDeleted();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not delete item.");
      setBusy(false);
    }
  }, [item.id, onDeleted]);

  return {
    heading: ownerPanelHeading(item.isOfficial, item.isOwner),
    fields: draft.fields,
    busy,
    notice,
    handleSave,
    handleDelete,
  };
}

export function MarketOwnerPanel(props: MarketOwnerPanelProps) {
  const { heading, fields, busy, notice, handleSave, handleDelete } = useOwnerFormState(props);
  return (
    <section className="mkDetailSection">
      <h2>{heading}</h2>
      <form className="mkOwnerForm" onSubmit={handleSave}>
        <OwnerFields {...fields} />
        <div className="mkDetailActions mkFullField">
          <button type="submit" className="mkBtn mkBtnPrimary" disabled={busy}>
            Save changes
          </button>
          <button
            type="button"
            className="mkBtn mkBtnDanger"
            disabled={busy}
            onClick={handleDelete}
          >
            Delete item
          </button>
          {notice && <span className="mkAuthorText">{notice}</span>}
        </div>
      </form>
    </section>
  );
}
