use crate::agent_text::agent_registry;
use crate::auth::UserClaims;
use crate::error::{Error, Result};
use crate::models::{
    CatalogModuleMeta, CatalogModulesResponse, CreateModuleCategoryRequest, CreateModuleTagRequest,
    ModuleCategory, ModuleTag, UpdateModuleCategoryRequest, UpdateModuleMetaRequest,
    UpdateModuleTagRequest,
};
use crate::module_flags::module_capabilities;
use crate::store_tags::normalize_tag_slug;
use sqlx::{PgPool, Postgres, Row, Transaction};
use std::collections::HashMap;
use uuid::Uuid;

fn require_admin(claims: &UserClaims) -> Result<()> {
    if !claims.is_admin() {
        return Err(Error::Forbidden(
            "only admins can manage module metadata".into(),
        ));
    }
    Ok(())
}

fn validate_name(raw: &str, field: &str) -> Result<String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.chars().count() > 48 {
        return Err(Error::BadRequest(format!(
            "{field} must be between 1 and 48 characters"
        )));
    }
    Ok(clean.to_owned())
}

fn validate_sort_order(val: i16) -> Result<i16> {
    if !(0..=9999).contains(&val) {
        return Err(Error::BadRequest(
            "sortOrder must be between 0 and 9999".into(),
        ));
    }
    Ok(val)
}

fn validate_description(raw: &str) -> Result<String> {
    let clean = raw.trim();
    if clean.chars().count() > 500 {
        return Err(Error::BadRequest(
            "description must be 500 characters or fewer".into(),
        ));
    }
    Ok(clean.to_owned())
}

fn map_module_category_row(row: &sqlx::postgres::PgRow) -> ModuleCategory {
    ModuleCategory {
        id: row.get("id"),
        name: row.get("name"),
        description: row.get("description"),
        sort_order: row.get("sort_order"),
        module_count: row.get("module_count"),
    }
}

fn map_module_tag_row(row: &sqlx::postgres::PgRow) -> ModuleTag {
    ModuleTag {
        id: row.get("id"),
        slug: row.get("slug"),
        label: row.get("label"),
        description: row.get("description"),
        sort_order: row.get("sort_order"),
        module_count: row.get("module_count"),
    }
}

pub async fn list_module_categories(pool: &PgPool) -> Result<Vec<ModuleCategory>> {
    let rows = sqlx::query(
        "SELECT
            mc.id,
            mc.name,
            mc.description,
            mc.sort_order,
            (SELECT COUNT(*) FROM catalog_modules cm WHERE cm.category = mc.name) AS module_count
         FROM module_categories mc
         ORDER BY mc.sort_order ASC, mc.name ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(map_module_category_row).collect())
}

pub async fn list_module_tags(pool: &PgPool) -> Result<Vec<ModuleTag>> {
    let rows = sqlx::query(
        "SELECT
            mt.id,
            mt.slug,
            mt.label,
            mt.description,
            mt.sort_order,
            (SELECT COUNT(*) FROM catalog_module_tags cmt WHERE cmt.tag = mt.slug) AS module_count
         FROM module_tags mt
         ORDER BY mt.sort_order ASC, mt.label ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(map_module_tag_row).collect())
}

pub async fn load_module_category_map(pool: &PgPool) -> Result<HashMap<String, String>> {
    let rows = sqlx::query("SELECT slug, category FROM catalog_modules")
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| {
            let slug: String = row.get("slug");
            let category: String = row.get("category");
            (slug, category)
        })
        .collect())
}

pub async fn list_modules_catalog(pool: &PgPool) -> Result<CatalogModulesResponse> {
    let categories = list_module_categories(pool).await?;
    let tags = list_module_tags(pool).await?;

    let meta_rows = sqlx::query(
        "SELECT
            cm.slug,
            cm.category,
            cm.sort_order,
            COALESCE(
                (SELECT array_agg(cmt.tag ORDER BY cmt.tag)
                 FROM catalog_module_tags cmt
                 WHERE cmt.module_slug = cm.slug),
                ARRAY[]::text[]
            ) AS tags
         FROM catalog_modules cm",
    )
    .fetch_all(pool)
    .await?;

    let mut meta_by_slug: HashMap<String, (String, i16, Vec<String>)> = HashMap::new();
    for row in meta_rows {
        meta_by_slug.insert(
            row.get("slug"),
            (row.get("category"), row.get("sort_order"), row.get("tags")),
        );
    }

    let count_rows = sqlx::query(
        "SELECT m.slug, COUNT(DISTINCT i.id) AS cnt
         FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         CROSS JOIN LATERAL unnest(c.module_slugs) AS m(slug)
         WHERE i.visibility = 'public'
         GROUP BY m.slug",
    )
    .fetch_all(pool)
    .await?;
    let mut counts: HashMap<String, i64> = HashMap::new();
    for row in count_rows {
        counts.insert(row.get("slug"), row.get("cnt"));
    }

    let mut modules = Vec::new();
    for (slug, schema) in &agent_registry().modules {
        if schema.builtin {
            continue;
        }
        let default_cat = if schema.family == "Modules" {
            "Mix & routing".to_owned()
        } else {
            schema.family.clone()
        };
        let (category, sort_order, mod_tags) =
            meta_by_slug
                .remove(slug)
                .unwrap_or((default_cat, 100, Vec::new()));
        modules.push(CatalogModuleMeta {
            slug: slug.clone(),
            name: schema.name.clone(),
            category,
            sort_order,
            tags: mod_tags,
            capabilities: module_capabilities(slug),
            item_count: counts.get(slug).copied().unwrap_or(0),
        });
    }
    modules.sort_by(|a, b| {
        a.category
            .cmp(&b.category)
            .then_with(|| a.sort_order.cmp(&b.sort_order))
            .then_with(|| a.name.cmp(&b.name))
    });

    Ok(CatalogModulesResponse {
        modules,
        categories,
        tags,
    })
}

pub async fn module_slugs_for_category(pool: &PgPool, category: &str) -> Result<Vec<String>> {
    let slugs: Vec<String> =
        sqlx::query_scalar("SELECT slug FROM catalog_modules WHERE lower(category) = lower($1)")
            .bind(category.trim())
            .fetch_all(pool)
            .await?;
    Ok(slugs)
}

pub async fn module_slugs_for_tag(pool: &PgPool, tag: &str) -> Result<Vec<String>> {
    let slug = normalize_tag_slug(tag)?;
    let slugs: Vec<String> =
        sqlx::query_scalar("SELECT module_slug FROM catalog_module_tags WHERE tag = $1")
            .bind(slug)
            .fetch_all(pool)
            .await?;
    Ok(slugs)
}

pub async fn create_module_category(
    pool: &PgPool,
    claims: &UserClaims,
    req: CreateModuleCategoryRequest,
) -> Result<ModuleCategory> {
    require_admin(claims)?;
    let name = validate_name(&req.name, "name")?;
    let description = validate_description(&req.description)?;
    let sort_order = validate_sort_order(req.sort_order.unwrap_or(100))?;
    let row = sqlx::query(
        "INSERT INTO module_categories (name, description, sort_order)
         VALUES ($1, $2, $3)
         RETURNING id, name, description, sort_order, 0::bigint AS module_count",
    )
    .bind(&name)
    .bind(&description)
    .bind(sort_order)
    .fetch_one(pool)
    .await
    .map_err(map_unique_err)?;
    Ok(map_module_category_row(&row))
}

pub async fn update_module_category(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    req: UpdateModuleCategoryRequest,
) -> Result<ModuleCategory> {
    require_admin(claims)?;
    let id = parse_uuid(id_str, "module category")?;
    let existing =
        sqlx::query("SELECT name, description, sort_order FROM module_categories WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| Error::NotFound(format!("module category not found: {id_str}")))?;

    let next_name = match req.name.as_deref() {
        Some(raw) => validate_name(raw, "name")?,
        None => existing.get("name"),
    };
    let next_desc = match req.description.as_deref() {
        Some(raw) => validate_description(raw)?,
        None => existing.get("description"),
    };
    let next_sort = match req.sort_order {
        Some(v) => validate_sort_order(v)?,
        None => existing.get("sort_order"),
    };

    let row = sqlx::query(
        "UPDATE module_categories
         SET name = $1, description = $2, sort_order = $3, updated_at = now()
         WHERE id = $4
         RETURNING
            id,
            name,
            description,
            sort_order,
            (SELECT COUNT(*) FROM catalog_modules cm WHERE cm.category = module_categories.name) AS module_count",
    )
    .bind(&next_name)
    .bind(&next_desc)
    .bind(next_sort)
    .bind(id)
    .fetch_one(pool)
    .await
    .map_err(map_unique_err)?;
    Ok(map_module_category_row(&row))
}

pub async fn delete_module_category(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    require_admin(claims)?;
    let id = parse_uuid(id_str, "module category")?;
    let mut tx = pool.begin().await?;
    let old_name: String = sqlx::query_scalar("SELECT name FROM module_categories WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| Error::NotFound(format!("module category not found: {id_str}")))?;

    let affected = reassign_module_category(&mut tx, id, &old_name, reassign_to_str).await?;
    sqlx::query("DELETE FROM module_categories WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(affected)
}

async fn reassign_module_category(
    tx: &mut Transaction<'_, Postgres>,
    old_id: Uuid,
    old_name: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM catalog_modules WHERE category = $1")
        .bind(old_name)
        .fetch_one(&mut **tx)
        .await?;
    let Some(target_raw) = reassign_to_str.map(str::trim).filter(|s| !s.is_empty()) else {
        if count > 0 {
            return Err(Error::Conflict(format!(
                "module category '{old_name}' is used by {count} module(s); specify reassignTo"
            )));
        }
        return Ok(0);
    };
    let target_id = parse_uuid(target_raw, "reassignTo")?;
    if target_id == old_id {
        return Err(Error::BadRequest(
            "reassignTo must be a different module category".into(),
        ));
    }
    let target_name: String =
        sqlx::query_scalar("SELECT name FROM module_categories WHERE id = $1")
            .bind(target_id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| {
                Error::NotFound(format!("target module category not found: {target_raw}"))
            })?;

    let moved = sqlx::query(
        "UPDATE catalog_modules SET category = $1, updated_at = now() WHERE category = $2",
    )
    .bind(&target_name)
    .bind(old_name)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    Ok(i64::try_from(moved).unwrap_or(count))
}

pub async fn create_module_tag(
    pool: &PgPool,
    claims: &UserClaims,
    req: CreateModuleTagRequest,
) -> Result<ModuleTag> {
    require_admin(claims)?;
    let label = validate_name(&req.label, "label")?;
    let description = validate_description(&req.description)?;
    let slug = normalize_tag_slug(req.slug.as_deref().unwrap_or(&label))?;
    let sort_order = validate_sort_order(req.sort_order.unwrap_or(100))?;
    let row = sqlx::query(
        "INSERT INTO module_tags (slug, label, description, sort_order)
         VALUES ($1, $2, $3, $4)
         RETURNING id, slug, label, description, sort_order, 0::bigint AS module_count",
    )
    .bind(&slug)
    .bind(&label)
    .bind(&description)
    .bind(sort_order)
    .fetch_one(pool)
    .await
    .map_err(map_unique_err)?;
    Ok(map_module_tag_row(&row))
}

pub async fn update_module_tag(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    req: UpdateModuleTagRequest,
) -> Result<ModuleTag> {
    require_admin(claims)?;
    let id = parse_uuid(id_str, "module tag")?;
    let existing =
        sqlx::query("SELECT slug, label, description, sort_order FROM module_tags WHERE id = $1")
            .bind(id)
            .fetch_optional(pool)
            .await?
            .ok_or_else(|| Error::NotFound(format!("module tag not found: {id_str}")))?;

    let next_slug = match req.slug.as_deref() {
        Some(raw) => normalize_tag_slug(raw)?,
        None => existing.get("slug"),
    };
    let next_label = match req.label.as_deref() {
        Some(raw) => validate_name(raw, "label")?,
        None => existing.get("label"),
    };
    let next_desc = match req.description.as_deref() {
        Some(raw) => validate_description(raw)?,
        None => existing.get("description"),
    };
    let next_sort = match req.sort_order {
        Some(v) => validate_sort_order(v)?,
        None => existing.get("sort_order"),
    };

    let row = sqlx::query(
        "UPDATE module_tags
         SET slug = $1, label = $2, description = $3, sort_order = $4, updated_at = now()
         WHERE id = $5
         RETURNING
            id,
            slug,
            label,
            description,
            sort_order,
            (SELECT COUNT(*) FROM catalog_module_tags cmt WHERE cmt.tag = module_tags.slug) AS module_count",
    )
    .bind(&next_slug)
    .bind(&next_label)
    .bind(&next_desc)
    .bind(next_sort)
    .bind(id)
    .fetch_one(pool)
    .await
    .map_err(map_unique_err)?;
    Ok(map_module_tag_row(&row))
}

pub async fn delete_module_tag(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    require_admin(claims)?;
    let id = parse_uuid(id_str, "module tag")?;
    let mut tx = pool.begin().await?;
    let old_slug: String = sqlx::query_scalar("SELECT slug FROM module_tags WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| Error::NotFound(format!("module tag not found: {id_str}")))?;

    let affected = reassign_module_tag(&mut tx, id, &old_slug, reassign_to_str).await?;
    sqlx::query("DELETE FROM module_tags WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(affected)
}

async fn reassign_module_tag(
    tx: &mut Transaction<'_, Postgres>,
    old_id: Uuid,
    old_slug: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    let Some(target_raw) = reassign_to_str.map(str::trim).filter(|s| !s.is_empty()) else {
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM catalog_module_tags WHERE tag = $1")
                .bind(old_slug)
                .fetch_one(&mut **tx)
                .await?;
        return Ok(count);
    };
    let target_id = parse_uuid(target_raw, "reassignTo")?;
    if target_id == old_id {
        return Err(Error::BadRequest(
            "reassignTo must be a different module tag".into(),
        ));
    }
    let target_slug: String = sqlx::query_scalar("SELECT slug FROM module_tags WHERE id = $1")
        .bind(target_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| Error::NotFound(format!("target module tag not found: {target_raw}")))?;

    let moved = sqlx::query(
        "INSERT INTO catalog_module_tags (module_slug, tag)
         SELECT module_slug, $1 FROM catalog_module_tags WHERE tag = $2
         ON CONFLICT DO NOTHING",
    )
    .bind(&target_slug)
    .bind(old_slug)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    Ok(i64::try_from(moved).unwrap_or(0))
}

pub async fn update_module_meta(
    pool: &PgPool,
    claims: &UserClaims,
    slug_raw: &str,
    req: UpdateModuleMetaRequest,
) -> Result<CatalogModuleMeta> {
    require_admin(claims)?;
    let slug = slug_raw.trim().to_ascii_lowercase();
    let schema = agent_registry()
        .modules
        .get(&slug)
        .filter(|s| !s.builtin)
        .ok_or_else(|| Error::NotFound(format!("unknown module '{slug_raw}'")))?;

    let (next_category, next_sort, validated_tags) =
        resolve_module_meta_updates(pool, &slug, &schema.family, &req).await?;
    persist_module_meta(
        pool,
        &slug,
        &next_category,
        next_sort,
        validated_tags.as_deref(),
    )
    .await?;
    load_single_module_meta(pool, &slug, &schema.name, next_category, next_sort).await
}

async fn resolve_module_meta_updates(
    pool: &PgPool,
    slug: &str,
    default_family: &str,
    req: &UpdateModuleMetaRequest,
) -> Result<(String, i16, Option<Vec<String>>)> {
    let existing = sqlx::query("SELECT category, sort_order FROM catalog_modules WHERE slug = $1")
        .bind(slug)
        .fetch_optional(pool)
        .await?;
    let default_cat = if default_family == "Modules" {
        "Mix & routing".to_owned()
    } else {
        default_family.to_owned()
    };
    let fallback_cat = existing
        .as_ref()
        .map(|r| r.get::<String, _>("category"))
        .unwrap_or(default_cat);
    let next_category =
        resolve_module_category(pool, req.category.as_deref(), fallback_cat).await?;
    let next_sort = match req.sort_order {
        Some(v) => validate_sort_order(v)?,
        None => existing
            .as_ref()
            .map(|r| r.get("sort_order"))
            .unwrap_or(100),
    };
    let validated_tags = match req.tags.as_deref() {
        Some(list) => Some(resolve_module_tags(pool, list).await?),
        None => None,
    };
    Ok((next_category, next_sort, validated_tags))
}

async fn persist_module_meta(
    pool: &PgPool,
    slug: &str,
    category: &str,
    sort_order: i16,
    tags: Option<&[String]>,
) -> Result<()> {
    let mut tx = pool.begin().await?;
    sqlx::query(
        "INSERT INTO catalog_modules (slug, category, sort_order, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (slug) DO UPDATE
         SET category = EXCLUDED.category,
             sort_order = EXCLUDED.sort_order,
             updated_at = now()",
    )
    .bind(slug)
    .bind(category)
    .bind(sort_order)
    .execute(&mut *tx)
    .await?;
    if let Some(tags) = tags {
        sqlx::query("DELETE FROM catalog_module_tags WHERE module_slug = $1")
            .bind(slug)
            .execute(&mut *tx)
            .await?;
        for tag in tags {
            sqlx::query("INSERT INTO catalog_module_tags (module_slug, tag) VALUES ($1, $2)")
                .bind(slug)
                .bind(tag)
                .execute(&mut *tx)
                .await?;
        }
    }
    tx.commit().await?;
    Ok(())
}

async fn load_single_module_meta(
    pool: &PgPool,
    slug: &str,
    name: &str,
    category: String,
    sort_order: i16,
) -> Result<CatalogModuleMeta> {
    let current_tags: Vec<String> = sqlx::query_scalar(
        "SELECT tag FROM catalog_module_tags WHERE module_slug = $1 ORDER BY tag ASC",
    )
    .bind(slug)
    .fetch_all(pool)
    .await?;
    let item_count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM catalog_items i
         JOIN components c ON c.sha256 = i.root_sha256
         WHERE i.visibility = 'public' AND c.module_slugs @> ARRAY[$1]::text[]",
    )
    .bind(slug)
    .fetch_one(pool)
    .await?;
    Ok(CatalogModuleMeta {
        slug: slug.to_owned(),
        name: name.to_owned(),
        category,
        sort_order,
        tags: current_tags,
        capabilities: module_capabilities(slug),
        item_count,
    })
}

async fn resolve_module_category(
    pool: &PgPool,
    requested: Option<&str>,
    fallback: String,
) -> Result<String> {
    let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(fallback);
    };
    let matched: Option<String> =
        sqlx::query_scalar("SELECT name FROM module_categories WHERE lower(name) = lower($1)")
            .bind(raw)
            .fetch_optional(pool)
            .await?;
    matched.ok_or_else(|| {
        Error::BadRequest(format!(
            "unknown module category '{raw}'; manage module categories first"
        ))
    })
}

async fn resolve_module_tags(pool: &PgPool, requested: &[String]) -> Result<Vec<String>> {
    let mut normalized = Vec::new();
    for raw in requested {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let slug = normalize_tag_slug(trimmed)?;
        if !normalized.contains(&slug) {
            normalized.push(slug);
        }
        if normalized.len() >= 12 {
            break;
        }
    }
    if normalized.is_empty() {
        return Ok(Vec::new());
    }
    let valid: Vec<String> =
        sqlx::query_scalar("SELECT slug FROM module_tags WHERE slug = ANY($1)")
            .bind(&normalized)
            .fetch_all(pool)
            .await?;
    let unknown: Vec<&str> = normalized
        .iter()
        .filter(|s| !valid.contains(s))
        .map(String::as_str)
        .collect();
    if !unknown.is_empty() {
        return Err(Error::BadRequest(format!(
            "unknown module tag(s): {}. Choose from managed module_tags.",
            unknown.join(", ")
        )));
    }
    Ok(normalized)
}

fn parse_uuid(raw: &str, label: &str) -> Result<Uuid> {
    Uuid::parse_str(raw.trim())
        .map_err(|_| Error::BadRequest(format!("invalid {label} id '{raw}'")))
}

fn map_unique_err(err: sqlx::Error) -> Error {
    if let sqlx::Error::Database(ref db_err) = err
        && db_err.code().as_deref() == Some("23505")
    {
        return Error::Conflict("an entry with that name or slug already exists".into());
    }
    Error::Database(err)
}
