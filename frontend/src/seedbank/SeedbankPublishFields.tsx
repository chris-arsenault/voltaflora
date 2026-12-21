import { useCallback, type ChangeEvent } from "react";
import type { CatalogCategory } from "../catalog/types";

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
