import { VISIBILITY_OPTIONS } from "./visibility";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import {
  deleteCatalogItem,
  updateCatalogItem,
  catalogCategories,
  invalidatePublishedItems,
} from "../catalog/client";
import type {
  CatalogCategory,
  CatalogItemDetail,
  CatalogItemSummary,
  CatalogTag,
  UpdateCatalogInput,
  ItemVisibility,
} from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { readLiveStudioDocument, useMarketStore } from "./marketStore";
import { CategorySelectField, PublishAsField } from "./SeedbankPublishFields";
import { SeedbankAuditionNotesField, SeedbankTagPicker } from "./SeedbankTagPicker";
import { useQuery, useMutation } from "@tanstack/react-query";
import { catalogTags } from "../catalog/taxonomyClient";

export interface MarketOwnerPanelProps {
  detail: CatalogItemDetail;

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
  accountLabel: string | null,
  studioBooted: boolean
) {
  const { data: categoryData, isPending: categoriesLoading } = useQuery(catalogCategories);
  const categories = categoryData?.categories.filter((c) => c.kind === item.kind) ?? [];
  const { data: tagData, isPending: tagsLoading } = useQuery(catalogTags);
  const availableTags = tagData?.tags ?? [];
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
    personalLabel: accountLabel ? `Personal (${accountLabel})` : "Personal / community",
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

export function MarketOwnerPanel({ detail, onDeleted }: MarketOwnerPanelProps) {
  const { item } = detail;
  const { isAdmin, accountLabel } = useCatalogAuth();
  const studioBooted = useMarketStore((s) => s.studioBooted);
  const draft = useOwnerDraftFields(item, isAdmin, accountLabel, studioBooted);
  const heading = ownerPanelHeading(item.isOfficial, item.isOwner);
  const save = useMutation({
    mutationFn: async () =>
      updateCatalogItem(item.id, await buildOwnerUpdatePatch(item, draft, isAdmin)),
    onSuccess: () => {
      draft.setReplaceSound(false);
      return invalidatePublishedItems();
    },
  });
  const remove = useMutation({
    mutationFn: () => deleteCatalogItem(item.id),
    onSuccess: () => {
      onDeleted();
      return invalidatePublishedItems();
    },
  });
  const busy = save.isPending || remove.isPending;
  const notice =
    remove.error?.message ?? save.error?.message ?? (save.isSuccess ? "Saved changes." : "");
  function handleSave(e: FormEvent) {
    e.preventDefault();
    remove.reset();
    save.mutate();
  }
  function handleDelete() {
    save.reset();
    remove.mutate();
  }
  return (
    <section className="mkDetailSection">
      <h2>{heading}</h2>
      <form className="mkOwnerForm" onSubmit={handleSave}>
        <OwnerFields {...draft.fields} />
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
