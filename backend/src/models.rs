use crate::module_flags::ModuleCapabilities;
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentRef {
    pub role: String,
    pub slot: u8,
    pub child_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentRecord {
    pub sha256: String,
    pub kind: String,
    pub own_bytes_b64: String,
    pub raw_size: usize,
    pub refs: Vec<ComponentRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentBundle {
    pub version: u32,
    pub root_sha256: String,
    pub name: String,
    pub components: Vec<ComponentRecord>,
}

#[derive(Debug, Clone, Default)]
pub struct CatalogListQuery {
    pub q: Option<String>,
    pub kind: Option<String>,
    pub category: Option<String>,
    pub tags: Vec<String>,
    pub modules: Vec<String>,
    pub generators: Vec<String>,
    pub controls: Vec<String>,
    pub has_control: Option<bool>,
    pub is_tutorial: Option<bool>,
    pub include_tutorials: Option<bool>,
    pub tutorial_workspace: Option<String>,
    pub module_category: Option<String>,
    pub module_tag: Option<String>,
    pub bank: Option<String>,
    pub author: Option<String>,
    pub scope: Option<String>,
    pub sort: String,
    pub limit: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleBadge {
    pub slug: String,
    pub name: String,
    pub family: String,
    pub capabilities: ModuleCapabilities,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleBankBadge {
    pub slug: String,
    pub name: String,
    pub group: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogItemSummary {
    pub id: Uuid,
    pub slug: String,
    pub kind: String,
    pub root_sha256: String,
    pub title: String,
    pub summary: String,
    pub category: String,
    pub audition_notes: String,
    pub play_hint: String,
    pub visibility: String,
    pub is_official: bool,
    pub is_tutorial: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tutorial_workspace: Option<String>,
    pub sort_rank: i16,
    pub owner_sub: Option<String>,
    pub author_handle: String,
    pub is_owner: bool,
    pub can_edit: bool,
    pub starred: bool,
    pub star_count: i64,
    pub tags: Vec<String>,
    pub modules: Vec<ModuleBadge>,
    pub sample_banks: Vec<SampleBankBadge>,
    pub packed_size: i32,
    pub raw_size: i32,
    pub feature_bits: i16,
    pub instrument_count: i16,
    pub voice_count: i16,
    pub module_count: i16,
    pub wire_count: i16,
    pub mod_count: i16,
    pub pad_count: i16,
    pub bars: i16,
    pub bpm: f64,
    pub meter: [u8; 2],
    pub note_count: i32,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubComponentSummary {
    pub sha256: String,
    pub kind: String,
    pub role: String,
    pub slot: i16,
    pub depth: i32,
    pub module_count: i16,
    pub voice_count: i16,
    pub pad_count: i16,
    pub bars: i16,
    pub bpm: f64,
    pub note_count: i32,
    pub packed_size: i32,
    pub modules: Vec<ModuleBadge>,
    pub linked_item_slug: Option<String>,
    pub linked_item_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogItemDetail {
    pub item: CatalogItemSummary,
    pub sub_components: Vec<SubComponentSummary>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FacetBucket {
    pub value: String,
    pub label: String,
    pub count: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogFacets {
    pub kinds: Vec<FacetBucket>,
    pub categories: Vec<FacetBucket>,
    pub modules: Vec<FacetBucket>,
    pub generators: Vec<FacetBucket>,
    pub controls: Vec<FacetBucket>,
    pub tags: Vec<FacetBucket>,
    #[serde(default)]
    pub module_categories: Vec<FacetBucket>,
    #[serde(default)]
    pub module_tags: Vec<FacetBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogListResponse {
    pub items: Vec<CatalogItemSummary>,
    pub total: i64,
    pub facets: CatalogFacets,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateItemRequest {
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub audition_notes: String,
    #[serde(default)]
    pub play_hint: String,
    #[serde(default = "default_visibility")]
    pub visibility: String,
    #[serde(default)]
    pub is_official: bool,
    #[serde(default)]
    pub is_tutorial: bool,
    #[serde(default)]
    pub tutorial_workspace: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub bundle: ComponentBundle,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateItemRequest {
    pub title: Option<String>,
    pub summary: Option<String>,
    pub category: Option<String>,
    pub audition_notes: Option<String>,
    pub play_hint: Option<String>,
    pub visibility: Option<String>,
    #[serde(default)]
    pub is_official: Option<bool>,
    #[serde(default)]
    pub is_tutorial: Option<bool>,
    #[serde(default)]
    pub tutorial_workspace: Option<String>,
    #[serde(default)]
    pub sort_rank: Option<i16>,
    pub tags: Option<Vec<String>>,
    pub bundle: Option<ComponentBundle>,
}

fn default_visibility() -> String {
    "private".to_owned()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogCategory {
    pub id: Uuid,
    pub kind: String,
    pub name: String,
    pub description: String,
    pub sort_order: i16,
    pub item_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCategoryRequest {
    pub kind: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCategoryRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogTag {
    pub id: Uuid,
    pub slug: String,
    pub label: String,
    pub group: String,
    pub description: String,
    pub sort_order: i16,
    pub item_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateTagRequest {
    pub slug: Option<String>,
    pub label: String,
    pub group: String,
    #[serde(default)]
    pub description: String,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateTagRequest {
    pub slug: Option<String>,
    pub label: Option<String>,
    pub group: Option<String>,
    pub description: Option<String>,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleCategory {
    pub id: Uuid,
    pub name: String,
    pub description: String,
    pub sort_order: i16,
    pub module_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateModuleCategoryRequest {
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateModuleCategoryRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleTag {
    pub id: Uuid,
    pub slug: String,
    pub label: String,
    pub description: String,
    pub sort_order: i16,
    pub module_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateModuleTagRequest {
    pub slug: Option<String>,
    pub label: String,
    #[serde(default)]
    pub description: String,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateModuleTagRequest {
    pub slug: Option<String>,
    pub label: Option<String>,
    pub description: Option<String>,
    pub sort_order: Option<i16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModuleMeta {
    pub slug: String,
    pub name: String,
    pub category: String,
    pub sort_order: i16,
    pub tags: Vec<String>,
    pub capabilities: ModuleCapabilities,
    pub item_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateModuleMetaRequest {
    pub category: Option<String>,
    pub sort_order: Option<i16>,
    pub tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogModulesResponse {
    pub modules: Vec<CatalogModuleMeta>,
    pub categories: Vec<ModuleCategory>,
    pub tags: Vec<ModuleTag>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserProfile {
    pub sub: String,
    pub handle: String,
    pub display_name: String,
    pub role: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StarResponse {
    pub item_id: Uuid,
    pub starred: bool,
    pub star_count: i64,
}
