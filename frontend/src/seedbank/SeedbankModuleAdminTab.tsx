import { useCallback, useMemo, useState, type ChangeEvent } from "react";
import { updateModuleMeta } from "../catalog/taxonomyClient";
import type {
  CatalogModuleMeta,
  ModuleCapabilities,
  ModuleCategory,
  ModuleTag,
} from "../catalog/types";
import { ModuleCategoriesManager, ModuleTagsManager } from "./SeedbankModuleTaxonomies";
import { useCatalogModules } from "./useCatalogTaxonomy";

type ModuleAdminSubTab = "modules" | "categories" | "tags";
type CapFilter = "all" | "generator" | "control" | "modulator" | "processor" | "utility";

const CAP_LABELS: Array<[keyof ModuleCapabilities, string]> = [
  ["isGenerator", "GEN"],
  ["isControl", "CTRL"],
  ["isModulator", "MOD"],
  ["isProcessor", "PROC"],
  ["isUtility", "UTIL"],
];

function matchesCapFilter(caps: ModuleCapabilities, filter: CapFilter): boolean {
  if (filter === "all") return true;
  if (filter === "generator") return caps.isGenerator;
  if (filter === "control") return caps.isControl;
  if (filter === "modulator") return caps.isModulator;
  if (filter === "processor") return caps.isProcessor;
  return caps.isUtility;
}

function ModuleTagToggleChip({
  slug,
  label,
  selected,
  onToggle,
}: {
  slug: string;
  label: string;
  selected: boolean;
  onToggle: (slug: string) => void;
}) {
  const handleClick = useCallback(() => onToggle(slug), [onToggle, slug]);
  return (
    <button
      type="button"
      className={selected ? "mkFacetChip active" : "mkFacetChip"}
      aria-pressed={selected}
      onClick={handleClick}
    >
      #{label}
    </button>
  );
}

function CapBadges({ capabilities }: { capabilities: ModuleCapabilities }) {
  return (
    <span className="mkCapBadges">
      {CAP_LABELS.filter(([k]) => capabilities[k]).map(([k, badge]) => (
        <span key={k} className={`mkCapBadge cap-${badge.toLowerCase()}`}>
          {badge}
        </span>
      ))}
    </span>
  );
}

function ModuleMetaRow({
  mod,
  categories,
  allTags,
  busy,
  onSave,
}: {
  mod: CatalogModuleMeta;
  categories: ModuleCategory[];
  allTags: ModuleTag[];
  busy: boolean;
  onSave: (slug: string, category: string, tags: string[]) => Promise<void>;
}) {
  const [category, setCategory] = useState(mod.category);
  const [tags, setTags] = useState<string[]>(mod.tags);
  const [editingTags, setEditingTags] = useState(false);

  const dirty =
    category !== mod.category ||
    tags.length !== mod.tags.length ||
    tags.some((t) => !mod.tags.includes(t));

  const handleCat = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => setCategory(e.target.value),
    []
  );
  const handleToggleTags = useCallback(() => setEditingTags((v) => !v), []);
  const handleToggleTag = useCallback((slug: string) => {
    setTags((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));
  }, []);
  const handleSave = useCallback(
    () => void onSave(mod.slug, category, tags),
    [category, mod.slug, onSave, tags]
  );

  return (
    <li className="mkCatRow">
      <div className="mkCatRowMain mkModRowMain">
        <div className="mkModIdentity">
          <strong>{mod.name}</strong>
          <code className="mkSlugBadge">{mod.slug}</code>
          <CapBadges capabilities={mod.capabilities} />
        </div>
        <select value={category} onChange={handleCat} aria-label={`Category for ${mod.name}`}>
          {categories.map((c) => (
            <option key={c.id} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <button type="button" className="mkBtn mkBtnSm" onClick={handleToggleTags}>
          Tags ({tags.length})
        </button>
        <button
          type="button"
          className="mkBtn mkBtnSm mkBtnPrimary"
          disabled={busy || !dirty}
          onClick={handleSave}
        >
          Save
        </button>
      </div>
      {editingTags && (
        <div className="mkModTagsTray">
          {allTags.map((t) => (
            <ModuleTagToggleChip
              key={t.id}
              slug={t.slug}
              label={t.label}
              selected={tags.includes(t.slug)}
              onToggle={handleToggleTag}
            />
          ))}
        </div>
      )}
    </li>
  );
}

function ModuleListPanel({
  modules,
  categories,
  tags,
  busy,
  onSaveModule,
}: {
  modules: CatalogModuleMeta[];
  categories: ModuleCategory[];
  tags: ModuleTag[];
  busy: boolean;
  onSaveModule: (slug: string, category: string, nextTags: string[]) => Promise<void>;
}) {
  const [search, setSearch] = useState("");
  const [capFilter, setCapFilter] = useState<CapFilter>("all");
  const handleSearch = useCallback(
    (e: ChangeEvent<HTMLInputElement>) => setSearch(e.target.value),
    []
  );
  const handleCap = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => setCapFilter(e.target.value as CapFilter),
    []
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return modules.filter((m) => {
      if (!matchesCapFilter(m.capabilities, capFilter)) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.slug.toLowerCase().includes(q) ||
        m.category.toLowerCase().includes(q)
      );
    });
  }, [capFilter, modules, search]);

  return (
    <>
      <div className="mkCatAddForm">
        <input
          placeholder="Filter modules by name, slug, or category…"
          value={search}
          onChange={handleSearch}
          aria-label="Filter modules"
        />
        <select value={capFilter} onChange={handleCap} aria-label="Filter by capability">
          <option value="all">All capabilities</option>
          <option value="generator">Generators (GEN)</option>
          <option value="control">Control (CTRL)</option>
          <option value="modulator">Modulators (MOD)</option>
          <option value="processor">Processors (PROC)</option>
          <option value="utility">Utilities (UTIL)</option>
        </select>
      </div>
      <ul className="mkCatAdminList">
        {filtered.map((mod) => (
          <ModuleMetaRow
            key={`${mod.slug}:${mod.category}:${mod.tags.join(",")}`}
            mod={mod}
            categories={categories}
            allTags={tags}
            busy={busy}
            onSave={onSaveModule}
          />
        ))}
      </ul>
    </>
  );
}

function ModuleAdminContent({
  subTab,
  loading,
  modules,
  categories,
  tags,
  busy,
  onSaveModule,
  runMutation,
}: {
  subTab: ModuleAdminSubTab;
  loading: boolean;
  modules: CatalogModuleMeta[];
  categories: ModuleCategory[];
  tags: ModuleTag[];
  busy: boolean;
  onSaveModule: (slug: string, category: string, nextTags: string[]) => Promise<void>;
  runMutation: (op: () => Promise<string>) => Promise<void>;
}) {
  if (loading && modules.length === 0) {
    return <p className="mkAuthorText">Loading module catalog…</p>;
  }
  if (subTab === "categories") {
    return (
      <ModuleCategoriesManager categories={categories} busy={busy} runMutation={runMutation} />
    );
  }
  if (subTab === "tags") {
    return <ModuleTagsManager tags={tags} busy={busy} runMutation={runMutation} />;
  }
  return (
    <ModuleListPanel
      modules={modules}
      categories={categories}
      tags={tags}
      busy={busy}
      onSaveModule={onSaveModule}
    />
  );
}

function ModuleAdminTabList({
  subTab,
  setSubTab,
  moduleCount,
  categoryCount,
  tagCount,
}: {
  subTab: ModuleAdminSubTab;
  setSubTab: (t: ModuleAdminSubTab) => void;
  moduleCount: number;
  categoryCount: number;
  tagCount: number;
}) {
  const tabModules = useCallback(() => setSubTab("modules"), [setSubTab]);
  const tabCats = useCallback(() => setSubTab("categories"), [setSubTab]);
  const tabTags = useCallback(() => setSubTab("tags"), [setSubTab]);
  return (
    <div className="mkPublishTabs" role="tablist" aria-label="Module metadata sections">
      <button
        type="button"
        className="mkBtn mkBtnSm"
        aria-pressed={subTab === "modules"}
        onClick={tabModules}
      >
        Modules ({moduleCount})
      </button>
      <button
        type="button"
        className="mkBtn mkBtnSm"
        aria-pressed={subTab === "categories"}
        onClick={tabCats}
      >
        Module Categories ({categoryCount})
      </button>
      <button
        type="button"
        className="mkBtn mkBtnSm"
        aria-pressed={subTab === "tags"}
        onClick={tabTags}
      >
        Module Tags ({tagCount})
      </button>
    </div>
  );
}

export function SeedbankModuleAdminTab({ onChanged }: { onChanged: () => void }) {
  const { modules, categories, tags, loading, error, reload } = useCatalogModules();
  const [subTab, setSubTab] = useState<ModuleAdminSubTab>("modules");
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
        setErrMsg(err instanceof Error ? err.message : "Module metadata update failed.");
      } finally {
        setBusy(false);
      }
    },
    [onChanged, reload]
  );

  const handleSaveModule = useCallback(
    (slug: string, category: string, nextTags: string[]) =>
      runMutation(async () => {
        await updateModuleMeta(slug, { category, tags: nextTags });
        return `Saved module "${slug}".`;
      }),
    [runMutation]
  );

  const bannerError = errMsg || error;

  return (
    <>
      <ModuleAdminTabList
        subTab={subTab}
        setSubTab={setSubTab}
        moduleCount={modules.length}
        categoryCount={categories.length}
        tagCount={tags.length}
      />
      {bannerError && <div className="mkAudioBanner error">{bannerError}</div>}
      {statusMsg && <div className="mkAudioBanner">{statusMsg}</div>}
      <ModuleAdminContent
        subTab={subTab}
        loading={loading}
        modules={modules}
        categories={categories}
        tags={tags}
        busy={busy}
        onSaveModule={handleSaveModule}
        runMutation={runMutation}
      />
    </>
  );
}
