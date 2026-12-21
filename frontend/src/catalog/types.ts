import type { ShareDocumentKind } from "../documents/documentKinds";

export interface ModuleCapabilities {
  isGenerator: boolean;
  isControl: boolean;
  isModulator: boolean;
  isProcessor: boolean;
  isUtility: boolean;
}

export interface ModuleBadge {
  slug: string;
  name: string;
  family: string;
  capabilities?: ModuleCapabilities;
}

export interface SampleBankBadge {
  slug: string;
  name: string;
  group: string;
}

/** Only the owner, anyone with the link, or listed in Seedbank. */
export type ItemVisibility = "private" | "link" | "public";

export interface CatalogItemSummary {
  id: string;
  slug: string;
  kind: ShareDocumentKind;
  rootSha256: string;
  title: string;
  summary: string;
  category: string;
  auditionNotes: string;
  playHint: string;
  visibility: ItemVisibility;
  isOfficial: boolean;
  isTutorial: boolean;
  tutorialWorkspace?: string | null;
  sortRank: number;
  ownerSub: string | null;
  authorHandle: string;
  isOwner: boolean;
  canEdit: boolean;
  starred: boolean;
  starCount: number;
  tags: string[];
  modules: ModuleBadge[];
  sampleBanks: SampleBankBadge[];
  packedSize: number;
  rawSize: number;
  featureBits: number;
  instrumentCount: number;
  voiceCount: number;
  moduleCount: number;
  wireCount: number;
  modCount: number;
  padCount: number;
  bars: number;
  bpm: number;
  meter: [number, number];
  noteCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface SubComponentSummary {
  sha256: string;
  kind: ShareDocumentKind;
  role: string;
  slot: number;
  depth: number;
  moduleCount: number;
  voiceCount: number;
  padCount: number;
  bars: number;
  bpm: number;
  noteCount: number;
  packedSize: number;
  modules: ModuleBadge[];
  linkedItemSlug: string | null;
  linkedItemTitle: string | null;
}

export interface CatalogItemDetail {
  item: CatalogItemSummary;
  subComponents: SubComponentSummary[];
}

export interface FacetBucket {
  value: string;
  label: string;
  count: number;
  group?: string;
  description?: string;
}

export interface CatalogFacets {
  kinds: FacetBucket[];
  categories: FacetBucket[];
  modules: FacetBucket[];
  generators: FacetBucket[];
  controls: FacetBucket[];
  tags: FacetBucket[];
  moduleCategories: FacetBucket[];
  moduleTags: FacetBucket[];
}

export interface CatalogListResponse {
  items: CatalogItemSummary[];
  total: number;
  facets: CatalogFacets;
}

export interface CatalogQuery {
  q?: string;
  kind?: ShareDocumentKind | "all";
  category?: string;
  tags?: string[];
  modules?: string[];
  generators?: string[];
  controls?: string[];
  hasControl?: boolean;
  isTutorial?: boolean;
  includeTutorials?: boolean;
  tutorialWorkspace?: string;
  moduleCategory?: string;
  moduleTag?: string;
  bank?: string;
  author?: string;
  scope?: "all" | "official" | "community" | "mine" | "starred" | "public";
  sort?: "featured" | "popular" | "newest" | "title";
  limit?: number;
  offset?: number;
}

export interface SaveCatalogInput {
  title: string;
  summary: string;
  category: string;
  auditionNotes?: string;
  playHint?: string;
  visibility: ItemVisibility;
  isOfficial?: boolean;
  isTutorial?: boolean;
  tutorialWorkspace?: string;
  tags: string[];
  doc: Record<string, unknown>;
}

export interface UpdateCatalogInput {
  title?: string;
  summary?: string;
  category?: string;
  auditionNotes?: string;
  playHint?: string;
  visibility?: ItemVisibility;
  isOfficial?: boolean;
  isTutorial?: boolean;
  tutorialWorkspace?: string | null;
  sortRank?: number;
  tags?: string[];
  doc?: Record<string, unknown>;
}

export interface CatalogCategory {
  id: string;
  kind: ShareDocumentKind;
  name: string;
  description: string;
  sortOrder: number;
  itemCount: number;
}

export interface CreateCategoryInput {
  kind: ShareDocumentKind;
  name: string;
  description?: string;
  sortOrder?: number;
}

export interface UpdateCategoryInput {
  name?: string;
  description?: string;
  sortOrder?: number;
}

export interface CatalogTag {
  id: string;
  slug: string;
  label: string;
  group: string;
  description: string;
  sortOrder: number;
  itemCount: number;
}

export interface CreateTagInput {
  slug?: string;
  label: string;
  group: string;
  description?: string;
  sortOrder?: number;
}

export interface UpdateTagInput {
  slug?: string;
  label?: string;
  group?: string;
  description?: string;
  sortOrder?: number;
}

export interface ModuleCategory {
  id: string;
  name: string;
  description: string;
  sortOrder: number;
  moduleCount: number;
}

export interface CreateModuleCategoryInput {
  name: string;
  description?: string;
  sortOrder?: number;
}

export interface UpdateModuleCategoryInput {
  name?: string;
  description?: string;
  sortOrder?: number;
}

export interface ModuleTag {
  id: string;
  slug: string;
  label: string;
  description: string;
  sortOrder: number;
  moduleCount: number;
}

export interface CreateModuleTagInput {
  slug?: string;
  label: string;
  description?: string;
  sortOrder?: number;
}

export interface UpdateModuleTagInput {
  slug?: string;
  label?: string;
  description?: string;
  sortOrder?: number;
}

export interface CatalogModuleMeta {
  slug: string;
  name: string;
  category: string;
  sortOrder: number;
  tags: string[];
  capabilities: ModuleCapabilities;
  itemCount: number;
}

export interface UpdateModuleMetaInput {
  category?: string;
  sortOrder?: number;
  tags?: string[];
}

export interface CatalogModulesResponse {
  modules: CatalogModuleMeta[];
  categories: ModuleCategory[];
  tags: ModuleTag[];
}

export interface UserProfile {
  sub: string;
  handle: string;
  displayName: string;
  role: "user" | "admin";
}

export interface StarResponse {
  itemId: string;
  starred: boolean;
  starCount: number;
}
