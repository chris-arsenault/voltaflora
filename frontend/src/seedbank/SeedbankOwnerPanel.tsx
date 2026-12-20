import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { useCatalogAuth } from "../catalog/auth";
import { deleteCatalogItem, updateCatalogItem } from "../catalog/client";
import type { CatalogItemDetail, CatalogItemSummary, UpdateCatalogInput } from "../catalog/types";
import { PublishAsField } from "./SeedbankPublishFields";

export interface MarketOwnerPanelProps {
  detail: CatalogItemDetail;
  onUpdated: (next: CatalogItemDetail) => void;
  onDeleted: () => void;
}

interface OwnerFieldsProps {
  title: string;
  summary: string;
  category: string;
  tagsText: string;
  visibility: "private" | "public";
  isAdmin: boolean;
  isOfficial: boolean;
  personalLabel: string;
  onTitle: (e: ChangeEvent<HTMLInputElement>) => void;
  onSummary: (e: ChangeEvent<HTMLInputElement>) => void;
  onCat: (e: ChangeEvent<HTMLInputElement>) => void;
  onTags: (e: ChangeEvent<HTMLInputElement>) => void;
  onVis: (e: ChangeEvent<HTMLSelectElement>) => void;
  onOfficial: (next: boolean) => void;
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
      <label>
        Category
        <input maxLength={48} value={p.category} onChange={p.onCat} />
      </label>
      <label>
        Tags
        <input maxLength={120} value={p.tagsText} onChange={p.onTags} />
      </label>
      <label className="mkFullField">
        Summary
        <input maxLength={240} value={p.summary} onChange={p.onSummary} />
      </label>
    </>
  );
}

function ownerPanelHeading(isOfficial: boolean, isOwner: boolean): string {
  if (isOfficial) return "Manage Official Item";
  if (isOwner) return "Manage Your Item";
  return "Manage Community Item";
}

function useOwnerDraftFields(item: CatalogItemSummary, isAdmin: boolean, handle: string | null) {
  const [title, setTitle] = useState(item.title);
  const [summary, setSummary] = useState(item.summary);
  const [category, setCategory] = useState(item.category);
  const [tagsText, setTagsText] = useState(item.tags.join(", "));
  const [visibility, setVisibility] = useState<"private" | "public">(item.visibility);
  const [isOfficial, setIsOfficial] = useState(item.isOfficial);

  const onTitle = useCallback((e: ChangeEvent<HTMLInputElement>) => setTitle(e.target.value), []);
  const onSummary = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setSummary(e.target.value),
    []
  );
  const onCat = useCallback((e: ChangeEvent<HTMLInputElement>) => setCategory(e.target.value), []);
  const onTags = useCallback((e: ChangeEvent<HTMLInputElement>) => setTagsText(e.target.value), []);
  const onVis = useCallback((e: ChangeEvent<HTMLSelectElement>) => {
    setVisibility(e.target.value === "private" ? "private" : "public");
  }, []);
  const onOfficial = useCallback((next: boolean) => {
    setIsOfficial(next);
    if (next) setVisibility("public");
  }, []);

  const personalLabel = handle ? `Personal (@${handle})` : "Personal / community";
  return {
    title,
    summary,
    category,
    tagsText,
    visibility,
    isOfficial,
    fields: {
      title,
      summary,
      category,
      tagsText,
      visibility,
      isAdmin,
      isOfficial,
      personalLabel,
      onTitle,
      onSummary,
      onCat,
      onTags,
      onVis,
      onOfficial,
    },
  };
}

function useOwnerFormState({ detail, onUpdated, onDeleted }: MarketOwnerPanelProps) {
  const auth = useCatalogAuth();
  const { item } = detail;
  const draft = useOwnerDraftFields(item, auth.isAdmin, auth.handle);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  const handleSave = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setNotice("");
      try {
        const tags = draft.tagsText
          .split(/[,\s]+/)
          .map((t) => t.trim())
          .filter(Boolean);
        const patch: UpdateCatalogInput = {
          title: draft.title,
          summary: draft.summary,
          category: draft.category,
          visibility: draft.isOfficial ? "public" : draft.visibility,
          tags,
        };
        if (auth.isAdmin) patch.isOfficial = draft.isOfficial;
        onUpdated(await updateCatalogItem(item.id, patch));
        setNotice("Saved changes.");
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Could not update item.");
      } finally {
        setBusy(false);
      }
    },
    [
      auth.isAdmin,
      draft.category,
      draft.isOfficial,
      draft.summary,
      draft.tagsText,
      draft.title,
      draft.visibility,
      item.id,
      onUpdated,
    ]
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
