use crate::agent_text::{bank_badge, kind_code, kind_name, module_badge};
use crate::auth::UserClaims;
use crate::error::{Error, Result};
use crate::models::{
    CatalogFacets, CatalogItemSummary, CatalogListQuery, CatalogListResponse, FacetBucket,
    ModuleBadge, SampleBankBadge, SubComponentSummary,
};
use crate::module_flags::control_slugs_vec;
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
    module_category: Option<String>,
    module_tag: Option<String>,
    bank_slug: Option<String>,
    author: Option<String>,
    scope: String,
}

fn resolve_filters(query: &CatalogListQuery, viewer_sub: Option<&str>) -> Result<ResolvedFilters> {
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
        module_category: query
            .module_category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        module_tag: query
            .module_tag
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(crate::store_tags::normalize_tag_slug)
            .transpose()?,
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
            qb.push(" AND (i.visibility <> 'private' OR i.owner_sub = ")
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

// Keep the four self-excluding filters as flags. Each facet can then count
// alternatives to its own selection without discarding the other filters.
fn push_candidates(
    qb: &mut QueryBuilder<'_, Postgres>,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) {
    qb.push("WITH candidates AS (SELECT i.id, i.kind_code, i.category, c.module_slugs, ");
    if let Some(kind) = filters.kind_code {
        qb.push("i.kind_code = ").push_bind(kind);
    } else {
        qb.push("TRUE");
    }
    qb.push(" AS kind_ok, ");
    if let Some(cat) = &filters.category {
        qb.push("lower(i.category) = lower(")
            .push_bind(cat.clone())
            .push(")");
    } else {
        qb.push("TRUE");
    }
    qb.push(" AS category_ok, ");
    if let Some(category) = &filters.module_category {
        qb.push("c.module_slugs && ARRAY(SELECT slug FROM catalog_modules WHERE lower(category) = lower(")
            .push_bind(category.clone()).push("))");
    } else {
        qb.push("TRUE");
    }
    qb.push(" AS module_category_ok, ");
    if let Some(tag) = &filters.module_tag {
        qb.push("c.module_slugs && ARRAY(SELECT module_slug FROM catalog_module_tags WHERE tag = ")
            .push_bind(tag.clone())
            .push(")");
    } else {
        qb.push("TRUE");
    }
    qb.push(
        " AS module_tag_ok FROM catalog_items i
             JOIN components c ON c.sha256 = i.root_sha256
             LEFT JOIN users u ON u.sub = i.owner_sub WHERE TRUE",
    );
    push_visibility_and_scope(qb, filters, viewer_sub);
    push_common_filters(qb, filters);
    qb.push("), matched AS (
        SELECT id FROM candidates WHERE kind_ok AND category_ok AND module_category_ok AND module_tag_ok
    ), matched_tags AS (
        SELECT ct.item_id, ct.tag FROM matched m JOIN catalog_item_tags ct ON ct.item_id = m.id
    )");
}

fn push_common_filters(qb: &mut QueryBuilder<'_, Postgres>, filters: &ResolvedFilters) {
    if let Some(q) = &filters.q {
        qb.push(" AND i.search_tsv @@ websearch_to_tsquery('english', ")
            .push_bind(q.clone())
            .push(")");
    }
    for tag in &filters.tags {
        qb.push(
            " AND EXISTS (SELECT 1 FROM catalog_item_tags ct WHERE ct.item_id = i.id AND ct.tag = ",
        )
        .push_bind(tag.clone())
        .push(")");
    }
    if !filters.module_slugs.is_empty() {
        qb.push(" AND c.module_slugs @> ")
            .push_bind(filters.module_slugs.clone());
    }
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
    // Identical ranks and timestamps are common for paired patches and projects.
    qb.push(", i.slug ASC");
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

#[derive(serde::Deserialize)]
struct BrowseStats {
    total: i64,
    kinds: Vec<(i16, i64)>,
    categories: Vec<FacetBucket>,
    tags: Vec<FacetBucket>,
    modules: Vec<(String, i64, Option<String>)>,
    module_categories: Vec<FacetBucket>,
    module_tags: Vec<FacetBucket>,
}

pub async fn query_catalog_list(
    pool: &PgPool,
    query: &CatalogListQuery,
    viewer: Option<Viewer<'_>>,
) -> Result<CatalogListResponse> {
    let viewer_sub = viewer.map(|v| v.sub);
    let filters = resolve_filters(query, viewer_sub)?;
    let mut qb = QueryBuilder::<Postgres>::new("");
    push_candidates(&mut qb, &filters, viewer_sub);
    qb.push(", page AS (")
        .push(ITEM_SUMMARY_SELECT)
        .push(" COALESCE(t.tags, ARRAY[]::text[]) AS tags,");
    if let Some(sub) = viewer_sub {
        qb.push(" EXISTS (SELECT 1 FROM user_stars s WHERE s.item_id = i.id AND s.user_sub = ")
            .push_bind(sub.to_owned())
            .push(") AS starred");
    } else {
        qb.push(" FALSE AS starred");
    }
    qb.push(
        " FROM matched m JOIN catalog_items i ON i.id = m.id
              JOIN components c ON c.sha256 = i.root_sha256
              LEFT JOIN users u ON u.sub = i.owner_sub
              LEFT JOIN (
                  SELECT item_id, array_agg(tag ORDER BY tag) AS tags
                  FROM matched_tags GROUP BY item_id
              ) t ON t.item_id = i.id",
    );
    push_sort_order(&mut qb, &query.sort, filters.q.as_deref());
    qb.push(" LIMIT ")
        .push_bind(query.limit.clamp(1, 100))
        .push(" OFFSET ")
        .push_bind(query.offset.max(0))
        .push(")")
        .push(include_str!("catalog_facets.sql"));

    let rows = qb.build().fetch_all(pool).await?;
    // The outer join returns a single row of counts even for an empty page.
    let sqlx::types::Json(stats) = rows[0].try_get::<sqlx::types::Json<BrowseStats>, _>("stats")?;
    let total = stats.total;
    let (facets, module_cat_map) = build_facets(stats);
    let items = rows
        .iter()
        .filter(|row| row.get::<Option<Uuid>, _>("id").is_some())
        .map(|row| map_item_summary_row(row, viewer, &module_cat_map))
        .collect();
    Ok(CatalogListResponse {
        items,
        total,
        facets,
    })
}

fn build_facets(stats: BrowseStats) -> (CatalogFacets, HashMap<String, String>) {
    let mut module_cat_map = HashMap::new();
    let kinds = stats
        .kinds
        .into_iter()
        .map(|(code, count)| {
            let slug = kind_name(code).to_owned();
            FacetBucket {
                label: kind_display_label(&slug).to_owned(),
                value: slug,
                count,
                group: None,
                description: None,
            }
        })
        .collect();
    let mut modules = Vec::new();
    let mut generators = Vec::new();
    let mut controls = Vec::new();
    for (slug, count, category) in stats.modules {
        if let Some(category) = category {
            module_cat_map.insert(slug.clone(), category);
        }
        let badge = module_badge(&slug);
        let caps = badge.capabilities;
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

    let facets = CatalogFacets {
        kinds,
        categories: stats.categories,
        modules,
        generators,
        controls,
        tags: stats.tags,
        module_categories: stats.module_categories,
        module_tags: stats.module_tags,
    };
    (facets, module_cat_map)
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
    qb.push(" COALESCE((SELECT array_agg(t.tag ORDER BY t.tag) FROM catalog_item_tags t WHERE t.item_id = i.id), ARRAY[]::text[]) AS tags,");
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
    if visibility == "private" && viewer_sub != owner_sub.as_deref() {
        return Err(Error::NotFound(format!(
            "catalog item not found: {slug_or_id}"
        )));
    }
    let root_bytes: Vec<u8> = row.get("root_sha256");
    let module_cat_map = store_modules::load_module_category_map(pool).await?;
    let summary = map_item_summary_row(&row, viewer, &module_cat_map);
    Ok((summary, root_bytes))
}
