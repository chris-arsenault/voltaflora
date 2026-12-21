import { useCallback, type ChangeEvent } from "react";
import type { CatalogCategory, CatalogTag } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { SeedbankAuditionNotesField, SeedbankTagPicker } from "./SeedbankTagPicker";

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
  const selectedCat = categories.find((c) => c.name === value);
  const hasValue = Boolean(selectedCat);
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
      {selectedCat?.description && <span className="mkFieldHint">{selectedCat.description}</span>}
    </label>
  );
}

export interface PublishMetaFieldsProps {
  kind: ShareDocumentKind;
  title: string;
  summary: string;
  category: string;
  categories: CatalogCategory[];
  categoriesLoading: boolean;
  auditionNotes: string;
  playHint: string;
  selectedTags: string[];
  availableTags: CatalogTag[];
  tagsLoading: boolean;
  visibility: "public" | "private";
  isAdmin: boolean;
  handle: string | null;
  isOfficial: boolean;
  isTutorial: boolean;
  tutorialWorkspace?: string;
  retainTutorialTarget?: boolean;
  onTitle: (v: string) => void;
  onSummary: (v: string) => void;
  onCategory: (v: string) => void;
  onAuditionNotes: (v: string) => void;
  onPlayHint: (v: string) => void;
  onTags: (v: string[]) => void;
  onVis: (v: "public" | "private") => void;
  onOfficial: (v: boolean) => void;
  onTutorial: (v: boolean) => void;
  onRetainTutorialTarget?: (v: boolean) => void;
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

function TutorialCheckFields({
  p,
  onTutorial,
}: {
  p: PublishMetaFieldsProps;
  onTutorial: (e: ChangeEvent<HTMLInputElement>) => void;
}) {
  return (
    <>
      <label className="mkFullField mkCheckField">
        <input type="checkbox" checked={p.isTutorial} onChange={onTutorial} />
        <span>Tutorial item (excluded from default Seedbank browse)</span>
      </label>
      {p.tutorialWorkspace && p.onRetainTutorialTarget && (
        <label className="mkFullField mkCheckField">
          <input
            type="checkbox"
            checked={Boolean(p.retainTutorialTarget)}
            onChange={(e) => p.onRetainTutorialTarget?.(e.target.checked)}
          />
          <span>Retain as Pathiel tutorial target ({p.tutorialWorkspace})</span>
        </label>
      )}
    </>
  );
}

export function PublishMetaFields(p: PublishMetaFieldsProps) {
  const hTitle = useCallback((e: ChangeEvent<HTMLInputElement>) => p.onTitle(e.target.value), [p]);
  const hVis = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) =>
      p.onVis(e.target.value === "private" ? "private" : "public"),
    [p]
  );
  const hTutorial = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => p.onTutorial(e.target.checked),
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
      </div>
      <PublishLongTextFields
        summary={p.summary}
        playHint={p.playHint}
        onSummary={p.onSummary}
        onPlayHint={p.onPlayHint}
      />
      <SeedbankTagPicker
        selected={p.selectedTags}
        tags={p.availableTags}
        loading={p.tagsLoading}
        onChange={p.onTags}
      />
      <SeedbankAuditionNotesField
        kind={p.kind}
        value={p.auditionNotes}
        onChange={p.onAuditionNotes}
      />
      <TutorialCheckFields p={p} onTutorial={hTutorial} />
    </>
  );
}
