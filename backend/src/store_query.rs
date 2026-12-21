use crate::agent_text::{bank_badge, kind_code, kind_name, module_badge};
use crate::auth::UserClaims;
use crate::error::{Error, Result};
use crate::models::{
    CatalogFacets, CatalogItemSummary, CatalogListQuery, CatalogListResponse, FacetBucket,
    ModuleBadge, SampleBankBadge, SubComponentSummary,
};
use crate::module_flags::{control_slugs_vec, module_capabilities};
use crate::store_modules;
use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, QueryBuilder, Row, postgres::PgRow};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Debug, Clone, Copy)]
pub struct Viewer<'a> {
    pub sub: &'a str,
    pub is_admin: bool,
}

impl<'a> Viewer<'a> {
    pub fn from_claims(claims: &'a UserClaims) -> Self {
        Self {
            sub: &claims.sub,
            is_admin: claims.is_admin(),
        }
    }
}

pub fn decode_module_badges_with_categories(
    slugs: &[String],
    cat_map: &HashMap<String, String>,
) -> Vec<ModuleBadge> {
    slugs
        .iter()
        .map(|s| {
            let mut badge = module_badge(s);
            if let Some(cat) = cat_map.get(s) {
                badge.family = cat.clone();
            }
            badge
        })
        .collect()
}

pub fn decode_bank_badges(slugs: &[String]) -> Vec<SampleBankBadge> {
    slugs.iter().map(|s| bank_badge(s)).collect()
}

pub fn unpack_meter(packed: i16) -> [u8; 2] {
    let num = u8::try_from((packed >> 8) & 0xff).unwrap_or(0);
    let den = u8::try_from(packed & 0xff).unwrap_or(0);
    [num, den]
}

fn normalize_slug_list(raw_list: &[String]) -> Vec<String> {
    raw_list
        .iter()
        .flat_map(|raw| raw.split(','))
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect()
}

#[derive(Clone, Copy)]
enum TutorialFilter {
    Exclude,
    IncludeAll,
    OnlyTutorials,
}

impl TutorialFilter {
    fn from_query(is_tutorial: Option<bool>, include_tutorials: Option<bool>) -> Self {
        match is_tutorial {
            Some(true) => Self::OnlyTutorials,
            Some(false) => Self::Exclude,
            None => {
                if include_tutorials == Some(true) {
                    Self::IncludeAll
                } else {
                    Self::Exclude
                }
            }
        }
    }
}

#[derive(Clone)]
struct ResolvedFilters {
    q: Option<String>,
    kind_code: Option<i16>,
    category: Option<String>,
    tags: Vec<String>,
    module_slugs: Vec<String>,
    has_control: Option<bool>,
    tutorial_filter: TutorialFilter,
    tutorial_workspace: Option<String>,
    module_category_slugs: Option<Vec<String>>,
    module_tag_slugs: Option<Vec<String>>,
    bank_slug: Option<String>,
    author: Option<String>,
    scope: String,
}

async fn resolve_filters(
    pool: &PgPool,
    query: &CatalogListQuery,
    viewer_sub: Option<&str>,
) -> Result<ResolvedFilters> {
    let resolved_kind = match query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(k) => Some(
            kind_code(k).ok_or_else(|| Error::BadRequest(format!("unknown document kind: {k}")))?,
        ),
        None => None,
    };
    let scope = query
        .scope
        .as_deref()
        .unwrap_or("all")
        .trim()
        .to_ascii_lowercase();
    if matches!(scope.as_str(), "mine" | "starred") && viewer_sub.is_none() {
        return Err(Error::Unauthorized(
            "sign in required for personal catalog scopes".into(),
        ));
    }
    let mut required_modules = normalize_slug_list(&query.modules);
    for slug in normalize_slug_list(&query.generators)
        .into_iter()
        .chain(normalize_slug_list(&query.controls))
    {
        if !required_modules.contains(&slug) {
            required_modules.push(slug);
        }
    }
    let module_category_slugs = match query
        .module_category
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(cat) => Some(store_modules::module_slugs_for_category(pool, cat).await?),
        None => None,
    };
    let module_tag_slugs = match query
        .module_tag
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(tag) => Some(store_modules::module_slugs_for_tag(pool, tag).await?),
        None => None,
    };
    Ok(ResolvedFilters {
        q: query
            .q
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        kind_code: resolved_kind,
        category: query
            .category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        tags: normalize_slug_list(&query.tags),
        module_slugs: required_modules,
        has_control: query.has_control,
        tutorial_filter: if query
            .tutorial_workspace
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
        {
            TutorialFilter::IncludeAll
        } else {
            TutorialFilter::from_query(query.is_tutorial, query.include_tutorials)
        },
        tutorial_workspace: query
            .tutorial_workspace
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        module_category_slugs,
        module_tag_slugs,
        bank_slug: query
            .bank
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase),
        author: query
            .author
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        scope,
    })
}

fn push_visibility_and_scope(
    qb: &mut QueryBuilder<'_, Postgres>,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) {
    match (filters.scope.as_str(), viewer_sub) {
        ("mine", Some(sub)) => {
            qb.push(" AND i.owner_sub = ")
                .push_bind(sub.to_owned())
                .push(" AND i.is_official = FALSE");
        }
        ("starred", Some(sub)) => {
            qb.push(" AND (i.visibility = 'public' OR i.owner_sub = ")
                .push_bind(sub.to_owned())
                .push(") AND EXISTS (SELECT 1 FROM user_stars us WHERE us.item_id = i.id AND us.user_sub = ")
                .push_bind(sub.to_owned())
                .push(")");
        }
        ("official", _) => {
            qb.push(" AND i.visibility = 'public' AND i.is_official = TRUE");
        }
        ("community", _) => {
            qb.push(" AND i.visibility = 'public' AND i.is_official = FALSE");
        }
        ("all_accessible", Some(sub)) => {
            qb.push(" AND (i.visibility = 'public' OR i.owner_sub = ")
                .push_bind(sub.to_owned())
                .push(")");
        }
        _ => {
            qb.push(" AND i.visibility = 'public'");
        }
    }
    match filters.tutorial_filter {
        TutorialFilter::Exclude => {
            qb.push(" AND i.is_tutorial = FALSE");
        }
        TutorialFilter::OnlyTutorials => {
            qb.push(" AND i.is_tutorial = TRUE");
        }
        TutorialFilter::IncludeAll => {}
    }
    if let Some(ws) = &filters.tutorial_workspace {
        qb.push(" AND i.tutorial_workspace = ")
            .push_bind(ws.clone());
    }
}

#[derive(Clone, Copy)]
enum FacetSkip {
    None,
    Kind,
    Category,
    ModuleCategory,
    ModuleTag,
}

fn push_facet_filters(
    qb: &mut QueryBuilder<'_, Postgres>,
    filters: &ResolvedFilters,
    skip: FacetSkip,
) {
    if !matches!(skip, FacetSkip::Kind)
        && let Some(kc) = filters.kind_code
    {
        qb.push(" AND i.kind_code = ").push_bind(kc);
    }
    if let Some(q) = &filters.q {
        qb.push(" AND i.search_tsv @@ websearch_to_tsquery('english', ")
            .push_bind(q.clone())
            .push(")");
    }
    if !matches!(skip, FacetSkip::Category)
        && let Some(cat) = &filters.category
    {
        qb.push(" AND lower(i.category) = lower(")
            .push_bind(cat.clone())
            .push(")");
    }
    for tag in &filters.tags {
        qb.push(
            " AND EXISTS (SELECT 1 FROM catalog_item_tags ct WHERE ct.item_id = i.id AND ct.tag = ",
        )
        .push_bind(tag.clone())
        .push(")");
    }
    push_bitmask_and_author_filters(qb, filters, skip);
}

fn push_bitmask_and_author_filters(
    qb: &mut QueryBuilder<'_, Postgres>,
    filters: &ResolvedFilters,
    skip: FacetSkip,
) {
    if !filters.module_slugs.is_empty() {
        qb.push(" AND c.module_slugs @> ")
            .push_bind(filters.module_slugs.clone());
    }
    push_capability_and_module_meta_filters(qb, filters, skip);
    if let Some(bank) = &filters.bank_slug {
        qb.push(" AND c.bank_slugs @> ARRAY[")
            .push_bind(bank.clone())
            .push("]::text[]");
    }
    if let Some(author) = &filters.author {
        if author.eq_ignore_ascii_case("voltaflora") {
            qb.push(" AND i.is_official = TRUE");
        } else {
            qb.push(" AND i.is_official = FALSE AND lower(u.handle) = lower(")
                .push_bind(author.clone())
                .push(")");
        }
    }
}

fn push_capability_and_module_meta_filters(
    qb: &mut QueryBuilder<'_, Postgres>,
    filters: &ResolvedFilters,
    skip: FacetSkip,
) {
    if let Some(has_ctrl) = filters.has_control {
        let ctrl_slugs = control_slugs_vec().to_vec();
        if has_ctrl {
            qb.push(" AND c.module_slugs && ").push_bind(ctrl_slugs);
        } else {
            qb.push(" AND NOT (c.module_slugs && ")
                .push_bind(ctrl_slugs)
                .push(")");
        }
    }
    if !matches!(skip, FacetSkip::ModuleCategory)
        && let Some(slugs) = &filters.module_category_slugs
    {
        if slugs.is_empty() {
            qb.push(" AND FALSE");
        } else {
            qb.push(" AND c.module_slugs && ").push_bind(slugs.clone());
        }
    }
    if !matches!(skip, FacetSkip::ModuleTag)
        && let Some(slugs) = &filters.module_tag_slugs
    {
        if slugs.is_empty() {
            qb.push(" AND FALSE");
        } else {
            qb.push(" AND c.module_slugs && ").push_bind(slugs.clone());
        }
    }
}

fn push_sort_order(qb: &mut QueryBuilder<'_, Postgres>, sort: &str, fts_query: Option<&str>) {
    match sort {
        "newest" => {
            qb.push(" ORDER BY i.created_at DESC, i.title ASC");
        }
        "title" => {
            qb.push(" ORDER BY lower(i.title) ASC, i.created_at DESC");
        }
        "popular" => {
            qb.push(
                " ORDER BY star_count DESC, i.is_official DESC, i.sort_rank ASC, i.created_at DESC",
            );
        }
        _ => {
            if let Some(q) = fts_query {
                qb.push(" ORDER BY ts_rank_cd(i.search_tsv, websearch_to_tsquery('english', ")
                    .push_bind(q.to_owned())
                    .push(")) DESC, i.is_official DESC, i.sort_rank ASC, i.created_at DESC");
            } else {
                qb.push(" ORDER BY i.is_official DESC, i.sort_rank ASC, star_count DESC, i.created_at DESC");
            }
        }
    }
}

pub const ITEM_SUMMARY_SELECT: &str = "
SELECT
    i.id,
    i.slug,
    i.kind_code,
    i.root_sha256,
    i.title,
    i.summary,
    i.category,
    i.audition_notes,
    i.play_hint,
    i.visibility,
    i.is_official,
    i.is_tutorial,
    i.tutorial_workspace,
    i.sort_rank,
    i.owner_sub,
    CASE WHEN i.is_official THEN 'Voltaflora' ELSE COALESCE(u.handle, 'Community') END AS author_handle,
    (SELECT COUNT(*) FROM user_stars s WHERE s.item_id = i.id) AS star_count,
    COALESCE((SELECT array_agg(t.tag ORDER BY t.tag) FROM catalog_item_tags t WHERE t.item_id = i.id), ARRAY[]::text[]) AS tags,
    c.module_slugs,
    c.bank_slugs,
    c.packed_size,
    c.raw_size,
    c.feature_bits,
    c.instrument_count,
    c.voice_count,
    c.module_count,
    c.wire_count,
    c.mod_count,
    c.pad_count,
    c.bars,
    c.bpm_x100,
    c.meter_packed,
    c.note_count,
    i.created_at,
    i.updated_at,
";

pub fn map_item_summary_row(
    row: &PgRow,
    viewer: Option<Viewer<'_>>,
    module_cat_map: &HashMap<String, String>,
) -> CatalogItemSummary {
    let kc: i16 = row.get("kind_code");
    let kind = kind_name(kc).to_owned();
    let root_bytes: Vec<u8> = row.get("root_sha256");
    let is_official: bool = row.get("is_official");
    let owner_sub: Option<String> = row.get("owner_sub");
    let is_owner = match (viewer, owner_sub.as_deref()) {
        (Some(v), Some(o)) => v.sub == o,
        _ => false,
    };
    let can_edit = viewer.is_some_and(|v| v.is_admin || (is_owner && !is_official));
    let module_slugs: Vec<String> = row.get("module_slugs");
    let bank_slugs: Vec<String> = row.get("bank_slugs");
    let bpm_x100: i32 = row.get("bpm_x100");
    let meter_packed: i16 = row.get("meter_packed");
    let created_at: DateTime<Utc> = row.get("created_at");
    let updated_at: DateTime<Utc> = row.get("updated_at");

    CatalogItemSummary {
        id: row.get("id"),
        slug: row.get("slug"),
        kind,
        root_sha256: hex::encode(root_bytes),
        title: row.get("title"),
        summary: row.get("summary"),
        category: row.get("category"),
        audition_notes: row.get("audition_notes"),
        play_hint: row.get("play_hint"),
        visibility: row.get("visibility"),
        is_official,
        is_tutorial: row.get("is_tutorial"),
        tutorial_workspace: row.get("tutorial_workspace"),
        sort_rank: row.get("sort_rank"),
        owner_sub,
        author_handle: row.get("author_handle"),
        is_owner,
        can_edit,
        starred: row.get("starred"),
        star_count: row.get("star_count"),
        tags: row.get("tags"),
        modules: decode_module_badges_with_categories(&module_slugs, module_cat_map),
        sample_banks: decode_bank_badges(&bank_slugs),
        packed_size: row.get("packed_size"),
        raw_size: row.get("raw_size"),
        feature_bits: row.get("feature_bits"),
        instrument_count: row.get("instrument_count"),
        voice_count: row.get("voice_count"),
        module_count: row.get("module_count"),
        wire_count: row.get("wire_count"),
        mod_count: row.get("mod_count"),
        pad_count: row.get("pad_count"),
        bars: row.get("bars"),
        bpm: f64::from(bpm_x100) / 100.0,
        meter: unpack_meter(meter_packed),
        note_count: row.get("note_count"),
        created_at,
        updated_at,
    }
}

pub async fn query_catalog_list(
    pool: &PgPool,
    query: &CatalogListQuery,
    viewer: Option<Viewer<'_>>,
) -> Result<CatalogListResponse> {
    let viewer_sub = viewer.map(|v| v.sub);
    let filters = resolve_filters(pool, query, viewer_sub).await?;
    let limit = query.limit.clamp(1, 100);
    let offset = query.offset.max(0);

    let mut count_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT COUNT(*) FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256 LEFT JOIN users u ON u.sub = i.owner_sub WHERE TRUE",
    );
    push_visibility_and_scope(&mut count_qb, &filters, viewer_sub);
    push_facet_filters(&mut count_qb, &filters, FacetSkip::None);
    let total: i64 = count_qb.build_query_scalar().fetch_one(pool).await?;

    let mut list_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(ITEM_SUMMARY_SELECT);
    if let Some(sub) = viewer_sub {
        list_qb
            .push(" EXISTS (SELECT 1 FROM user_stars s WHERE s.item_id = i.id AND s.user_sub = ")
            .push_bind(sub.to_owned())
            .push(") AS starred");
    } else {
        list_qb.push(" FALSE AS starred");
    }
    list_qb.push(
        " FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256 LEFT JOIN users u ON u.sub = i.owner_sub WHERE TRUE",
    );
    push_visibility_and_scope(&mut list_qb, &filters, viewer_sub);
    push_facet_filters(&mut list_qb, &filters, FacetSkip::None);
    push_sort_order(&mut list_qb, &query.sort, filters.q.as_deref());
    list_qb
        .push(" LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);

    let rows = list_qb.build().fetch_all(pool).await?;
    let module_cat_map = store_modules::load_module_category_map(pool).await?;
    let items = rows
        .iter()
        .map(|row| map_item_summary_row(row, viewer, &module_cat_map))
        .collect();
    let facets = query_facets(pool, &filters, viewer_sub).await?;

    Ok(CatalogListResponse {
        items,
        total,
        facets,
    })
}

async fn query_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<CatalogFacets> {
    let mut kind_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT i.kind_code, COUNT(*) AS cnt FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256 LEFT JOIN users u ON u.sub = i.owner_sub WHERE TRUE",
    );
    push_visibility_and_scope(&mut kind_qb, filters, viewer_sub);
    push_facet_filters(&mut kind_qb, filters, FacetSkip::Kind);
    kind_qb.push(" GROUP BY i.kind_code ORDER BY i.kind_code ASC");
    let kind_rows = kind_qb.build().fetch_all(pool).await?;
    let kinds = kind_rows
        .into_iter()
        .map(|r| {
            let kc: i16 = r.get("kind_code");
            let slug = kind_name(kc).to_owned();
            FacetBucket {
                label: kind_display_label(&slug).to_owned(),
                value: slug,
                count: r.get("cnt"),
                group: None,
                description: None,
            }
        })
        .collect();

    let categories = query_category_facets(pool, filters, viewer_sub).await?;
    let (modules, generators, controls) = query_module_facets(pool, filters, viewer_sub).await?;
    let tags = query_tag_facets(pool, filters, viewer_sub).await?;
    let module_categories = query_module_category_facets(pool, filters, viewer_sub).await?;
    let module_tags = query_module_tag_facets(pool, filters, viewer_sub).await?;

    Ok(CatalogFacets {
        kinds,
        categories,
        modules,
        generators,
        controls,
        tags,
        module_categories,
        module_tags,
    })
}

fn kind_display_label(slug: &str) -> &'static str {
    match slug {
        "project" => "Projects",
        "patch" => "Patches",
        "fx" => "Effects",
        "kit" => "Kits",
        "sketch" => "Sequences",
        "notes" => "Notes",
        "drums" => "Drums",
        _ => "Items",
    }
}

fn non_empty_opt(s: String) -> Option<String> {
    let trimmed = s.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

async fn query_category_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<Vec<FacetBucket>> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT i.category, COALESCE(MAX(cc.description), '') AS description, COUNT(*) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         LEFT JOIN catalog_categories cc ON cc.kind_code = i.kind_code AND cc.name = i.category
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE TRUE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, FacetSkip::Category);
    qb.push(
        " GROUP BY i.category ORDER BY MIN(COALESCE(cc.sort_order, 200)) ASC, cnt DESC, i.category ASC LIMIT 64",
    );
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let cat: String = r.get("category");
            let desc: String = r.get("description");
            FacetBucket {
                value: cat.clone(),
                label: cat,
                count: r.get("cnt"),
                group: None,
                description: non_empty_opt(desc),
            }
        })
        .collect())
}

async fn query_module_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<(Vec<FacetBucket>, Vec<FacetBucket>, Vec<FacetBucket>)> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT mod_slug, COUNT(DISTINCT i.id) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         CROSS JOIN LATERAL unnest(c.module_slugs) AS mod_slug
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE TRUE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, FacetSkip::None);
    qb.push(" GROUP BY mod_slug ORDER BY cnt DESC, mod_slug ASC");
    let rows = qb.build().fetch_all(pool).await?;

    let mut modules = Vec::new();
    let mut generators = Vec::new();
    let mut controls = Vec::new();
    for r in rows {
        let slug: String = r.get("mod_slug");
        let count: i64 = r.get("cnt");
        let badge = module_badge(&slug);
        let caps = module_capabilities(&slug);
        let bucket = FacetBucket {
            value: slug,
            label: badge.name,
            count,
            group: None,
            description: None,
        };
        if caps.is_generator {
            generators.push(bucket.clone());
        }
        if caps.is_control {
            controls.push(bucket.clone());
        }
        if modules.len() < 32 {
            modules.push(bucket);
        }
    }
    Ok((modules, generators, controls))
}

async fn query_tag_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<Vec<FacetBucket>> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT ct.tag, t.label, t.group_name, t.description, COUNT(*) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         JOIN catalog_item_tags ct ON ct.item_id = i.id
         JOIN catalog_tags t ON t.slug = ct.tag
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE TRUE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, FacetSkip::None);
    qb.push(" GROUP BY ct.tag, t.label, t.group_name, t.description, t.sort_order ORDER BY t.group_name ASC, t.sort_order ASC, cnt DESC, t.label ASC LIMIT 64");
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let desc: String = r.get("description");
            FacetBucket {
                value: r.get("tag"),
                label: r.get("label"),
                count: r.get("cnt"),
                group: Some(r.get("group_name")),
                description: non_empty_opt(desc),
            }
        })
        .collect())
}

async fn query_module_category_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<Vec<FacetBucket>> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT mc.name, mc.description, COUNT(DISTINCT i.id) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         CROSS JOIN LATERAL unnest(c.module_slugs) AS mod_slug
         JOIN catalog_modules cm ON cm.slug = mod_slug
         JOIN module_categories mc ON mc.name = cm.category
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE TRUE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, FacetSkip::ModuleCategory);
    qb.push(" GROUP BY mc.name, mc.description, mc.sort_order ORDER BY mc.sort_order ASC, cnt DESC, mc.name ASC LIMIT 32");
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let name: String = r.get("name");
            let desc: String = r.get("description");
            FacetBucket {
                value: name.clone(),
                label: name,
                count: r.get("cnt"),
                group: None,
                description: non_empty_opt(desc),
            }
        })
        .collect())
}

async fn query_module_tag_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<Vec<FacetBucket>> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT mt.slug, mt.label, mt.description, COUNT(DISTINCT i.id) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         CROSS JOIN LATERAL unnest(c.module_slugs) AS mod_slug
         JOIN catalog_module_tags cmt ON cmt.module_slug = mod_slug
         JOIN module_tags mt ON mt.slug = cmt.tag
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE TRUE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, FacetSkip::ModuleTag);
    qb.push(" GROUP BY mt.slug, mt.label, mt.description, mt.sort_order ORDER BY mt.sort_order ASC, cnt DESC, mt.label ASC LIMIT 32");
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let desc: String = r.get("description");
            FacetBucket {
                value: r.get("slug"),
                label: r.get("label"),
                count: r.get("cnt"),
                group: None,
                description: non_empty_opt(desc),
            }
        })
        .collect())
}

pub async fn query_sub_components(
    pool: &PgPool,
    root_sha_bytes: &[u8],
) -> Result<Vec<SubComponentSummary>> {
    let rows = sqlx::query(
        "WITH RECURSIVE tree(sha256, role, slot, depth) AS (
            SELECT r.child_sha256, r.role, r.slot, 1
            FROM component_refs r
            WHERE r.parent_sha256 = $1
            UNION ALL
            SELECT r.child_sha256, r.role, r.slot, t.depth + 1
            FROM component_refs r
            JOIN tree t ON t.sha256 = r.parent_sha256
            WHERE t.depth < 8
        )
        SELECT
            t.sha256,
            t.role,
            t.slot,
            t.depth,
            c.kind_code,
            c.module_count,
            c.voice_count,
            c.pad_count,
            c.bars,
            c.bpm_x100,
            c.note_count,
            c.packed_size,
            c.module_slugs,
            linked.slug AS linked_slug,
            linked.title AS linked_title
        FROM tree t
        JOIN components c ON c.sha256 = t.sha256
        LEFT JOIN LATERAL (
            SELECT ci.slug, ci.title
            FROM catalog_items ci
            WHERE ci.root_sha256 = t.sha256 AND ci.visibility = 'public'
            ORDER BY ci.is_official DESC, ci.sort_rank ASC, ci.created_at ASC
            LIMIT 1
        ) linked ON TRUE
        ORDER BY t.depth ASC, t.role ASC, t.slot ASC",
    )
    .bind(root_sha_bytes)
    .fetch_all(pool)
    .await?;

    let module_cat_map = store_modules::load_module_category_map(pool).await?;

    Ok(rows
        .into_iter()
        .map(|row| {
            let sha_bytes: Vec<u8> = row.get("sha256");
            let kc: i16 = row.get("kind_code");
            let slugs: Vec<String> = row.get("module_slugs");
            let bpm_x100: i32 = row.get("bpm_x100");
            SubComponentSummary {
                sha256: hex::encode(sha_bytes),
                kind: kind_name(kc).to_owned(),
                role: row.get("role"),
                slot: row.get("slot"),
                depth: row.get("depth"),
                module_count: row.get("module_count"),
                voice_count: row.get("voice_count"),
                pad_count: row.get("pad_count"),
                bars: row.get("bars"),
                bpm: f64::from(bpm_x100) / 100.0,
                note_count: row.get("note_count"),
                packed_size: row.get("packed_size"),
                modules: decode_module_badges_with_categories(&slugs, &module_cat_map),
                linked_item_slug: row.get("linked_slug"),
                linked_item_title: row.get("linked_title"),
            }
        })
        .collect())
}

pub async fn query_single_item_summary(
    pool: &PgPool,
    slug_or_id: &str,
    viewer: Option<Viewer<'_>>,
) -> Result<(CatalogItemSummary, Vec<u8>)> {
    let viewer_sub = viewer.map(|v| v.sub);
    let parsed_uuid = Uuid::parse_str(slug_or_id).ok();
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(ITEM_SUMMARY_SELECT);
    if let Some(sub) = viewer_sub {
        qb.push(" EXISTS (SELECT 1 FROM user_stars s WHERE s.item_id = i.id AND s.user_sub = ")
            .push_bind(sub.to_owned())
            .push(") AS starred");
    } else {
        qb.push(" FALSE AS starred");
    }
    qb.push(
        " FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256 LEFT JOIN users u ON u.sub = i.owner_sub WHERE ",
    );
    if let Some(id) = parsed_uuid {
        qb.push("i.id = ").push_bind(id);
    } else {
        qb.push("i.slug = ").push_bind(slug_or_id.to_owned());
    }
    let row = qb
        .build()
        .fetch_optional(pool)
        .await?
        .ok_or_else(|| Error::NotFound(format!("catalog item not found: {slug_or_id}")))?;

    let visibility: String = row.get("visibility");
    let owner_sub: Option<String> = row.get("owner_sub");
    if visibility != "public" && viewer_sub != owner_sub.as_deref() {
        return Err(Error::NotFound(format!(
            "catalog item not found: {slug_or_id}"
        )));
    }
    let root_bytes: Vec<u8> = row.get("root_sha256");
    let module_cat_map = store_modules::load_module_category_map(pool).await?;
    let summary = map_item_summary_row(&row, viewer, &module_cat_map);
    Ok((summary, root_bytes))
}
