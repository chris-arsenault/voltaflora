import type { ShareDocumentKind } from "../documents/documentKinds";

export interface ModuleBadge {
  slug: string;
  name: string;
  family: string;
}

export interface SampleBankBadge {
  slug: string;
  name: string;
  group: string;
}

export interface CatalogItemSummary {
  id: string;
  slug: string;
  kind: ShareDocumentKind;
  rootSha256: string;
  title: string;
  summary: string;
  category: string;
  auditionStyle: string;
  playHint: string;
  visibility: "private" | "public";
  isOfficial: boolean;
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
}

export interface CatalogFacets {
  kinds: FacetBucket[];
  categories: FacetBucket[];
  modules: FacetBucket[];
  tags: FacetBucket[];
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
  tag?: string;
  modules?: string[];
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
  auditionStyle?: string;
  playHint?: string;
  visibility: "private" | "public";
  isOfficial?: boolean;
  tags: string[];
  doc: Record<string, unknown>;
}

export interface UpdateCatalogInput {
  title?: string;
  summary?: string;
  category?: string;
  auditionStyle?: string;
  playHint?: string;
  visibility?: "private" | "public";
  isOfficial?: boolean;
  sortRank?: number;
  tags?: string[];
  doc?: Record<string, unknown>;
}

export interface CatalogCategory {
  id: string;
  kind: ShareDocumentKind;
  name: string;
  sortOrder: number;
  itemCount: number;
}

export interface CreateCategoryInput {
  kind: ShareDocumentKind;
  name: string;
  sortOrder?: number;
}

export interface UpdateCategoryInput {
  name?: string;
  sortOrder?: number;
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
