//! Keeps the link between a patch and the variations made from it. Every
//! variation points straight at a whole patch, never at another variation.

use crate::error::Result;
use crate::models::{CatalogItemSummary, VariationSummary};
use crate::store_documents::Document;
use crate::variation::{apply, delta, describe_changes, same_modules};
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

/// Any fixed number. Saving one patch can rewrite others, so one save or delete
/// at a time touches these links.
const FAMILY_LOCK: i64 = 7_265_111;

pub(crate) async fn lock_families(tx: &mut Transaction<'_, Postgres>) -> Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(FAMILY_LOCK)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// A whole patch that others are compared with.
pub(crate) struct Original {
    pub id: Uuid,
    pub body: String,
}

/// The document an item has before it is replaced or deleted.
pub(crate) struct Current {
    pub id: Uuid,
    pub original: Option<Original>,
    body: String,
    dependents: Vec<Dependent>,
}

struct Dependent {
    id: Uuid,
    is_item: bool,
    /// Whole text, so its sound survives any change to the original.
    body: String,
}

pub(crate) async fn read_current(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
) -> Result<Option<Current>> {
    let row = sqlx::query(
        "SELECT d.id, d.body, o.id AS original_id, o.body AS original_body
         FROM documents d LEFT JOIN documents o ON o.id = d.original_id
         WHERE d.item_id = $1",
    )
    .bind(item_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let id: Uuid = row.get("id");
    let body: String = row.get("body");
    let original = row
        .get::<Option<Uuid>, _>("original_id")
        .map(|id| Original {
            id,
            body: row.get("original_body"),
        });
    let rows = sqlx::query(
        "SELECT d.id, d.body, d.item_id IS NOT NULL AS is_item
         FROM documents d LEFT JOIN catalog_items i ON i.id = d.item_id
         WHERE d.original_id = $1
         ORDER BY i.created_at NULLS LAST, d.id",
    )
    .bind(id)
    .fetch_all(&mut **tx)
    .await?;
    let dependents = rows
        .iter()
        .map(|row| {
            Ok(Dependent {
                id: row.get("id"),
                is_item: row.get("is_item"),
                body: apply(&body, row.get("body"))?,
            })
        })
        .collect::<Result<_>>()?;
    Ok(Some(Current {
        id,
        original,
        body,
        dependents,
    }))
}

/// Finds the whole patch behind a Seedbank address, if the person saving can
/// open that address.
pub(crate) async fn find_original(
    tx: &mut Transaction<'_, Postgres>,
    slug: &str,
    saver: Option<&str>,
) -> Result<Option<Original>> {
    let row = sqlx::query(
        "SELECT o.id, o.body
         FROM catalog_items i
         JOIN documents d ON d.item_id = i.id
         JOIN documents o ON o.id = COALESCE(d.original_id, d.id)
         WHERE i.slug = $1 AND d.kind_code = 1
           AND (i.visibility <> 'private' OR i.owner_sub = $2)",
    )
    .bind(slug)
    .bind(saver)
    .fetch_optional(&mut **tx)
    .await?;
    Ok(row.map(|row| Original {
        id: row.get("id"),
        body: row.get("body"),
    }))
}

async fn point_to(
    tx: &mut Transaction<'_, Postgres>,
    id: Uuid,
    original: Option<Uuid>,
    stored_body: &str,
) -> Result<()> {
    sqlx::query("UPDATE documents SET original_id = $2, body = $3 WHERE id = $1")
        .bind(id)
        .bind(original)
        .bind(stored_body)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

impl Current {
    /// Stores the variations against the new text of their original. When that
    /// is no longer a whole patch with the same modules, they leave it.
    pub(crate) async fn follow(
        self,
        tx: &mut Transaction<'_, Postgres>,
        new: &Document,
        new_is_variation: bool,
    ) -> Result<()> {
        if self.dependents.is_empty() {
            return Ok(());
        }
        if new_is_variation || new.kind != "patch" || !same_modules(&self.body, &new.body) {
            return self.release(tx).await;
        }
        for dependent in &self.dependents {
            let change = delta(&new.body, &dependent.body);
            point_to(tx, dependent.id, Some(self.id), &change).await?;
        }
        Ok(())
    }

    /// Makes the oldest variation the original of the others. Without another
    /// item to take over, each one becomes a whole patch.
    pub(crate) async fn release(self, tx: &mut Transaction<'_, Postgres>) -> Result<()> {
        let heir = self.dependents.iter().find(|d| d.is_item);
        if let Some(heir) = heir {
            point_to(tx, heir.id, None, &heir.body).await?;
        }
        for dependent in &self.dependents {
            match heir {
                Some(heir) if heir.id == dependent.id => {}
                Some(heir) => {
                    let change = delta(&heir.body, &dependent.body);
                    point_to(tx, dependent.id, Some(heir.id), &change).await?;
                }
                None => point_to(tx, dependent.id, None, &dependent.body).await?,
            }
        }
        Ok(())
    }
}

/// Describes a patch among its variations: the ones to list on its page, and how
/// it differs from its own original. A variation lists its siblings only when
/// the viewer cannot open the original they share.
pub(crate) async fn describe_family(
    pool: &PgPool,
    item: &CatalogItemSummary,
    doc: &Document,
    viewer_sub: Option<&str>,
) -> Result<(Vec<VariationSummary>, Vec<String>)> {
    if doc.kind != "patch" {
        return Ok((Vec::new(), Vec::new()));
    }
    let rows = sqlx::query(
        "SELECT d.body, o.body AS original_body, i.slug, i.title, i.visibility, i.is_official,
            CASE WHEN i.is_official THEN 'Voltaflora' ELSE COALESCE(u.handle, 'Community') END AS author_handle
         FROM documents me
         JOIN documents d ON COALESCE(me.original_id, me.id) IN (d.id, d.original_id) AND d.id <> me.id
         JOIN catalog_items i ON i.id = d.item_id
         LEFT JOIN documents o ON o.id = d.original_id
         LEFT JOIN users u ON u.sub = i.owner_sub
         WHERE me.item_id = $1 AND (i.visibility = 'public' OR i.owner_sub = $2)
         ORDER BY i.is_official DESC, i.created_at, i.slug",
    )
    .bind(item.id)
    .bind(viewer_sub)
    .fetch_all(pool)
    .await?;
    let mut variations = Vec::new();
    for row in rows {
        let stored: String = row.get("body");
        let slug: String = row.get("slug");
        let body = match row.get::<Option<String>, _>("original_body") {
            Some(original) => apply(&original, &stored)?,
            None => stored,
        };
        if let Some(original) = &item.original {
            if original.slug == slug {
                return Ok((Vec::new(), describe_changes(&body, &doc.body)));
            }
            continue;
        }
        variations.push(VariationSummary {
            slug,
            title: row.get("title"),
            author_handle: row.get("author_handle"),
            is_official: row.get("is_official"),
            visibility: row.get("visibility"),
            changes: describe_changes(&doc.body, &body),
        });
    }
    Ok((variations, Vec::new()))
}
