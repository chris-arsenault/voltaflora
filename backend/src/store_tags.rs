use crate::auth::UserClaims;
use crate::error::{Error, Result};
use crate::models::{CatalogTag, CreateTagRequest, UpdateTagRequest};
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

fn require_admin(claims: &UserClaims) -> Result<()> {
    if !claims.is_admin() {
        return Err(Error::Forbidden(
            "only admins can manage catalog tags".into(),
        ));
    }
    Ok(())
}

pub fn normalize_tag_slug(raw: &str) -> Result<String> {
    let mut slug = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            slug.push(ch);
            prev_dash = false;
        } else if (ch == '-' || ch.is_whitespace()) && !slug.is_empty() && !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    let clean = slug.trim_matches('-').to_owned();
    if clean.is_empty() || clean.len() > 32 || !clean.as_bytes()[0].is_ascii_alphanumeric() {
        return Err(Error::BadRequest(format!(
            "invalid tag slug '{raw}'; use 1-32 lowercase letters, digits, hyphens, or underscores"
        )));
    }
    Ok(clean)
}

fn validate_label(raw: &str, field: &str) -> Result<String> {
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

fn map_tag_row(row: &sqlx::postgres::PgRow) -> CatalogTag {
    CatalogTag {
        id: row.get("id"),
        slug: row.get("slug"),
        label: row.get("label"),
        group: row.get("group_name"),
        description: row.get("description"),
        sort_order: row.get("sort_order"),
        item_count: row.get("item_count"),
    }
}

pub async fn list_tags(pool: &PgPool) -> Result<Vec<CatalogTag>> {
    let rows = sqlx::query(
        "SELECT
            ct.id,
            ct.slug,
            ct.label,
            ct.group_name,
            ct.description,
            ct.sort_order,
            (SELECT COUNT(*) FROM catalog_item_tags cit WHERE cit.tag = ct.slug) AS item_count
         FROM catalog_tags ct
         ORDER BY ct.group_name ASC, ct.sort_order ASC, ct.label ASC",
    )
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().map(map_tag_row).collect())
}

/// Validates and deduplicates requested item tags against the admin-managed `catalog_tags` table.
/// Rejects unknown/free-text tags with a helpful error listing valid slugs.
pub async fn resolve_item_tags(pool: &PgPool, requested: &[String]) -> Result<Vec<String>> {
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
    let valid_slugs: Vec<String> =
        sqlx::query_scalar("SELECT slug FROM catalog_tags WHERE slug = ANY($1)")
            .bind(&normalized)
            .fetch_all(pool)
            .await?;
    let unknown: Vec<&str> = normalized
        .iter()
        .filter(|s| !valid_slugs.contains(s))
        .map(String::as_str)
        .collect();
    if !unknown.is_empty() {
        return Err(Error::BadRequest(format!(
            "unknown tag(s): {}. Tags must be chosen from the managed catalog_tags list.",
            unknown.join(", ")
        )));
    }
    Ok(normalized)
}

pub async fn create_tag(
    pool: &PgPool,
    claims: &UserClaims,
    req: CreateTagRequest,
) -> Result<CatalogTag> {
    require_admin(claims)?;
    let label = validate_label(&req.label, "label")?;
    let group = validate_label(&req.group, "group")?;
    let description = validate_description(&req.description)?;
    let slug_src = req.slug.as_deref().unwrap_or(&label);
    let slug = normalize_tag_slug(slug_src)?;
    let sort_order = validate_sort_order(req.sort_order.unwrap_or(100))?;

    let row = sqlx::query(
        "INSERT INTO catalog_tags (slug, label, group_name, description, sort_order)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, slug, label, group_name, description, sort_order, 0::bigint AS item_count",
    )
    .bind(&slug)
    .bind(&label)
    .bind(&group)
    .bind(&description)
    .bind(sort_order)
    .fetch_one(pool)
    .await
    .map_err(map_tag_db_err)?;
    Ok(map_tag_row(&row))
}

struct TagDraft {
    slug: String,
    label: String,
    group: String,
    description: String,
    sort_order: i16,
}

fn resolve_tag_update_fields(
    existing: &sqlx::postgres::PgRow,
    req: &UpdateTagRequest,
) -> Result<TagDraft> {
    Ok(TagDraft {
        slug: match req.slug.as_deref() {
            Some(raw) => normalize_tag_slug(raw)?,
            None => existing.get("slug"),
        },
        label: match req.label.as_deref() {
            Some(raw) => validate_label(raw, "label")?,
            None => existing.get("label"),
        },
        group: match req.group.as_deref() {
            Some(raw) => validate_label(raw, "group")?,
            None => existing.get("group_name"),
        },
        description: match req.description.as_deref() {
            Some(raw) => validate_description(raw)?,
            None => existing.get("description"),
        },
        sort_order: match req.sort_order {
            Some(v) => validate_sort_order(v)?,
            None => existing.get("sort_order"),
        },
    })
}

pub async fn update_tag(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    req: UpdateTagRequest,
) -> Result<CatalogTag> {
    require_admin(claims)?;
    let id = Uuid::parse_str(id_str.trim())
        .map_err(|_| Error::BadRequest(format!("invalid tag id '{id_str}'")))?;

    let existing = sqlx::query(
        "SELECT id, slug, label, group_name, description, sort_order FROM catalog_tags WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| Error::NotFound(format!("tag not found: {id_str}")))?;

    let next = resolve_tag_update_fields(&existing, &req)?;

    let row = sqlx::query(
        "UPDATE catalog_tags
         SET slug = $1, label = $2, group_name = $3, description = $4, sort_order = $5, updated_at = now()
         WHERE id = $6
         RETURNING
            id,
            slug,
            label,
            group_name,
            description,
            sort_order,
            (SELECT COUNT(*) FROM catalog_item_tags cit WHERE cit.tag = catalog_tags.slug) AS item_count",
    )
    .bind(&next.slug)
    .bind(&next.label)
    .bind(&next.group)
    .bind(&next.description)
    .bind(next.sort_order)
    .bind(id)
    .fetch_one(pool)
    .await
    .map_err(map_tag_db_err)?;

    Ok(map_tag_row(&row))
}

pub async fn delete_tag(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    require_admin(claims)?;
    let id = Uuid::parse_str(id_str.trim())
        .map_err(|_| Error::BadRequest(format!("invalid tag id '{id_str}'")))?;

    let mut tx = pool.begin().await?;
    let old_slug: String = sqlx::query_scalar("SELECT slug FROM catalog_tags WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| Error::NotFound(format!("tag not found: {id_str}")))?;

    let affected = reassign_tag_items(&mut tx, id, &old_slug, reassign_to_str).await?;
    sqlx::query("DELETE FROM catalog_tags WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(affected)
}

async fn reassign_tag_items(
    tx: &mut Transaction<'_, Postgres>,
    old_id: Uuid,
    old_slug: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    let Some(target_raw) = reassign_to_str.map(str::trim).filter(|s| !s.is_empty()) else {
        let count: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM catalog_item_tags WHERE tag = $1")
                .bind(old_slug)
                .fetch_one(&mut **tx)
                .await?;
        return Ok(count);
    };
    let target_id = Uuid::parse_str(target_raw)
        .map_err(|_| Error::BadRequest(format!("invalid reassignTo id '{target_raw}'")))?;
    if target_id == old_id {
        return Err(Error::BadRequest(
            "reassignTo must be a different tag".into(),
        ));
    }
    let target_slug: String = sqlx::query_scalar("SELECT slug FROM catalog_tags WHERE id = $1")
        .bind(target_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| Error::NotFound(format!("target tag not found: {target_raw}")))?;

    // Copy memberships to target tag (avoiding duplicates when an item already has both)
    let moved = sqlx::query(
        "INSERT INTO catalog_item_tags (item_id, tag)
         SELECT item_id, $1 FROM catalog_item_tags WHERE tag = $2
         ON CONFLICT DO NOTHING",
    )
    .bind(&target_slug)
    .bind(old_slug)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    Ok(i64::try_from(moved).unwrap_or(0))
}

fn map_tag_db_err(err: sqlx::Error) -> Error {
    if let sqlx::Error::Database(ref db_err) = err
        && db_err.code().as_deref() == Some("23505")
    {
        return Error::Conflict("a tag with that slug already exists".into());
    }
    Error::Database(err)
}
