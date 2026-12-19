use crate::error::{Error, Result};
use crate::models::{
    CatalogFacets, CatalogItemSummary, CatalogListQuery, CatalogListResponse, FacetBucket,
    ModuleBadge, SampleBankBadge, SubComponentSummary,
};
use crate::registry::registry;
use chrono::{DateTime, Utc};
use sqlx::{PgPool, Postgres, QueryBuilder, Row, postgres::PgRow};
use uuid::Uuid;

pub fn decode_module_badges(bits: &str) -> Vec<ModuleBadge> {
    let reg = registry();
    bits.bytes()
        .enumerate()
        .filter(|(_, b)| *b == b'1')
        .filter_map(|(code, _)| reg.raw.modules.get(code))
        .filter(|m| !m.builtin)
        .map(|m| ModuleBadge {
            slug: m.slug.clone(),
            name: m.name.clone(),
            family: m.family.clone(),
        })
        .collect()
}

pub fn decode_bank_badges(bits: &str) -> Vec<SampleBankBadge> {
    let reg = registry();
    bits.bytes()
        .enumerate()
        .filter(|(_, b)| *b == b'1')
        .filter_map(|(code, _)| reg.raw.sample_banks.get(code))
        .map(|b| SampleBankBadge {
            slug: b.slug.clone(),
            name: b.name.clone(),
            group: b.group.clone(),
        })
        .collect()
}

pub fn unpack_meter(packed: i16) -> [u8; 2] {
    let num = u8::try_from((packed >> 8) & 0xff).unwrap_or(0);
    let den = u8::try_from(packed & 0xff).unwrap_or(0);
    [num, den]
}

fn build_module_mask(module_slugs: &[String]) -> Result<Option<String>> {
    if module_slugs.is_empty() {
        return Ok(None);
    }
    let reg = registry();
    let mut bits = vec![b'0'; 128];
    for raw in module_slugs {
        for slug in raw.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let &code = reg
                .module_by_slug
                .get(slug)
                .ok_or_else(|| Error::BadRequest(format!("unknown module filter: {slug}")))?;
            if code < 128 {
                bits[code] = b'1';
            }
        }
    }
    Ok(Some(String::from_utf8(bits).expect("ASCII bit mask")))
}

fn build_bank_mask(bank_slug: Option<&str>) -> Result<Option<String>> {
    let Some(slug) = bank_slug.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let reg = registry();
    let &code = reg
        .bank_by_slug
        .get(slug)
        .ok_or_else(|| Error::BadRequest(format!("unknown sample bank filter: {slug}")))?;
    let mut bits = vec![b'0'; 64];
    if code < 64 {
        bits[code] = b'1';
    }
    Ok(Some(String::from_utf8(bits).expect("ASCII bank mask")))
}

#[derive(Clone)]
struct ResolvedFilters {
    q: Option<String>,
    kind_code: Option<i16>,
    category: Option<String>,
    tag: Option<String>,
    module_mask: Option<String>,
    bank_mask: Option<String>,
    author: Option<String>,
    scope: String,
}

fn resolve_filters(query: &CatalogListQuery, viewer_sub: Option<&str>) -> Result<ResolvedFilters> {
    let reg = registry();
    let kind_code = match query
        .kind
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
    {
        Some(k) => Some(i16::from(reg.kind_code(k).ok_or_else(|| {
            Error::BadRequest(format!("unknown document kind: {k}"))
        })?)),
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
    Ok(ResolvedFilters {
        q: query
            .q
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        kind_code,
        category: query
            .category
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        tag: query
            .tag
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase),
        module_mask: build_module_mask(&query.modules)?,
        bank_mask: build_bank_mask(query.bank.as_deref())?,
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
            qb.push(" AND i.owner_sub = ").push_bind(sub.to_owned());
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
}

fn push_facet_filters(
    qb: &mut QueryBuilder<'_, Postgres>,
    filters: &ResolvedFilters,
    skip_kind: bool,
) {
    if !skip_kind && let Some(kc) = filters.kind_code {
        qb.push(" AND i.kind_code = ").push_bind(kc);
    }
    if let Some(q) = &filters.q {
        qb.push(" AND i.search_tsv @@ websearch_to_tsquery('english', ")
            .push_bind(q.clone())
            .push(")");
    }
    if let Some(cat) = &filters.category {
        qb.push(" AND lower(i.category) = lower(")
            .push_bind(cat.clone())
            .push(")");
    }
    if let Some(tag) = &filters.tag {
        qb.push(
            " AND EXISTS (SELECT 1 FROM catalog_item_tags ct WHERE ct.item_id = i.id AND ct.tag = ",
        )
        .push_bind(tag.clone())
        .push(")");
    }
    push_bitmask_and_author_filters(qb, filters);
}

fn push_bitmask_and_author_filters(qb: &mut QueryBuilder<'_, Postgres>, filters: &ResolvedFilters) {
    if let Some(mask) = &filters.module_mask {
        qb.push(" AND (c.module_bits & (")
            .push_bind(mask.clone())
            .push("::text)::bit(128)) = (")
            .push_bind(mask.clone())
            .push("::text)::bit(128)");
    }
    if let Some(bmask) = &filters.bank_mask {
        qb.push(" AND (c.bank_bits & (")
            .push_bind(bmask.clone())
            .push("::text)::bit(64)) = (")
            .push_bind(bmask.clone())
            .push("::text)::bit(64)");
    }
    if let Some(author) = &filters.author {
        if author.eq_ignore_ascii_case("voltaflora") {
            qb.push(" AND i.is_official = TRUE");
        } else {
            qb.push(" AND lower(u.handle) = lower(")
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
    i.audition_style,
    i.play_hint,
    i.visibility,
    i.is_official,
    i.owner_sub,
    COALESCE(u.handle, CASE WHEN i.is_official THEN 'Voltaflora' ELSE 'Community' END) AS author_handle,
    (SELECT COUNT(*) FROM user_stars s WHERE s.item_id = i.id) AS star_count,
    COALESCE((SELECT array_agg(t.tag ORDER BY t.tag) FROM catalog_item_tags t WHERE t.item_id = i.id), ARRAY[]::text[]) AS tags,
    c.module_bits::text AS module_bits,
    c.bank_bits::text AS bank_bits,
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

pub fn map_item_summary_row(row: &PgRow, viewer_sub: Option<&str>) -> CatalogItemSummary {
    let kind_code: i16 = row.get("kind_code");
    let kind = registry()
        .kind_slug(kind_code)
        .unwrap_or("patch")
        .to_owned();
    let root_bytes: Vec<u8> = row.get("root_sha256");
    let owner_sub: Option<String> = row.get("owner_sub");
    let is_owner = match (viewer_sub, owner_sub.as_deref()) {
        (Some(v), Some(o)) => v == o,
        _ => false,
    };
    let module_bits: String = row.get("module_bits");
    let bank_bits: String = row.get("bank_bits");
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
        audition_style: row.get("audition_style"),
        play_hint: row.get("play_hint"),
        visibility: row.get("visibility"),
        is_official: row.get("is_official"),
        owner_sub,
        author_handle: row.get("author_handle"),
        is_owner,
        starred: row.get("starred"),
        star_count: row.get("star_count"),
        tags: row.get("tags"),
        modules: decode_module_badges(&module_bits),
        sample_banks: decode_bank_badges(&bank_bits),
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
    viewer_sub: Option<&str>,
) -> Result<CatalogListResponse> {
    let filters = resolve_filters(query, viewer_sub)?;
    let limit = query.limit.clamp(1, 100);
    let offset = query.offset.max(0);

    let mut count_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT COUNT(*) FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256 LEFT JOIN users u ON u.sub = i.owner_sub WHERE TRUE",
    );
    push_visibility_and_scope(&mut count_qb, &filters, viewer_sub);
    push_facet_filters(&mut count_qb, &filters, false);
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
    push_facet_filters(&mut list_qb, &filters, false);
    push_sort_order(&mut list_qb, &query.sort, filters.q.as_deref());
    list_qb
        .push(" LIMIT ")
        .push_bind(limit)
        .push(" OFFSET ")
        .push_bind(offset);

    let rows = list_qb.build().fetch_all(pool).await?;
    let items = rows
        .iter()
        .map(|row| map_item_summary_row(row, viewer_sub))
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
    let reg = registry();

    let mut kind_qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT i.kind_code, COUNT(*) AS cnt FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256 LEFT JOIN users u ON u.sub = i.owner_sub WHERE TRUE",
    );
    push_visibility_and_scope(&mut kind_qb, filters, viewer_sub);
    push_facet_filters(&mut kind_qb, filters, true);
    kind_qb.push(" GROUP BY i.kind_code ORDER BY i.kind_code ASC");
    let kind_rows = kind_qb.build().fetch_all(pool).await?;
    let kinds = kind_rows
        .into_iter()
        .filter_map(|r| {
            let kc: i16 = r.get("kind_code");
            let slug = reg.kind_slug(kc)?.to_owned();
            Some(FacetBucket {
                label: kind_display_label(&slug).to_owned(),
                value: slug,
                count: r.get("cnt"),
            })
        })
        .collect();

    let categories = query_category_facets(pool, filters, viewer_sub).await?;
    let modules = query_module_facets(pool, filters, viewer_sub).await?;
    let tags = query_tag_facets(pool, filters, viewer_sub).await?;

    Ok(CatalogFacets {
        kinds,
        categories,
        modules,
        tags,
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

async fn query_category_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<Vec<FacetBucket>> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT i.category, COUNT(*) AS cnt FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256 LEFT JOIN users u ON u.sub = i.owner_sub WHERE TRUE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, false);
    qb.push(" GROUP BY i.category ORDER BY cnt DESC, i.category ASC LIMIT 24");
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let cat: String = r.get("category");
            FacetBucket {
                value: cat.clone(),
                label: cat,
                count: r.get("cnt"),
            }
        })
        .collect())
}

async fn query_module_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<Vec<FacetBucket>> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT rm.slug, rm.name, COUNT(DISTINCT i.id) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         JOIN component_modules cm ON cm.component_sha256 = i.root_sha256
         JOIN ref_modules rm ON rm.code = cm.module_code
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE rm.is_builtin = FALSE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, false);
    qb.push(" GROUP BY rm.slug, rm.name ORDER BY cnt DESC, rm.name ASC LIMIT 32");
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|r| FacetBucket {
            value: r.get("slug"),
            label: r.get("name"),
            count: r.get("cnt"),
        })
        .collect())
}

async fn query_tag_facets(
    pool: &PgPool,
    filters: &ResolvedFilters,
    viewer_sub: Option<&str>,
) -> Result<Vec<FacetBucket>> {
    let mut qb: QueryBuilder<'_, Postgres> = QueryBuilder::new(
        "SELECT ct.tag, COUNT(*) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         JOIN catalog_item_tags ct ON ct.item_id = i.id
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE TRUE",
    );
    push_visibility_and_scope(&mut qb, filters, viewer_sub);
    push_facet_filters(&mut qb, filters, false);
    qb.push(" GROUP BY ct.tag ORDER BY cnt DESC, ct.tag ASC LIMIT 32");
    let rows = qb.build().fetch_all(pool).await?;
    Ok(rows
        .into_iter()
        .map(|r| {
            let tag: String = r.get("tag");
            FacetBucket {
                value: tag.clone(),
                label: tag,
                count: r.get("cnt"),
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
            c.module_bits::text AS module_bits,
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

    let reg = registry();
    Ok(rows
        .into_iter()
        .map(|row| {
            let sha_bytes: Vec<u8> = row.get("sha256");
            let kc: i16 = row.get("kind_code");
            let bits: String = row.get("module_bits");
            let bpm_x100: i32 = row.get("bpm_x100");
            SubComponentSummary {
                sha256: hex::encode(sha_bytes),
                kind: reg.kind_slug(kc).unwrap_or("patch").to_owned(),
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
                modules: decode_module_badges(&bits),
                linked_item_slug: row.get("linked_slug"),
                linked_item_title: row.get("linked_title"),
            }
        })
        .collect())
}

pub async fn query_single_item_summary(
    pool: &PgPool,
    slug_or_id: &str,
    viewer_sub: Option<&str>,
) -> Result<(CatalogItemSummary, Vec<u8>)> {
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
    let summary = map_item_summary_row(&row, viewer_sub);
    Ok((summary, root_bytes))
}
