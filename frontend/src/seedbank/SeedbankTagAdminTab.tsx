import { useCallback, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { createCatalogTag, deleteCatalogTag, updateCatalogTag } from "../catalog/taxonomyClient";
import type { CatalogTag } from "../catalog/types";
import { useCatalogTags } from "./useCatalogTaxonomy";

const DEFAULT_GROUPS = ["Character", "Playability", "Mood & Style", "Other"];

function useAddTagFormState(
  defaultGroup: string,
  onAdd: (label: string, group: string, description: string, sortOrder: number) => Promise<void>
) {
  const [label, setLabel] = useState("");
  const [group, setGroup] = useState(defaultGroup);
  const [description, setDescription] = useState("");
  const [sortText, setSortText] = useState("100");
  const handleLabel = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setLabel(e.target.value),
    []
  );
  const handleGroup = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setGroup(e.target.value),
    []
  );
  const handleDesc = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setDescription(e.target.value),
    []
  );
  const handleSort = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setSortText(e.target.value),
    []
  );
  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!label.trim() || !group.trim()) return;
      const parsed = Number.parseInt(sortText, 10);
      await onAdd(
        label.trim(),
        group.trim(),
        description.trim(),
        Number.isNaN(parsed) ? 100 : parsed
      );
      setLabel("");
      setDescription("");
    },
    [description, group, label, onAdd, sortText]
  );
  return {
    label,
    group,
    description,
    sortText,
    handleLabel,
    handleGroup,
    handleDesc,
    handleSort,
    handleSubmit,
  };
}

function AddTagForm({
  groups,
  busy,
  onAdd,
}: {
  groups: string[];
  busy: boolean;
  onAdd: (label: string, group: string, description: string, sortOrder: number) => Promise<void>;
}) {
  const f = useAddTagFormState(groups[0] ?? "Character", onAdd);

  return (
    <form className="mkCatAddForm" onSubmit={f.handleSubmit}>
      <input
        maxLength={48}
        placeholder="New tag label…"
        value={f.label}
        onChange={f.handleLabel}
        aria-label="New tag label"
      />
      <input
        maxLength={48}
        list="mkTagGroupList"
        placeholder="Group"
        value={f.group}
        onChange={f.handleGroup}
        aria-label="Tag group"
      />
      <input
        maxLength={500}
        placeholder="Criteria / description…"
        value={f.description}
        onChange={f.handleDesc}
        aria-label="New tag description"
      />
      <datalist id="mkTagGroupList">
        {groups.map((g) => (
          <option key={g} value={g} />
        ))}
      </datalist>
      <input
        type="number"
        min={0}
        max={9999}
        className="mkCatOrderInput"
        value={f.sortText}
        onChange={f.handleSort}
        aria-label="New tag sort order"
      />
      <button
        type="submit"
        className="mkBtn mkBtnPrimary mkBtnSm"
        disabled={busy || !f.label.trim()}
      >
        + Add tag
      </button>
    </form>
  );
}

interface TagRowProps {
  tag: CatalogTag;
  peers: CatalogTag[];
  busy: boolean;
  onSave: (
    id: string,
    label: string,
    group: string,
    description: string,
    sortOrder: number
  ) => Promise<void>;
  onDelete: (id: string, reassignTo?: string) => Promise<void>;
}

function useTagRowState({ tag, peers, onSave, onDelete }: Omit<TagRowProps, "busy">) {
  const [label, setLabel] = useState(tag.label);
  const [group, setGroup] = useState(tag.group);
  const [description, setDescription] = useState(tag.description);
  const [sortText, setSortText] = useState(String(tag.sortOrder));
  const [merging, setMerging] = useState(false);
  const [targetId, setTargetId] = useState("");

  const dirty =
    label.trim() !== tag.label ||
    group.trim() !== tag.group ||
    description.trim() !== tag.description ||
    Number(sortText) !== tag.sortOrder;

  const handleSave = useCallback(() => {
    const parsed = Number.parseInt(sortText, 10);
    void onSave(
      tag.id,
      label.trim(),
      group.trim(),
      description.trim(),
      Number.isNaN(parsed) ? tag.sortOrder : parsed
    );
  }, [description, group, label, onSave, sortText, tag.id, tag.sortOrder]);

  const handleDeleteClick = useCallback(() => {
    if (tag.itemCount > 0 && !merging) {
      setMerging(true);
      setTargetId(peers[0]?.id ?? "");
      return;
    }
    void onDelete(tag.id);
  }, [merging, onDelete, peers, tag.id, tag.itemCount]);

  return {
    label,
    group,
    description,
    sortText,
    merging,
    targetId,
    dirty,
    handleLabel: useCallback((e: ChangeEvent<HTMLInputElement>) => setLabel(e.target.value), []),
    handleGroup: useCallback((e: ChangeEvent<HTMLInputElement>) => setGroup(e.target.value), []),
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
    handleConfirmMerge: useCallback(
      () => void onDelete(tag.id, targetId || undefined),
      [onDelete, tag.id, targetId]
    ),
    handleCancelMerge: useCallback(() => setMerging(false), []),
  };
}

function TagMergeBar({
  tag,
  peers,
  busy,
  targetId,
  onTargetChange,
  onConfirm,
  onCancel,
}: {
  tag: CatalogTag;
  peers: CatalogTag[];
  busy: boolean;
  targetId: string;
  onTargetChange: (e: ChangeEvent<HTMLSelectElement>) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="mkCatMergeBar">
      <span>
        Merge {tag.itemCount} item(s) from #{tag.slug} into:
      </span>
      <select value={targetId} onChange={onTargetChange} aria-label="Merge target tag">
        <option value="">Remove tag without merging</option>
        {peers.map((p) => (
          <option key={p.id} value={p.id}>
            #{p.slug} ({p.group})
          </option>
        ))}
      </select>
      <button
        type="button"
        className="mkBtn mkBtnSm mkBtnDanger"
        disabled={busy}
        onClick={onConfirm}
      >
        Confirm
      </button>
      <button type="button" className="mkBtn mkBtnSm" onClick={onCancel}>
        Cancel
      </button>
    </div>
  );
}

function TagRow({ tag, peers, busy, onSave, onDelete }: TagRowProps) {
  const r = useTagRowState({ tag, peers, onSave, onDelete });

  return (
    <li className="mkCatRow">
      <div className="mkCatRowMain">
        <code className="mkSlugBadge">#{tag.slug}</code>
        <input
          maxLength={48}
          value={r.label}
          onChange={r.handleLabel}
          aria-label={`Label for ${tag.slug}`}
        />
        <input
          maxLength={48}
          list="mkTagGroupList"
          value={r.group}
          onChange={r.handleGroup}
          aria-label={`Group for ${tag.slug}`}
        />
        <input
          type="number"
          min={0}
          max={9999}
          className="mkCatOrderInput"
          value={r.sortText}
          onChange={r.handleSort}
          aria-label={`Order for ${tag.slug}`}
        />
        <span className="mkCatCount">
          {tag.itemCount} {tag.itemCount === 1 ? "item" : "items"}
        </span>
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
          disabled={busy}
          onClick={r.handleDeleteClick}
        >
          {tag.itemCount > 0 ? "Merge / Delete" : "Delete"}
        </button>
      </div>
      <input
        className="mkCatDescInput"
        maxLength={500}
        placeholder="Description / usage criteria…"
        aria-label={`Description for ${tag.slug}`}
        value={r.description}
        onChange={r.handleDesc}
      />
      {r.merging && (
        <TagMergeBar
          tag={tag}
          peers={peers}
          busy={busy}
          targetId={r.targetId}
          onTargetChange={r.handleTarget}
          onConfirm={r.handleConfirmMerge}
          onCancel={r.handleCancelMerge}
        />
      )}
    </li>
  );
}

function useTagAdminActions(reload: () => void, onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState("");
  const [errMsg, setErrMsg] = useState("");

  const runMutation = useCallback(
    async (op: () => Promise<string>) => {
      setBusy(true);
      setErrMsg("");
      setStatusMsg("");
      try {
        setStatusMsg(await op());
        reload();
        onChanged();
      } catch (err) {
        setErrMsg(err instanceof Error ? err.message : "Tag update failed.");
      } finally {
        setBusy(false);
      }
    },
    [onChanged, reload]
  );

  const handleAdd = useCallback(
    (label: string, group: string, description: string, sortOrder: number) =>
      runMutation(async () => {
        const created = await createCatalogTag({ label, group, description, sortOrder });
        return `Added #${created.slug} in ${created.group}.`;
      }),
    [runMutation]
  );

  const handleSave = useCallback(
    (id: string, label: string, group: string, description: string, sortOrder: number) =>
      runMutation(async () => {
        const updated = await updateCatalogTag(id, { label, group, description, sortOrder });
        return `Updated #${updated.slug}.`;
      }),
    [runMutation]
  );

  const handleDelete = useCallback(
    (id: string, reassignTo?: string) =>
      runMutation(async () => {
        const res = await deleteCatalogTag(id, reassignTo);
        return reassignTo
          ? `Merged into target tag (${res.reassignedCount} item(s) updated) and deleted.`
          : "Deleted tag.";
      }),
    [runMutation]
  );

  return { busy, statusMsg, errMsg, handleAdd, handleSave, handleDelete };
}

export function SeedbankTagAdminTab({ onChanged }: { onChanged: () => void }) {
  const { tags, loading, error, reload } = useCatalogTags();
  const actions = useTagAdminActions(reload, onChanged);

  const groups = useMemo(() => {
    const set = new Set(DEFAULT_GROUPS);
    for (const t of tags) set.add(t.group);
    return [...set];
  }, [tags]);

  return (
    <>
      <AddTagForm groups={groups} busy={actions.busy} onAdd={actions.handleAdd} />
      {(actions.errMsg || error) && (
        <div className="mkAudioBanner error">{actions.errMsg || error}</div>
      )}
      {actions.statusMsg && <div className="mkAudioBanner">{actions.statusMsg}</div>}
      {loading && tags.length === 0 ? (
        <p className="mkAuthorText">Loading managed tags…</p>
      ) : (
        <ul className="mkCatAdminList">
          {tags.map((tag) => (
            <TagRow
              key={`${tag.id}:${tag.label}:${tag.group}:${tag.description}:${tag.sortOrder}:${tag.itemCount}`}
              tag={tag}
              peers={tags.filter((o) => o.id !== tag.id)}
              busy={actions.busy}
              onSave={actions.handleSave}
              onDelete={actions.handleDelete}
            />
          ))}
        </ul>
      )}
    </>
  );
}
