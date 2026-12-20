import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import {
  createCatalogCategory,
  deleteCatalogCategory,
  updateCatalogCategory,
} from "../catalog/client";
import type { CatalogCategory } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { DEPARTMENTS } from "./artworkData";
import { useCatalogCategories } from "./useCatalogCategories";

export interface CategoryAdminModalProps {
  initialKind?: ShareDocumentKind;
  onClose: () => void;
  onChanged: () => void;
}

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
  onSave: (id: string, name: string, sortOrder: number) => Promise<void>;
  onDelete: (id: string, reassignTo?: string) => Promise<void>;
}

function useCategoryRowState({ cat, peers, onSave, onDelete }: Omit<CategoryRowProps, "busy">) {
  const [name, setName] = useState(cat.name);
  const [orderText, setOrderText] = useState(String(cat.sortOrder));
  const [merging, setMerging] = useState(false);
  const [targetId, setTargetId] = useState(() => peers[0]?.id ?? "");

  const dirty = name.trim() !== cat.name || Number.parseInt(orderText, 10) !== cat.sortOrder;

  const handleName = useCallback((e: ChangeEvent<HTMLInputElement>) => setName(e.target.value), []);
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
    void onSave(cat.id, name.trim(), Number.isNaN(order) ? cat.sortOrder : order);
  }, [cat.id, cat.sortOrder, name, onSave, orderText]);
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
    orderText,
    merging,
    targetId,
    dirty,
    handleName,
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
  onAdd: (name: string, sortOrder: number) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [orderText, setOrderText] = useState("100");
  const handleName = useCallback((e: ChangeEvent<HTMLInputElement>) => setName(e.target.value), []);
  const handleOrder = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setOrderText(e.target.value),
    []
  );
  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!name.trim()) return;
      const order = Number.parseInt(orderText, 10);
      await onAdd(name.trim(), Number.isNaN(order) ? 100 : order);
      setName("");
    },
    [name, onAdd, orderText]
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

function useCategoryAdminActions(
  kind: ShareDocumentKind,
  reload: () => void,
  onChanged: () => void
) {
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errMsg, setErrMsg] = useState("");

  const runMutation = useCallback(
    async (work: () => Promise<string>) => {
      setBusy(true);
      setErrMsg("");
      setStatusMsg("");
      try {
        setStatusMsg(await work());
        reload();
        onChanged();
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : "Category update failed.");
      } finally {
        setBusy(false);
      }
    },
    [onChanged, reload]
  );

  const handleAdd = useCallback(
    (name: string, sortOrder: number) =>
      runMutation(async () => {
        await createCatalogCategory({ kind, name, sortOrder });
        return `Added "${name}".`;
      }),
    [kind, runMutation]
  );

  const handleSave = useCallback(
    (id: string, name: string, sortOrder: number) =>
      runMutation(async () => {
        await updateCatalogCategory(id, { name, sortOrder });
        return `Updated "${name}".`;
      }),
    [runMutation]
  );

  const handleDelete = useCallback(
    (id: string, reassignTo?: string) =>
      runMutation(async () => {
        const res = await deleteCatalogCategory(id, reassignTo);
        return res.reassignedCount > 0
          ? `Deleted category and moved ${res.reassignedCount} item(s).`
          : "Deleted category.";
      }),
    [runMutation]
  );

  return { busy, statusMsg, errMsg, handleAdd, handleSave, handleDelete };
}

export function SeedbankCategoryAdminModal({
  initialKind = "patch",
  onClose,
  onChanged,
}: CategoryAdminModalProps) {
  const [kind, setKind] = useState<ShareDocumentKind>(initialKind);
  const { categories, loading, error, reload } = useCatalogCategories(kind);
  const actions = useCategoryAdminActions(kind, reload, onChanged);
  const activeTab = KIND_TABS.find((t) => t.value === kind) ?? KIND_TABS[0];

  return (
    <div
      className="mkModalBackdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Manage Seedbank categories"
    >
      <div className="mkModal mkCatAdminModal">
        <div className="mkModalHead">
          <h2>Manage Categories</h2>
          <button type="button" className="mkBtn mkBtnSm" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="mkPublishTabs" role="tablist" aria-label="Document kinds">
          {KIND_TABS.map((tab) => (
            <button
              key={tab.value}
              type="button"
              className="mkBtn mkBtnSm"
              aria-pressed={kind === tab.value}
              onClick={() => setKind(tab.value)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <AddCategoryForm
          kindLabel={activeTab.label}
          busy={actions.busy}
          onAdd={actions.handleAdd}
        />
        {(actions.errMsg || error) && (
          <div className="mkAudioBanner error">{actions.errMsg || error}</div>
        )}
        {actions.statusMsg && <div className="mkAudioBanner">{actions.statusMsg}</div>}
        {loading && categories.length === 0 ? (
          <p className="mkAuthorText">Loading categories…</p>
        ) : (
          <ul className="mkCatAdminList">
            {categories.map((cat) => (
              <CategoryRow
                key={`${cat.id}:${cat.name}:${cat.sortOrder}:${cat.itemCount}`}
                cat={cat}
                peers={categories.filter((other) => other.id !== cat.id)}
                busy={actions.busy}
                onSave={actions.handleSave}
                onDelete={actions.handleDelete}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
