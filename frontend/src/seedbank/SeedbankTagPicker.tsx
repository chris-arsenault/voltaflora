import { useCallback, useMemo, type ChangeEvent } from "react";
import type { CatalogTag } from "../catalog/types";
import type { ShareDocumentKind } from "../documents/documentKinds";
import { DEFAULT_C_MINOR_SCALE_TEXT, parseAuditionNotes } from "../library/listenDocument";

function groupCatalogTags(tags: CatalogTag[]): Array<[string, CatalogTag[]]> {
  const map = new Map<string, CatalogTag[]>();
  for (const tag of tags) {
    const bucket = map.get(tag.group) ?? [];
    bucket.push(tag);
    map.set(tag.group, bucket);
  }
  return Array.from(map.entries());
}

function TagChipButton({
  slug,
  label,
  selected,
  disabled,
  onToggle,
}: {
  slug: string;
  label: string;
  selected: boolean;
  disabled: boolean;
  onToggle: (slug: string) => void;
}) {
  const handleClick = useCallback(() => onToggle(slug), [onToggle, slug]);
  return (
    <button
      type="button"
      className={selected ? "mkFacetChip active" : "mkFacetChip"}
      aria-pressed={selected}
      disabled={disabled && !selected}
      onClick={handleClick}
    >
      <span>{label}</span>
    </button>
  );
}

export function SeedbankTagPicker({
  selected,
  tags,
  loading,
  maxTags = 12,
  onChange,
}: {
  selected: string[];
  tags: CatalogTag[];
  loading: boolean;
  maxTags?: number;
  onChange: (next: string[]) => void;
}) {
  const groups = useMemo(() => groupCatalogTags(tags), [tags]);
  const atLimit = selected.length >= maxTags;

  const handleToggle = useCallback(
    (slug: string) => {
      if (selected.includes(slug)) {
        onChange(selected.filter((s) => s !== slug));
      } else if (selected.length < maxTags) {
        onChange([...selected, slug]);
      }
    },
    [maxTags, onChange, selected]
  );

  return (
    <div className="mkFullField mkTagPickerField">
      <div className="mkTagPickerHead">
        <span>Tags</span>
        <span className="mkFieldHint">
          {selected.length}/{maxTags} selected
        </span>
      </div>
      {loading && tags.length === 0 ? (
        <p className="mkFieldHint">Loading managed tags…</p>
      ) : (
        <div className="mkTagPickerGroups">
          {groups.map(([groupName, items]) => (
            <div key={groupName} className="mkTagPickerGroup">
              <span className="mkTagGroupLabel">{groupName}</span>
              <div className="mkChipList">
                {items.map((tag) => (
                  <TagChipButton
                    key={tag.id}
                    slug={tag.slug}
                    label={tag.label}
                    selected={selected.includes(tag.slug)}
                    disabled={atLimit}
                    onToggle={handleToggle}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function kindSupportsAuditionNotes(kind: ShareDocumentKind): boolean {
  return kind === "patch" || kind === "fx";
}

function validateAuditionDraft(raw: string): string {
  if (!raw.trim()) return "";
  try {
    parseAuditionNotes(raw, true);
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid 1-bar audition notes.";
  }
}

export function SeedbankAuditionNotesField({
  kind,
  value,
  onChange,
}: {
  kind: ShareDocumentKind;
  value: string;
  onChange: (next: string) => void;
}) {
  const handleChange = useCallback(
    (e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value),
    [onChange]
  );
  const handleClear = useCallback(() => onChange(""), [onChange]);
  const handleInsertScale = useCallback(() => onChange(DEFAULT_C_MINOR_SCALE_TEXT), [onChange]);
  const validationError = useMemo(() => validateAuditionDraft(value), [value]);

  if (!kindSupportsAuditionNotes(kind)) return null;

  return (
    <div className="mkFullField mkAuditionField">
      <div className="mkTagPickerHead">
        <label htmlFor="mkAuditionNotesInput">1-bar audition notes (optional)</label>
        <div className="mkInlineActions">
          {!value.trim() && (
            <button type="button" className="mkBtn mkBtnSm mkBtnGhost" onClick={handleInsertScale}>
              Insert C minor template
            </button>
          )}
          {value.trim() && (
            <button type="button" className="mkBtn mkBtnSm mkBtnGhost" onClick={handleClear}>
              Reset to default C minor
            </button>
          )}
        </div>
      </div>
      <textarea
        id="mkAuditionNotesInput"
        aria-label="1-bar audition notes"
        className="mkAuditionArea"
        rows={4}
        maxLength={2048}
        placeholder={
          "Leave blank for the default 1-bar C minor scale.\nOr write 1-bar sequencer notes:\nPlay C4 at 0 for 2 velocity 0.8\nPlay D#4 at 4 for 2 velocity 0.85"
        }
        value={value}
        onChange={handleChange}
      />
      <p className="mkFieldHint">
        Uses Voltaflora sequencer syntax (1 bar = 16 sixteenth steps; optional{" "}
        <code>Tempo 112</code>).{" "}
        {kind === "fx"
          ? "Played through a clean poly voice into your FX rack."
          : "Played directly into your patch on preview."}
      </p>
      {validationError && <p className="mkFormError">{validationError}</p>}
    </div>
  );
}
