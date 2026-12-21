import { useQuery, useMutation } from "@tanstack/react-query";
import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import { catalogCategories, editCategory } from "../catalog/client";
import type { CatalogCategory } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { DEPARTMENTS } from "./artworkData";

const KIND_TABS = DEPARTMENTS.filter((d) => d.value !== "all") as Array<{
  value: ShareDocumentKind;
  label: string;
}>;

function CategoryMergeBar({
  itemCount,
  peers,
  targetId,
  busy,
  onTarget,
  onConfirm,
  onCancel,
}: {
  itemCount: number;
  peers: CatalogCategory[];
  targetId: string;
  busy: boolean;
  onTarget: (e: ChangeEvent<HTMLSelectElement>) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="mkCatMergeBar">
      <span>
        Move {itemCount} {itemCount === 1 ? "item" : "items"} to:
      </span>
      <select aria-label="Replacement category" value={targetId} onChange={onTarget}>
        {peers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="mkBtn mkBtnSm mkBtnDanger"
        disabled={busy || !targetId}
        onClick={onConfirm}
      >
        Move &amp; Delete
      </button>
      <button type="button" className="mkBtn mkBtnSm" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

interface CategoryRowProps {
  cat: CatalogCategory;
  peers: CatalogCategory[];
  busy: boolean;
  onSave: (id: string, name: string, description: string, sortOrder: number) => void;
  onDelete: (id: string, reassignTo?: string) => void;
}

function useCategoryRowState({ cat, peers, onSave, onDelete }: Omit<CategoryRowProps, "busy">) {
  const [name, setName] = useState(cat.name);
  const [description, setDescription] = useState(cat.description);
  const [orderText, setOrderText] = useState(String(cat.sortOrder));
  const [merging, setMerging] = useState(false);
  const [targetId, setTargetId] = useState(() => peers[0]?.id ?? "");

  const dirty =
    name.trim() !== cat.name ||
    description.trim() !== cat.description ||
    Number.parseInt(orderText, 10) !== cat.sortOrder;

  const handleName = useCallback((e: ChangeEvent<HTMLInputElement>) => setName(e.target.value), []);
  const handleDesc = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setDescription(e.target.value),
    []
  );
  const handleOrder = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setOrderText(e.target.value),
    []
  );
  const handleTarget = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => setTargetId(e.target.value),
    []
  );
  const handleCancelMerge = useCallback(() => setMerging(false), []);
  const handleSave = useCallback(() => {
    const order = Number.parseInt(orderText, 10);
    void onSave(
      cat.id,
      name.trim(),
      description.trim(),
      Number.isNaN(order) ? cat.sortOrder : order
    );
  }, [cat.id, cat.sortOrder, description, name, onSave, orderText]);
  const handleDeleteClick = useCallback(() => {
    if (cat.itemCount === 0) {
      void onDelete(cat.id);
      return;
    }
    setTargetId((prev) => (peers.some((p) => p.id === prev) ? prev : (peers[0]?.id ?? "")));
    setMerging(true);
  }, [cat.id, cat.itemCount, onDelete, peers]);
  const handleConfirmMerge = useCallback(() => {
    if (targetId) void onDelete(cat.id, targetId);
  }, [cat.id, onDelete, targetId]);

  return {
    name,
    description,
    orderText,
    merging,
    targetId,
    dirty,
    handleName,
    handleDesc,
    handleOrder,
    handleTarget,
    handleCancelMerge,
    handleSave,
    handleDeleteClick,
    handleConfirmMerge,
  };
}

function CategoryRow({ cat, peers, busy, onSave, onDelete }: CategoryRowProps) {
  const row = useCategoryRowState({ cat, peers, onSave, onDelete });
  const saveDisabled = busy || !row.dirty || !row.name.trim();
  const deleteDisabled = busy || (cat.itemCount > 0 && peers.length === 0);

  return (
    <li className="mkCatAdminRow">
      <div className="mkCatAdminMain">
        <input
          className="mkCatNameInput"
          maxLength={48}
          aria-label={`Category name for ${cat.name}`}
          value={row.name}
          onChange={row.handleName}
        />
        <input
          type="number"
          className="mkCatOrderInput"
          min={0}
          max={9999}
          aria-label={`Sort order for ${cat.name}`}
          value={row.orderText}
          onChange={row.handleOrder}
        />
        <span className="mkCatCountBadge">
          {cat.itemCount} {cat.itemCount === 1 ? "item" : "items"}
        </span>
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnPrimary"
          disabled={saveDisabled}
          onClick={row.handleSave}
        >
          Save
        </button>
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnDanger"
          disabled={deleteDisabled}
          onClick={row.handleDeleteClick}
        >
          {cat.itemCount > 0 ? "Merge / Delete" : "Delete"}
        </button>
      </div>
      <input
        className="mkCatDescInput"
        maxLength={500}
        placeholder="Description / classification criteria…"
        aria-label={`Description for ${cat.name}`}
        value={row.description}
        onChange={row.handleDesc}
      />
      {row.merging && (
        <CategoryMergeBar
          itemCount={cat.itemCount}
          peers={peers}
          targetId={row.targetId}
          busy={busy}
          onTarget={row.handleTarget}
          onConfirm={row.handleConfirmMerge}
          onCancel={row.handleCancelMerge}
        />
      )}
    </li>
  );
}

function AddCategoryForm({
  kindLabel,
  busy,
  onAdd,
}: {
  kindLabel: string;
  busy: boolean;
  onAdd: (name: string, description: string, sortOrder: number) => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [orderText, setOrderText] = useState("100");
  const handleName = useCallback((e: ChangeEvent<HTMLInputElement>) => setName(e.target.value), []);
  const handleDesc = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setDescription(e.target.value),
    []
  );
  const handleOrder = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setOrderText(e.target.value),
    []
  );
  const handleSubmit = useCallback(
    (e: FormEvent) => {
      e.preventDefault();
      if (!name.trim()) return;
      const order = Number.parseInt(orderText, 10);
      onAdd(name.trim(), description.trim(), Number.isNaN(order) ? 100 : order);
      setName("");
      setDescription("");
    },
    [description, name, onAdd, orderText]
  );

  return (
    <form className="mkCatAddForm" onSubmit={handleSubmit}>
      <input
        maxLength={48}
        placeholder={`New ${kindLabel.toLowerCase()} category…`}
        aria-label="New category name"
        value={name}
        onChange={handleName}
      />
      <input
        maxLength={500}
        placeholder="Criteria / description (optional)…"
        aria-label="New category description"
        value={description}
        onChange={handleDesc}
      />
      <input
        type="number"
        className="mkCatOrderInput"
        min={0}
        max={9999}
        aria-label="New category sort order"
        value={orderText}
        onChange={handleOrder}
      />
      <button type="submit" className="mkBtn mkBtnSm mkBtnPrimary" disabled={busy || !name.trim()}>
        + Add Category
      </button>
    </form>
  );
}

export function SeedbankCategoryAdminTab({
  kind,
  onSelectKind,
}: {
  kind: ShareDocumentKind;
  onSelectKind: (k: ShareDocumentKind) => void;
}) {
  const { data, isPending: loading, error } = useQuery(catalogCategories);
  const categories = data?.categories.filter((c) => c.kind === kind) ?? [];
  const mutation = useMutation(editCategory);
  function handleAdd(name: string, description: string, sortOrder: number) {
    mutation.mutate({ create: { kind, name, description, sortOrder } });
  }
  function handleSave(id: string, name: string, description: string, sortOrder: number) {
    mutation.mutate({ id, update: { name, description, sortOrder } });
  }
  function handleDelete(id: string, reassignTo?: string) {
    mutation.mutate({ id, reassignTo });
  }
  const activeTab = KIND_TABS.find((t) => t.value === kind) ?? KIND_TABS[0];

  const bannerError = mutation.error ?? error;
  return (
    <>
      <div className="mkPublishTabs" role="tablist" aria-label="Document kinds">
        {KIND_TABS.map((tab) => (
          <button
            key={tab.value}
            type="button"
            className="mkBtn mkBtnSm"
            aria-pressed={kind === tab.value}
            onClick={() => onSelectKind(tab.value)}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <AddCategoryForm kindLabel={activeTab.label} busy={mutation.isPending} onAdd={handleAdd} />
      {bannerError && <div className="mkAudioBanner error">{bannerError.message}</div>}
      {mutation.data && <div className="mkAudioBanner">{mutation.data}</div>}
      {loading ? (
        <p className="mkAuthorText">Loading categories…</p>
      ) : (
        <ul className="mkCatAdminList">
          {categories.map((cat) => (
            <CategoryRow
              key={`${cat.id}:${cat.name}:${cat.description}:${cat.sortOrder}:${cat.itemCount}`}
              cat={cat}
              peers={categories.filter((other) => other.id !== cat.id)}
              busy={mutation.isPending}
              onSave={handleSave}
              onDelete={handleDelete}
            />
          ))}
        </ul>
      )}
    </>
  );
}
