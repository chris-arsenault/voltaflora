import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import { deleteCatalogItem, updateCatalogItem } from "../catalog/client";
import type {
  CatalogCategory,
  CatalogItemDetail,
  CatalogItemSummary,
  CatalogTag,
  UpdateCatalogInput,
  ItemVisibility,
} from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { readLiveStudioDocument, useMarketBridge } from "./seedbankBridge";
import { CategorySelectField, PublishAsField } from "./SeedbankPublishFields";
import { SeedbankAuditionNotesField, SeedbankTagPicker } from "./SeedbankTagPicker";
import { useCatalogCategories } from "./useCatalogCategories";
import { useCatalogTags } from "./useCatalogTaxonomy";
import { VISIBILITY_OPTIONS } from "./visibility";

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
  auditionNotes: string;
  playHint: string;
  sortRankText: string;
  selectedTags: string[];
  availableTags: CatalogTag[];
  tagsLoading: boolean;
  visibility: ItemVisibility;
  isAdmin: boolean;
  isOfficial: boolean;
  isTutorial: boolean;
  personalLabel: string;
  studioBooted: boolean;
  replaceSound: boolean;
  itemKind: ShareDocumentKind;
  onTitle: (e: ChangeEvent<HTMLInputElement>) => void;
  onSummary: (e: ChangeEvent<HTMLInputElement>) => void;
  onCategory: (next: string) => void;
  onAuditionNotes: (next: string) => void;
  onPlayHint: (e: ChangeEvent<HTMLInputElement>) => void;
  onSortRank: (e: ChangeEvent<HTMLInputElement>) => void;
  onTags: (next: string[]) => void;
  onVis: (e: ChangeEvent<HTMLSelectElement>) => void;
  onOfficial: (next: boolean) => void;
  onTutorial: (e: ChangeEvent<HTMLInputElement>) => void;
  onReplaceSound: (e: ChangeEvent<HTMLInputElement>) => void;
}

function OwnerExtendedFields(p: OwnerFieldsProps) {
  return (
    <>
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
      <SeedbankTagPicker
        selected={p.selectedTags}
        tags={p.availableTags}
        loading={p.tagsLoading}
        onChange={p.onTags}
      />
      <SeedbankAuditionNotesField
        kind={p.itemKind}
        value={p.auditionNotes}
        onChange={p.onAuditionNotes}
      />
      <label className="mkFullField mkCheckField">
        <input type="checkbox" checked={p.isTutorial} onChange={p.onTutorial} />
        <span>Tutorial item (excluded from default Seedbank browse)</span>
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
          {VISIBILITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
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
      <OwnerExtendedFields {...p} />
    </>
  );
}

function ownerPanelHeading(isOfficial: boolean, isOwner: boolean): string {
  if (isOfficial) return "Manage Official Item";
  if (isOwner) return "Manage Your Item";
  return "Manage Community Item";
}

function useTextChange(setter: (v: string) => void) {
  return useCallback((e: ChangeEvent<HTMLInputElement>) => setter(e.target.value), [setter]);
}

function useCheckChange(setter: (v: boolean) => void) {
  return useCallback((e: ChangeEvent<HTMLInputElement>) => setter(e.target.checked), [setter]);
}

function useOwnerDraftFields(
  item: CatalogItemSummary,
  isAdmin: boolean,
  handle: string | null,
  studioBooted: boolean
) {
  const { categories, loading: categoriesLoading } = useCatalogCategories(item.kind);
  const { tags: availableTags, loading: tagsLoading } = useCatalogTags();
  const [title, setTitle] = useState(item.title);
  const [summary, setSummary] = useState(item.summary);
  const [category, setCategory] = useState(item.category);
  const [auditionNotes, setAuditionNotes] = useState(item.auditionNotes);
  const [playHint, setPlayHint] = useState(item.playHint);
  const [sortRankText, setSortRankText] = useState(String(item.sortRank ?? 100));
  const [selectedTags, setSelectedTags] = useState<string[]>(item.tags);
  const [visibility, setVisibility] = useState<ItemVisibility>(item.visibility);
  const [isOfficial, setIsOfficial] = useState(item.isOfficial);
  const [isTutorial, setIsTutorial] = useState(item.isTutorial);
  const [replaceSound, setReplaceSound] = useState(false);

  const onVis = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setVisibility(e.target.value as ItemVisibility);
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
    auditionNotes,
    playHint,
    sortRankText,
    selectedTags,
    availableTags,
    tagsLoading,
    visibility,
    isAdmin,
    isOfficial,
    isTutorial,
    personalLabel: handle ? `Personal (@${handle})` : "Personal / community",
    studioBooted,
    replaceSound,
    itemKind: item.kind,
    onTitle: useTextChange(setTitle),
    onSummary: useTextChange(setSummary),
    onCategory: setCategory,
    onAuditionNotes: setAuditionNotes,
    onPlayHint: useTextChange(setPlayHint),
    onSortRank: useTextChange(setSortRankText),
    onTags: setSelectedTags,
    onVis,
    onOfficial,
    onTutorial: useCheckChange(setIsTutorial),
    onReplaceSound: useCheckChange(setReplaceSound),
  };

  return { fields, setReplaceSound };
}

async function buildOwnerUpdatePatch(
  item: CatalogItemSummary,
  draft: ReturnType<typeof useOwnerDraftFields>,
  isAdmin: boolean
): Promise<UpdateCatalogInput> {
  const f = draft.fields;
  const patch: UpdateCatalogInput = {
    title: f.title,
    summary: f.summary,
    category: f.category,
    auditionNotes: f.auditionNotes,
    playHint: f.playHint,
    visibility: f.isOfficial ? "public" : f.visibility,
    isTutorial: f.isTutorial,
    tags: f.selectedTags,
  };
  if (isAdmin) {
    patch.isOfficial = f.isOfficial;
    const parsedRank = Number.parseInt(f.sortRankText, 10);
    if (!Number.isNaN(parsedRank)) patch.sortRank = parsedRank;
  }
  if (f.replaceSound) {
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
