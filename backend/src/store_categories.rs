use crate::agent_text::{kind_code, kind_name};
use crate::auth::UserClaims;
use crate::error::{Error, Result};
use crate::models::{CatalogCategory, CreateCategoryRequest, UpdateCategoryRequest};
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

fn require_admin(claims: &UserClaims) -> Result<()> {
    if !claims.is_admin() {
        return Err(Error::Forbidden(
            "only admins can manage catalog categories".into(),
        ));
    }
    Ok(())
}

fn parse_kind_code(raw: &str) -> Result<i16> {
    let trimmed = raw.trim().to_ascii_lowercase();
    kind_code(&trimmed).ok_or_else(|| {
        Error::BadRequest(format!(
            "invalid kind '{raw}'; expected one of: project, patch, kit, sketch, notes, drums, fx"
        ))
    })
}

fn validate_category_name(raw: &str) -> Result<String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.chars().count() > 48 {
        return Err(Error::BadRequest(
            "category name must be between 1 and 48 characters".into(),
        ));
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

fn map_category_row(row: &sqlx::postgres::PgRow) -> CatalogCategory {
    let kc: i16 = row.get("kind_code");
    CatalogCategory {
        id: row.get("id"),
        kind: kind_name(kc).to_owned(),
        name: row.get("name"),
        description: row.get("description"),
        sort_order: row.get("sort_order"),
        item_count: row.get("item_count"),
    }
}

pub async fn list_categories(
    pool: &PgPool,
    kind_filter: Option<&str>,
) -> Result<Vec<CatalogCategory>> {
    let filter_kc = match kind_filter.map(str::trim).filter(|s| !s.is_empty()) {
        Some(k) if !k.eq_ignore_ascii_case("all") => Some(parse_kind_code(k)?),
        _ => None,
    };
    let rows = sqlx::query(
        "SELECT
            cc.id,
            cc.kind_code,
            cc.name,
            cc.description,
            cc.sort_order,
            (SELECT COUNT(*) FROM catalog_items ci
             WHERE ci.kind_code = cc.kind_code AND ci.category = cc.name) AS item_count
         FROM catalog_categories cc
         WHERE ($1::smallint IS NULL OR cc.kind_code = $1)
         ORDER BY cc.kind_code ASC, cc.sort_order ASC, cc.name ASC",
    )
    .bind(filter_kc)
    .fetch_all(pool)
    .await?;

    Ok(rows.iter().map(map_category_row).collect())
}

pub async fn resolve_category_for_kind(
    pool: &PgPool,
    kind_code_val: i16,
    requested: Option<&str>,
) -> Result<String> {
    let trimmed = requested.map(str::trim).filter(|s| !s.is_empty());
    if let Some(name) = trimmed {
        let matched: Option<String> = sqlx::query_scalar(
            "SELECT name FROM catalog_categories
             WHERE kind_code = $1 AND lower(name) = lower($2)",
        )
        .bind(kind_code_val)
        .bind(name)
        .fetch_optional(pool)
        .await?;
        if let Some(canonical) = matched {
            return Ok(canonical);
        }
        let valid: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM catalog_categories
             WHERE kind_code = $1
             ORDER BY sort_order ASC, name ASC",
        )
        .bind(kind_code_val)
        .fetch_all(pool)
        .await?;
        return Err(Error::BadRequest(format!(
            "unknown category '{}' for {}. Valid categories: {}",
            name,
            kind_name(kind_code_val),
            valid.join(", ")
        )));
    }

    sqlx::query_scalar(
        "SELECT name FROM catalog_categories
         WHERE kind_code = $1
         ORDER BY sort_order ASC, name ASC
         LIMIT 1",
    )
    .bind(kind_code_val)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| {
        Error::BadRequest(format!(
            "no categories are configured for {}",
            kind_name(kind_code_val)
        ))
    })
}

pub async fn create_category(
    pool: &PgPool,
    claims: &UserClaims,
    req: CreateCategoryRequest,
) -> Result<CatalogCategory> {
    require_admin(claims)?;
    let kc = parse_kind_code(&req.kind)?;
    let name = validate_category_name(&req.name)?;
    let description = validate_description(&req.description)?;
    let sort_order = validate_sort_order(req.sort_order.unwrap_or(100))?;

    let row = sqlx::query(
        "INSERT INTO catalog_categories (kind_code, name, description, sort_order)
         VALUES ($1, $2, $3, $4)
         RETURNING id, kind_code, name, description, sort_order, 0::bigint AS item_count",
    )
    .bind(kc)
    .bind(&name)
    .bind(&description)
    .bind(sort_order)
    .fetch_one(pool)
    .await
    .map_err(map_category_db_err)?;

    Ok(map_category_row(&row))
}

pub async fn update_category(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    req: UpdateCategoryRequest,
) -> Result<CatalogCategory> {
    require_admin(claims)?;
    let id = Uuid::parse_str(id_str.trim())
        .map_err(|_| Error::BadRequest(format!("invalid category id '{id_str}'")))?;

    let existing = sqlx::query(
        "SELECT id, kind_code, name, description, sort_order FROM catalog_categories WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| Error::NotFound(format!("category not found: {id_str}")))?;

    let next_name = match req.name.as_deref() {
        Some(raw) => validate_category_name(raw)?,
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
        "UPDATE catalog_categories
         SET name = $1, description = $2, sort_order = $3, updated_at = now()
         WHERE id = $4
         RETURNING
            id,
            kind_code,
            name,
            description,
            sort_order,
            (SELECT COUNT(*) FROM catalog_items ci
             WHERE ci.kind_code = catalog_categories.kind_code
               AND ci.category = catalog_categories.name) AS item_count",
    )
    .bind(&next_name)
    .bind(&next_desc)
    .bind(next_sort)
    .bind(id)
    .fetch_one(pool)
    .await
    .map_err(map_category_db_err)?;

    Ok(map_category_row(&row))
}

pub async fn delete_category(
    pool: &PgPool,
    claims: &UserClaims,
    id_str: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    require_admin(claims)?;
    let id = Uuid::parse_str(id_str.trim())
        .map_err(|_| Error::BadRequest(format!("invalid category id '{id_str}'")))?;

    let mut tx = pool.begin().await?;
    let (kc, old_name) = fetch_category_for_delete(&mut tx, id, id_str).await?;
    let affected = reassign_or_guard_items(&mut tx, id, kc, &old_name, reassign_to_str).await?;

    sqlx::query("DELETE FROM catalog_categories WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(affected)
}

async fn fetch_category_for_delete(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
    id_str: &str,
) -> Result<(i16, String)> {
    let row = sqlx::query("SELECT kind_code, name FROM catalog_categories WHERE id = $1")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| Error::NotFound(format!("category not found: {id_str}")))?;
    Ok((row.get("kind_code"), row.get("name")))
}

async fn reassign_or_guard_items(
    tx: &mut Transaction<'_, Postgres>,
    old_id: Uuid,
    kc: i16,
    old_name: &str,
    reassign_to_str: Option<&str>,
) -> Result<i64> {
    let count: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM catalog_items WHERE kind_code = $1 AND category = $2",
    )
    .bind(kc)
    .bind(old_name)
    .fetch_one(&mut **tx)
    .await?;

    let Some(target_raw) = reassign_to_str.map(str::trim).filter(|s| !s.is_empty()) else {
        if count > 0 {
            return Err(Error::Conflict(format!(
                "category '{old_name}' is used by {count} item(s); specify reassignTo to move them before deleting"
            )));
        }
        return Ok(0);
    };

    let target_id = Uuid::parse_str(target_raw)
        .map_err(|_| Error::BadRequest(format!("invalid reassignTo id '{target_raw}'")))?;
    if target_id == old_id {
        return Err(Error::BadRequest(
            "reassignTo must be a different category".into(),
        ));
    }
    let target_row = sqlx::query("SELECT kind_code, name FROM catalog_categories WHERE id = $1")
        .bind(target_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| Error::NotFound(format!("target category not found: {target_raw}")))?;
    let target_kc: i16 = target_row.get("kind_code");
    let target_name: String = target_row.get("name");
    if target_kc != kc {
        return Err(Error::BadRequest(
            "reassignTo category must belong to the same document kind".into(),
        ));
    }

    let moved = sqlx::query(
        "UPDATE catalog_items SET category = $1, updated_at = now()
         WHERE kind_code = $2 AND category = $3",
    )
    .bind(&target_name)
    .bind(kc)
    .bind(old_name)
    .execute(&mut **tx)
    .await?
    .rows_affected();
    Ok(i64::try_from(moved).unwrap_or(count))
}

fn map_category_db_err(err: sqlx::Error) -> Error {
    if let sqlx::Error::Database(db_err) = &err
        && db_err.is_unique_violation()
    {
        return Error::Conflict("a category with that name already exists for this kind".into());
    }
    Error::Database(err)
}
