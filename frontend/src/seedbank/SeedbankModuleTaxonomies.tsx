import { useCallback, useState, type ChangeEvent, type FormEvent } from "react";
import {
  createModuleCategory,
  createModuleTag,
  deleteModuleCategory,
  deleteModuleTag,
  updateModuleCategory,
  updateModuleTag,
} from "../catalog/taxonomyClient";
import type { ModuleCategory, ModuleTag } from "../catalog/types";

interface ModuleCategoryRowProps {
  cat: ModuleCategory;
  peers: ModuleCategory[];
  busy: boolean;
  onSave: (id: string, name: string, description: string, sortOrder: number) => Promise<void>;
  onDelete: (id: string, reassignTo?: string) => Promise<void>;
}

function useModuleCatRowState({
  cat,
  peers,
  onSave,
  onDelete,
}: Omit<ModuleCategoryRowProps, "busy">) {
  const [name, setName] = useState(cat.name);
  const [description, setDescription] = useState(cat.description);
  const [sortText, setSortText] = useState(String(cat.sortOrder));
  const [merging, setMerging] = useState(false);
  const [targetId, setTargetId] = useState("");
  const dirty =
    name.trim() !== cat.name ||
    description.trim() !== cat.description ||
    Number(sortText) !== cat.sortOrder;

  const handleSave = useCallback(() => {
    const parsed = Number.parseInt(sortText, 10);
    void onSave(
      cat.id,
      name.trim(),
      description.trim(),
      Number.isNaN(parsed) ? cat.sortOrder : parsed
    );
  }, [cat.id, cat.sortOrder, description, name, onSave, sortText]);

  const handleDeleteClick = useCallback(() => {
    if (cat.moduleCount > 0 && !merging) {
      setMerging(true);
      setTargetId(peers[0]?.id ?? "");
      return;
    }
    void onDelete(cat.id);
  }, [cat.id, cat.moduleCount, merging, onDelete, peers]);

  return {
    name,
    description,
    sortText,
    merging,
    targetId,
    dirty,
    handleName: useCallback((e: ChangeEvent<HTMLInputElement>) => setName(e.target.value), []),
    handleDesc: useCallback(
      (e: ChangeEvent<HTMLInputElement>) => setDescription(e.target.value),
      []
    ),
    handleSort: useCallback((e: ChangeEvent<HTMLInputElement>) => setSortText(e.target.value), []),
    handleTarget: useCallback(
      (e: ChangeEvent<HTMLSelectElement>) => setTargetId(e.target.value),
      []
    ),
    handleSave,
    handleDeleteClick,
    handleConfirm: useCallback(() => void onDelete(cat.id, targetId), [cat.id, onDelete, targetId]),
    handleCancel: useCallback(() => setMerging(false), []),
  };
}

function ModuleCategoryRow({ cat, peers, busy, onSave, onDelete }: ModuleCategoryRowProps) {
  const r = useModuleCatRowState({ cat, peers, onSave, onDelete });

  return (
    <li className="mkCatRow">
      <div className="mkCatRowMain">
        <input
          maxLength={48}
          value={r.name}
          onChange={r.handleName}
          aria-label={`Category ${cat.name}`}
        />
        <input
          type="number"
          min={0}
          max={9999}
          className="mkCatOrderInput"
          value={r.sortText}
          onChange={r.handleSort}
        />
        <span className="mkCatCount">{cat.moduleCount} mod</span>
        <button
          type="button"
          className="mkBtn mkBtnSm"
          disabled={busy || !r.dirty}
          onClick={r.handleSave}
        >
          Save
        </button>
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnDanger"
          disabled={busy || (cat.moduleCount > 0 && peers.length === 0)}
          onClick={r.handleDeleteClick}
        >
          {cat.moduleCount > 0 ? "Merge" : "Delete"}
        </button>
      </div>
      <input
        className="mkCatDescInput"
        maxLength={500}
        placeholder="Description / criteria…"
        aria-label={`Description for ${cat.name}`}
        value={r.description}
        onChange={r.handleDesc}
      />
      {r.merging && (
        <div className="mkCatMergeBar">
          <span>Move {cat.moduleCount} module(s) to:</span>
          <select value={r.targetId} onChange={r.handleTarget}>
            {peers.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="mkBtn mkBtnSm mkBtnDanger"
            disabled={busy || !r.targetId}
            onClick={r.handleConfirm}
          >
            Confirm
          </button>
          <button type="button" className="mkBtn mkBtnSm" onClick={r.handleCancel}>
            Cancel
          </button>
        </div>
      )}
    </li>
  );
}

function AddSimpleEntryForm({
  placeholder,
  ariaLabel,
  buttonLabel,
  busy,
  onAdd,
}: {
  placeholder: string;
  ariaLabel: string;
  buttonLabel: string;
  busy: boolean;
  onAdd: (name: string, description: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [desc, setDesc] = useState("");
  const handleName = useCallback((e: ChangeEvent<HTMLInputElement>) => setName(e.target.value), []);
  const handleDesc = useCallback((e: ChangeEvent<HTMLInputElement>) => setDesc(e.target.value), []);
  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!name.trim()) return;
      await onAdd(name.trim(), desc.trim());
      setName("");
      setDesc("");
    },
    [desc, name, onAdd]
  );
  return (
    <form className="mkCatAddForm" onSubmit={handleSubmit}>
      <input
        maxLength={48}
        placeholder={placeholder}
        value={name}
        onChange={handleName}
        aria-label={ariaLabel}
      />
      <input
        maxLength={500}
        placeholder="Description (optional)…"
        value={desc}
        onChange={handleDesc}
        aria-label={`${ariaLabel} description`}
      />
      <button type="submit" className="mkBtn mkBtnPrimary mkBtnSm" disabled={busy || !name.trim()}>
        {buttonLabel}
      </button>
    </form>
  );
}

export function ModuleCategoriesManager({
  categories,
  busy,
  runMutation,
}: {
  categories: ModuleCategory[];
  busy: boolean;
  runMutation: (op: () => Promise<string>) => Promise<void>;
}) {
  const handleAdd = useCallback(
    (name: string, description: string) =>
      runMutation(async () => {
        await createModuleCategory({ name, description, sortOrder: 100 });
        return `Added module category "${name}".`;
      }),
    [runMutation]
  );
  const handleSave = useCallback(
    (id: string, name: string, description: string, sortOrder: number) =>
      runMutation(async () => {
        await updateModuleCategory(id, { name, description, sortOrder });
        return `Updated module category "${name}".`;
      }),
    [runMutation]
  );
  const handleDelete = useCallback(
    (id: string, reassignTo?: string) =>
      runMutation(async () => {
        const res = await deleteModuleCategory(id, reassignTo);
        return `Deleted module category (${res.reassignedCount} reassigned).`;
      }),
    [runMutation]
  );

  return (
    <>
      <AddSimpleEntryForm
        placeholder="New module category…"
        ariaLabel="New module category"
        buttonLabel="+ Add category"
        busy={busy}
        onAdd={handleAdd}
      />
      <ul className="mkCatAdminList">
        {categories.map((cat) => (
          <ModuleCategoryRow
            key={`${cat.id}:${cat.name}:${cat.description}:${cat.sortOrder}:${cat.moduleCount}`}
            cat={cat}
            peers={categories.filter((o) => o.id !== cat.id)}
            busy={busy}
            onSave={handleSave}
            onDelete={handleDelete}
          />
        ))}
      </ul>
    </>
  );
}

function useModuleTagRowState(
  tag: ModuleTag,
  onSave: (id: string, label: string, description: string, sortOrder: number) => Promise<void>,
  onDelete: (id: string) => Promise<void>
) {
  const [label, setLabel] = useState(tag.label);
  const [description, setDescription] = useState(tag.description);
  const [sortText, setSortText] = useState(String(tag.sortOrder));
  const dirty =
    label.trim() !== tag.label ||
    description.trim() !== tag.description ||
    Number(sortText) !== tag.sortOrder;
  const onChangeInput = (setter: (v: string) => void) => (e: ChangeEvent<HTMLInputElement>) =>
    setter(e.target.value);
  const handleSave = () => {
    const parsed = Number.parseInt(sortText, 10);
    void onSave(
      tag.id,
      label.trim(),
      description.trim(),
      Number.isNaN(parsed) ? tag.sortOrder : parsed
    );
  };
  return {
    label,
    description,
    sortText,
    dirty,
    handleLabel: onChangeInput(setLabel),
    handleDesc: onChangeInput(setDescription),
    handleSort: onChangeInput(setSortText),
    handleSave,
    handleDel: () => void onDelete(tag.id),
  };
}

function ModuleTagRow({
  tag,
  busy,
  onSave,
  onDelete,
}: {
  tag: ModuleTag;
  busy: boolean;
  onSave: (id: string, label: string, description: string, sortOrder: number) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const s = useModuleTagRowState(tag, onSave, onDelete);

  return (
    <li className="mkCatRow">
      <div className="mkCatRowMain">
        <code className="mkSlugBadge">#{tag.slug}</code>
        <input
          maxLength={48}
          value={s.label}
          onChange={s.handleLabel}
          aria-label={`Module tag ${tag.slug}`}
        />
        <input
          type="number"
          min={0}
          max={9999}
          className="mkCatOrderInput"
          value={s.sortText}
          onChange={s.handleSort}
        />
        <span className="mkCatCount">{tag.moduleCount} mod</span>
        <button
          type="button"
          className="mkBtn mkBtnSm"
          disabled={busy || !s.dirty}
          onClick={s.handleSave}
        >
          Save
        </button>
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnDanger"
          disabled={busy}
          onClick={s.handleDel}
        >
          Delete
        </button>
      </div>
      <input
        className="mkCatDescInput"
        maxLength={500}
        placeholder="Description / criteria…"
        aria-label={`Description for module tag ${tag.slug}`}
        value={s.description}
        onChange={s.handleDesc}
      />
    </li>
  );
}

export function ModuleTagsManager({
  tags,
  busy,
  runMutation,
}: {
  tags: ModuleTag[];
  busy: boolean;
  runMutation: (op: () => Promise<string>) => Promise<void>;
}) {
  const handleAdd = useCallback(
    (label: string, description: string) =>
      runMutation(async () => {
        const created = await createModuleTag({ label, description, sortOrder: 100 });
        return `Added module tag #${created.slug}.`;
      }),
    [runMutation]
  );
  const handleSave = useCallback(
    (id: string, label: string, description: string, sortOrder: number) =>
      runMutation(async () => {
        const updated = await updateModuleTag(id, { label, description, sortOrder });
        return `Updated module tag #${updated.slug}.`;
      }),
    [runMutation]
  );
  const handleDelete = useCallback(
    (id: string) =>
      runMutation(async () => {
        await deleteModuleTag(id);
        return "Deleted module tag.";
      }),
    [runMutation]
  );

  return (
    <>
      <AddSimpleEntryForm
        placeholder="New module tag label (e.g. Granular)…"
        ariaLabel="New module tag"
        buttonLabel="+ Add module tag"
        busy={busy}
        onAdd={handleAdd}
      />
      <ul className="mkCatAdminList">
        {tags.map((tag) => (
          <ModuleTagRow
            key={`${tag.id}:${tag.label}:${tag.description}:${tag.sortOrder}:${tag.moduleCount}`}
            tag={tag}
            busy={busy}
            onSave={handleSave}
            onDelete={handleDelete}
          />
        ))}
      </ul>
    </>
  );
}
