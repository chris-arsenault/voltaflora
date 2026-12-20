import { useCallback, type ChangeEvent } from "react";
import type { CatalogCategory } from "../catalog/types";
import { AUDITION_STYLES } from "./useCatalogCategories";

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

export function CategorySelectField({
  value,
  categories,
  loading,
  onChange,
}: {
  value: string;
  categories: CatalogCategory[];
  loading: boolean;
  onChange: (next: string) => void;
}) {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value),
    [onChange]
  );
  const hasValue = categories.some((c) => c.name === value);
  return (
    <label>
      Category
      <select
        aria-label="Category"
        value={value}
        disabled={loading && categories.length === 0}
        onChange={handleChange}
      >
        {loading && categories.length === 0 && <option value="">Loading categories…</option>}
        {!hasValue && value && <option value={value}>{value}</option>}
        {categories.map((cat) => (
          <option key={cat.id} value={cat.name}>
            {cat.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function AuditionStyleField({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value),
    [onChange]
  );
  const hasCustom = Boolean(value) && !AUDITION_STYLES.includes(value);
  return (
    <label>
      Audition style
      <select aria-label="Audition style" value={value} onChange={handleChange}>
        <option value="">Default</option>
        {hasCustom && <option value={value}>{value}</option>}
        {AUDITION_STYLES.filter(Boolean).map((style) => (
          <option key={style} value={style}>
            {style}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface PublishMetaFieldsProps {
  title: string;
  summary: string;
  category: string;
  categories: CatalogCategory[];
  categoriesLoading: boolean;
  auditionStyle: string;
  playHint: string;
  tagsText: string;
  visibility: "public" | "private";
  isAdmin: boolean;
  handle: string | null;
  isOfficial: boolean;
  onTitle: (v: string) => void;
  onSummary: (v: string) => void;
  onCategory: (v: string) => void;
  onAuditionStyle: (v: string) => void;
  onPlayHint: (v: string) => void;
  onTags: (v: string) => void;
  onVis: (v: "public" | "private") => void;
  onOfficial: (v: boolean) => void;
}

function PublishLongTextFields({
  summary,
  playHint,
  onSummary,
  onPlayHint,
}: {
  summary: string;
  playHint: string;
  onSummary: (v: string) => void;
  onPlayHint: (v: string) => void;
}) {
  const hSum = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => onSummary(e.target.value),
    [onSummary]
  );
  const hHint = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => onPlayHint(e.target.value),
    [onPlayHint]
  );
  return (
    <>
      <label className="mkFullField">
        Summary
        <input
          maxLength={240}
          placeholder="Musical character, macro controls, or playing tips…"
          value={summary}
          onChange={hSum}
        />
      </label>
      <label className="mkFullField">
        Playing hint (optional)
        <input
          maxLength={120}
          placeholder="e.g. Hold a chord or sweep Filter Cutoff"
          value={playHint}
          onChange={hHint}
        />
      </label>
    </>
  );
}

export function PublishMetaFields(p: PublishMetaFieldsProps) {
  const hTitle = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onTitle(e.target.value), [p]);
  const hTags = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onTags(e.target.value), [p]);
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
            aria-label="Visibility"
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
        <CategorySelectField
          value={p.category}
          categories={p.categories}
          loading={p.categoriesLoading}
          onChange={p.onCategory}
        />
        <AuditionStyleField value={p.auditionStyle} onChange={p.onAuditionStyle} />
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
      <PublishLongTextFields
        summary={p.summary}
        playHint={p.playHint}
        onSummary={p.onSummary}
        onPlayHint={p.onPlayHint}
      />
    </>
  );
}
