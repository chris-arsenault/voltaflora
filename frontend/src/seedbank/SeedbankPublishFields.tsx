import { useCallback, type ChangeEvent } from "react";

export function PublishAsField({
  label,
  isOfficial,
  onOfficial,
}: {
  label: string;
  isOfficial: boolean;
  onOfficial: (v: boolean) => void;
}) {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => onOfficial(e.target.value === "official"),
    [onOfficial]
  );
  return (
    <label>
      Publish as
      <select
        aria-label="Publish as"
        value={isOfficial ? "official" : "personal"}
        onChange={handleChange}
      >
        <option value="personal">{label}</option>
        <option value="official">Official Voltaflora</option>
      </select>
    </label>
  );
}

export interface PublishMetaFieldsProps {
  title: string;
  summary: string;
  category: string;
  tagsText: string;
  visibility: "public" | "private";
  isAdmin: boolean;
  handle: string | null;
  isOfficial: boolean;
  onTitle: (v: string) => void;
  onSummary: (v: string) => void;
  onCategory: (v: string) => void;
  onTags: (v: string) => void;
  onVis: (v: "public" | "private") => void;
  onOfficial: (v: boolean) => void;
}

export function PublishMetaFields(p: PublishMetaFieldsProps) {
  const hTitle = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onTitle(e.target.value), [p]);
  const hCat = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onCategory(e.target.value), [p]);
  const hTags = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onTags(e.target.value), [p]);
  const hSum = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onSummary(e.target.value), [p]);
  const hVis = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) =>
      p.onVis(e.target.value === "private" ? "private" : "public"),
    [p]
  );
  const personalLabel = p.handle ? `Personal (@${p.handle})` : "Personal account";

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
          <select
            value={p.isOfficial ? "public" : p.visibility}
            disabled={p.isOfficial}
            onChange={hVis}
          >
            <option value="public">Shared (public Seedbank &amp; library)</option>
            <option value="private">Private (only visible to me)</option>
          </select>
        </label>
        {p.isAdmin && (
          <PublishAsField
            label={personalLabel}
            isOfficial={p.isOfficial}
            onOfficial={p.onOfficial}
          />
        )}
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
