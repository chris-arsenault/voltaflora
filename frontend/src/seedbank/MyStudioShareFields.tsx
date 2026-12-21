import { useCallback, useState, type ChangeEvent, type SyntheticEvent } from "react";
import type { CatalogCategory } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { CategorySelectField, PublishAsField } from "./SeedbankPublishFields";
import { SeedbankAuditionNotesField, SeedbankTagPicker } from "./SeedbankTagPicker";
import { useCatalogTags } from "./useCatalogTaxonomy";

export interface ShareDraft {
  title: string;
  category: string;
  visibility: "public" | "private";
  summary: string;
  playHint: string;
  auditionNotes: string;
  tags: string[];
  isOfficial: boolean;
  isTutorial: boolean;
  keepLessonLink: boolean;
}

export interface ShareFieldsProps {
  kind: ShareDocumentKind;
  draft: ShareDraft;
  categories: CatalogCategory[];
  categoriesLoading: boolean;
  isAdmin: boolean;
  handle: string | null;
  tutorialWorkspace?: string;
  onChange: (patch: Partial<ShareDraft>) => void;
}

const VISIBILITY_OPTIONS = [
  { value: "public", label: "Everyone", hint: "Listed in Seedbank, with a link you can send." },
  { value: "private", label: "Only me", hint: "Saved to your account. Nobody else can open it." },
] as const;

function VisibilityChoice({ draft, onChange }: Pick<ShareFieldsProps, "draft" | "onChange">) {
  const current = draft.isOfficial ? "public" : draft.visibility;
  return (
    <fieldset className="mkShareVis" disabled={draft.isOfficial}>
      <legend>Who can open it</legend>
      <div className="mkShareVisRow">
        {VISIBILITY_OPTIONS.map((o) => (
          <label key={o.value} className={current === o.value ? "is-on" : ""}>
            <input
              type="radio"
              name="shareVisibility"
              value={o.value}
              checked={current === o.value}
              onChange={() => onChange({ visibility: o.value })}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      <span className="mkFieldHint">
        {VISIBILITY_OPTIONS.find((o) => o.value === current)?.hint}
      </span>
    </fieldset>
  );
}

function CheckField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <label className="mkFullField mkCheckField">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function TextField({
  label,
  value,
  max,
  placeholder,
  onChange,
}: {
  label: string;
  value: string;
  max: number;
  placeholder?: string;
  onChange: (next: string) => void;
}) {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value),
    [onChange]
  );
  return (
    <label className="mkFullField">
      {label}
      <input maxLength={max} placeholder={placeholder} value={value} onChange={handleChange} />
    </label>
  );
}

function detailsSummary(draft: ShareDraft): string {
  const set: string[] = [];
  if (draft.tags.length) set.push(`${draft.tags.length} tag${draft.tags.length === 1 ? "" : "s"}`);
  if (draft.summary.trim()) set.push("description");
  if (draft.playHint.trim()) set.push("playing tip");
  if (draft.auditionNotes.trim()) set.push("preview notes");
  return set.length ? set.join(", ") : "tags, description, playing tip";
}

function ShareDetails(p: ShareFieldsProps) {
  const { draft, onChange } = p;
  const [open, setOpen] = useState(false);
  const { tags, loading } = useCatalogTags(open);
  const handleToggle = useCallback(
    (e: SyntheticEvent<HTMLDetailsElement>) => setOpen(e.currentTarget.open),
    []
  );
  return (
    <details className="mkShareDetails" onToggle={handleToggle}>
      <summary>
        Details <small>{detailsSummary(draft)}</small>
      </summary>
      <div className="mkShareDetailsBody">
        <TextField
          label="Description"
          max={240}
          value={draft.summary}
          onChange={(summary) => onChange({ summary })}
        />
        <TextField
          label="Playing tip"
          max={120}
          placeholder="e.g. Hold a chord and sweep Filter Cutoff"
          value={draft.playHint}
          onChange={(playHint) => onChange({ playHint })}
        />
        <SeedbankTagPicker
          selected={draft.tags}
          tags={tags}
          loading={loading}
          onChange={(next) => onChange({ tags: next })}
        />
        <SeedbankAuditionNotesField
          kind={p.kind}
          value={draft.auditionNotes}
          onChange={(auditionNotes) => onChange({ auditionNotes })}
        />
        {p.isAdmin && (
          <PublishAsField
            label={p.handle ? `Personal (@${p.handle})` : "Personal account"}
            isOfficial={draft.isOfficial}
            onOfficial={(isOfficial) => onChange({ isOfficial })}
          />
        )}
        <CheckField
          label="Tutorial item (left out of the default Seedbank list)"
          checked={draft.isTutorial}
          onChange={(isTutorial) => onChange({ isTutorial })}
        />
      </div>
    </details>
  );
}

export function ShareFields(p: ShareFieldsProps) {
  const { draft, onChange } = p;
  return (
    <>
      <TextField
        label="Title"
        max={96}
        value={draft.title}
        onChange={(title) => onChange({ title })}
      />
      <CategorySelectField
        value={draft.category}
        categories={p.categories}
        loading={p.categoriesLoading}
        onChange={(category) => onChange({ category })}
      />
      <VisibilityChoice draft={draft} onChange={onChange} />
      {p.tutorialWorkspace && (
        <CheckField
          label={`Retain as Pathiel tutorial target (${p.tutorialWorkspace})`}
          checked={draft.keepLessonLink}
          onChange={(keepLessonLink) => onChange({ keepLessonLink })}
        />
      )}
      <ShareDetails {...p} />
    </>
  );
}
