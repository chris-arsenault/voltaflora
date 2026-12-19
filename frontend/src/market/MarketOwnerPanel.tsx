import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { deleteCatalogItem, updateCatalogItem } from "../catalog/client";
import type { CatalogItemDetail } from "../catalog/types";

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
  onTitle: (e: ChangeEvent<HTMLInputElement>) => void;
  onSummary: (e: ChangeEvent<HTMLInputElement>) => void;
  onCat: (e: ChangeEvent<HTMLInputElement>) => void;
  onTags: (e: ChangeEvent<HTMLInputElement>) => void;
  onVis: (e: ChangeEvent<HTMLSelectElement>) => void;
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
        <select value={p.visibility} onChange={p.onVis} aria-label="Item visibility">
          <option value="public">Shared (Marketplace &amp; library)</option>
          <option value="private">Private (only me)</option>
        </select>
      </label>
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

function useOwnerFormState({ detail, onUpdated, onDeleted }: MarketOwnerPanelProps) {
  const { item } = detail;
  const [title, setTitle] = useState(item.title);
  const [summary, setSummary] = useState(item.summary);
  const [category, setCategory] = useState(item.category);
  const [tagsText, setTagsText] = useState(item.tags.join(", "));
  const [visibility, setVisibility] = useState<"private" | "public">(item.visibility);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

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

  const handleSave = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setNotice("");
      try {
        const tags = tagsText
          .split(/[,\s]+/)
          .map((t) => t.trim())
          .filter(Boolean);
        onUpdated(await updateCatalogItem(item.id, { title, summary, category, visibility, tags }));
        setNotice("Saved changes.");
      } catch (err) {
        setNotice(err instanceof Error ? err.message : "Could not update item.");
      } finally {
        setBusy(false);
      }
    },
    [category, item.id, onUpdated, summary, tagsText, title, visibility]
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
    fields: {
      title,
      summary,
      category,
      tagsText,
      visibility,
      onTitle,
      onSummary,
      onCat,
      onTags,
      onVis,
    },
    busy,
    notice,
    handleSave,
    handleDelete,
  };
}

export function MarketOwnerPanel(props: MarketOwnerPanelProps) {
  const { fields, busy, notice, handleSave, handleDelete } = useOwnerFormState(props);
  return (
    <section className="mkDetailSection">
      <h2>Manage Your Item</h2>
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
