//! Reads and writes the document of an item. A project is stored in parts and
//! rebuilt whenever its text is read.

use crate::agent_parser::{parse_and_validate_agent_text, parse_literal, strip_ci_prefix};
use crate::agent_text::{TextMetrics, kind_code, kind_name};
use crate::document::{self, Part, compose_text, join_project, split_project};
use crate::error::{Error, Result};
use crate::store_variations::{Current, Original, find_original, lock_families, read_current};
use crate::variation::{apply, delta, same_modules, take_original, with_original};
use sqlx::{PgPool, Postgres, Row, Transaction};
use std::collections::HashMap;
use uuid::Uuid;

const MAX_TEXT_BYTES: usize = 1_048_576;

/// A whole document as clients send and receive it, without its header line.
#[derive(Debug, Clone)]
pub struct Document {
    pub kind: &'static str,
    pub name: String,
    pub body: String,
    /// Seedbank address of the patch this one was made from. The instruments of a
    /// project name theirs inside `body`.
    pub from: Option<String>,
}

impl Document {
    pub fn new(kind: &'static str, name: String, body: String) -> Self {
        let (body, from) = match kind {
            "project" => (body, None),
            "patch" => take_original(&body),
            _ => (take_original(&body).0, None),
        };
        Self {
            kind,
            name,
            body,
            from,
        }
    }

    /// Checks every command. Agents write text by hand, so they need the
    /// numbered line that is wrong.
    pub fn checked(raw: &str) -> Result<Self> {
        let parsed = parse_and_validate_agent_text(raw)?;
        Ok(Self::new(
            kind_name(parsed.kind_code),
            parsed.name,
            document::body_of(&parsed.normalized_text),
        ))
    }

    /// Accepts text the Studio wrote. The Studio has already checked it against
    /// its own module registry, so a disagreement here must not block a save.
    pub fn from_studio(raw: &str) -> Result<Self> {
        let checked = Self::checked(raw);
        if let Err(err) = &checked {
            tracing::warn!(%err, "Studio text differs from the server's grammar");
            return Self::unchecked(raw);
        }
        checked
    }

    /// Reads only the header line.
    pub fn unchecked(raw: &str) -> Result<Self> {
        if raw.len() > MAX_TEXT_BYTES {
            return Err(Error::BadRequest("Agent text exceeds 1 MiB limit".into()));
        }
        if raw.contains("\"data:audio/") {
            return Err(Error::BadRequest(
                "Embedded PCM audio data URLs cannot be uploaded to the catalog.".into(),
            ));
        }
        let bad_header =
            || Error::BadRequest("Start with Voltaflora <kind> 1 \"<Name>\"".to_owned());
        let header = document::commands(raw).next().ok_or_else(bad_header)?;
        let (kind, rest) = strip_ci_prefix(header, "Voltaflora ")
            .and_then(|rest| rest.split_once(' '))
            .ok_or_else(bad_header)?;
        let name = rest.trim().strip_prefix("1 ").ok_or_else(bad_header)?;
        let code = kind_code(&kind.to_ascii_lowercase()).ok_or_else(bad_header)?;
        Ok(Self::new(
            kind_name(code),
            parse_literal(name)?,
            document::body_of(raw),
        ))
    }

    pub fn text(&self) -> String {
        match &self.from {
            Some(slug) => compose_text(self.kind, &self.name, &with_original(&self.body, slug)),
            None => compose_text(self.kind, &self.name, &self.body),
        }
    }

    pub fn metrics(&self) -> TextMetrics {
        TextMetrics::measure(self.kind, &self.body)
    }

    pub fn parts(&self) -> Vec<Part> {
        document::loadable_parts(self.kind, &self.body)
    }

    pub fn part(&self, address: &str) -> Result<Self> {
        self.parts()
            .into_iter()
            .find(|p| p.part == address)
            .map(|p| Self::new(p.kind, p.name, p.body))
            .ok_or_else(|| Error::NotFound(format!("this item has no part named {address}")))
    }
}

#[derive(Clone, Copy)]
enum Owner<'a> {
    Item(Uuid),
    Project(Uuid, &'a str),
}

async fn insert_row(
    tx: &mut Transaction<'_, Postgres>,
    owner: Owner<'_>,
    doc: &Document,
    stored_body: &str,
    original: Option<Uuid>,
) -> Result<Uuid> {
    let (item, project, part) = match owner {
        Owner::Item(id) => (Some(id), None, None),
        Owner::Project(id, part) => (None, Some(id), Some(part)),
    };
    // Counts describe the whole document, even when its parts are stored apart.
    let m = doc.metrics();
    let id = sqlx::query_scalar(
        "INSERT INTO documents (
            item_id, project_id, part, kind_code, name, body, text_size,
            module_slugs, bank_slugs, instrument_count, voice_count, module_count,
            wire_count, mod_count, pad_count, bars, bpm_x100, meter_packed, note_count,
            original_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
         ON CONFLICT (item_id) DO UPDATE SET (
            kind_code, name, body, text_size, module_slugs, bank_slugs, instrument_count,
            voice_count, module_count, wire_count, mod_count, pad_count, bars, bpm_x100,
            meter_packed, note_count, original_id
         ) = ROW(
            EXCLUDED.kind_code, EXCLUDED.name, EXCLUDED.body, EXCLUDED.text_size,
            EXCLUDED.module_slugs, EXCLUDED.bank_slugs, EXCLUDED.instrument_count,
            EXCLUDED.voice_count, EXCLUDED.module_count, EXCLUDED.wire_count,
            EXCLUDED.mod_count, EXCLUDED.pad_count, EXCLUDED.bars, EXCLUDED.bpm_x100,
            EXCLUDED.meter_packed, EXCLUDED.note_count, EXCLUDED.original_id
         )
         RETURNING id",
    )
    .bind(item)
    .bind(project)
    .bind(part)
    .bind(kind_code(doc.kind))
    .bind(&doc.name)
    .bind(stored_body)
    .bind(i32::try_from(compose_text(doc.kind, &doc.name, &doc.body).len()).unwrap_or(i32::MAX))
    .bind(m.modules.into_iter().collect::<Vec<_>>())
    .bind(m.banks.into_iter().collect::<Vec<_>>())
    .bind(m.instrument_count)
    .bind(m.voice_count)
    .bind(m.module_count)
    .bind(m.wire_count)
    .bind(m.mod_count)
    .bind(m.pad_count)
    .bind(m.bars)
    .bind(m.bpm_x100)
    .bind(m.meter_packed)
    .bind(m.note_count)
    .bind(original)
    .fetch_one(&mut **tx)
    .await?;
    Ok(id)
}

/// Stores a document, as a variation when it has the same modules as `original`.
/// Returns whether it became one.
async fn insert_document(
    tx: &mut Transaction<'_, Postgres>,
    owner: Owner<'_>,
    doc: &Document,
    original: Option<Original>,
) -> Result<bool> {
    let original = original.filter(|o| doc.kind == "patch" && same_modules(&o.body, &doc.body));
    let change = original
        .map(|o| (o.id, delta(&o.body, &doc.body)))
        .filter(|(_, change)| change.len() <= MAX_TEXT_BYTES);
    let (body, id) = match &change {
        Some((id, change)) => (change.as_str(), Some(*id)),
        None => (doc.body.as_str(), None),
    };
    insert_row(tx, owner, doc, body, id).await?;
    Ok(id.is_some())
}

/// The patch that a document says it came from.
async fn named_original(
    tx: &mut Transaction<'_, Postgres>,
    doc: &Document,
    saver: Option<&str>,
) -> Result<Option<Original>> {
    match &doc.from {
        Some(slug) => find_original(tx, slug, saver).await,
        None => Ok(None),
    }
}

/// The patch an item is based on: the one its text names, or else the one it
/// already has. An item is never its own original.
async fn choose_original(
    tx: &mut Transaction<'_, Postgres>,
    doc: &Document,
    saver: Option<&str>,
    current: Option<&mut Current>,
) -> Result<Option<Original>> {
    let named = named_original(tx, doc, saver).await?;
    let Some(current) = current else {
        return Ok(named);
    };
    let original = named.or_else(|| current.original.take());
    Ok(original.filter(|o| o.id != current.id))
}

/// Saves the document of an item, replacing the one it has. `saver` is the
/// person whose items may be used as originals even when private.
pub async fn save_document(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
    doc: &Document,
    saver: Option<&str>,
) -> Result<()> {
    lock_families(tx).await?;
    let mut current = read_current(tx, item_id).await?;
    let current_id = current.as_ref().map(|c| c.id);
    sqlx::query("DELETE FROM documents WHERE project_id = $1")
        .bind(current_id)
        .execute(&mut **tx)
        .await?;

    let original = choose_original(tx, doc, saver, current.as_mut()).await?;

    let mut varied = false;
    if doc.kind == "project" {
        insert_project(tx, item_id, doc, saver).await?;
    } else {
        varied = insert_document(tx, Owner::Item(item_id), doc, original).await?;
    }
    match current {
        Some(current) => current.follow(tx, doc, varied).await,
        None => Ok(()),
    }
}

async fn insert_project(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
    doc: &Document,
    saver: Option<&str>,
) -> Result<()> {
    let Some(split) = split_project(&doc.body) else {
        let whole = Document {
            body: take_original(&doc.body).0,
            ..doc.clone()
        };
        insert_row(tx, Owner::Item(item_id), &whole, &whole.body, None).await?;
        return Ok(());
    };
    let project = insert_row(tx, Owner::Item(item_id), doc, &split.body, None).await?;
    for part in split.parts {
        let doc = Document::new(part.kind, part.name, part.body);
        let original = named_original(tx, &doc, saver).await?;
        insert_document(tx, Owner::Project(project, &part.part), &doc, original).await?;
    }
    Ok(())
}

/// Lets go of an item's variations before the item is deleted.
pub async fn release_document(tx: &mut Transaction<'_, Postgres>, item_id: Uuid) -> Result<()> {
    lock_families(tx).await?;
    if let Some(current) = read_current(tx, item_id).await? {
        current.release(tx).await?;
    }
    Ok(())
}

/// A document read for one viewer.
pub struct StoredDocument {
    pub doc: Document,
    /// Titles of the originals its instruments name, by Seedbank address.
    pub originals: HashMap<String, String>,
}

/// Reads the whole document of an item under the item's current title. A patch
/// names itself as the original of whatever is made from it. An instrument of a
/// project names its original only if the viewer could find that by browsing.
pub async fn load_document(
    pool: &PgPool,
    item_id: Uuid,
    viewer_sub: Option<&str>,
) -> Result<StoredDocument> {
    let rows = sqlx::query(
        "SELECT d.part, d.kind_code, d.name, d.body, i.title, i.slug,
            o.body AS original_body, oi.slug AS original_slug, oi.title AS original_title
         FROM documents root
         JOIN catalog_items i ON i.id = root.item_id
         JOIN documents d ON d.id = root.id OR d.project_id = root.id
         LEFT JOIN documents o ON o.id = d.original_id
         LEFT JOIN catalog_items oi ON oi.id = o.item_id
            AND (oi.visibility = 'public' OR oi.owner_sub = $2)
         WHERE root.item_id = $1",
    )
    .bind(item_id)
    .bind(viewer_sub)
    .fetch_all(pool)
    .await?;
    let mut whole = None;
    let mut parts = Vec::new();
    let mut originals = HashMap::new();
    for row in rows {
        let kind = kind_name(row.get("kind_code"));
        let mut body: String = row.get("body");
        if let Some(original) = row.get::<Option<String>, _>("original_body") {
            body = apply(&original, &body)?;
        }
        let Some(part) = row.get("part") else {
            whole = Some(Document {
                kind,
                name: row.get("title"),
                body,
                from: (kind == "patch").then(|| row.get("slug")),
            });
            continue;
        };
        if let Some(slug) = row.get::<Option<String>, _>("original_slug") {
            body = with_original(&body, &slug);
            originals.insert(slug, row.get("original_title"));
        }
        parts.push(Part {
            part,
            kind,
            name: row.get("name"),
            body,
            depth: 1,
        });
    }
    let mut doc = whole.ok_or_else(|| Error::NotFound("this item has no document".into()))?;
    if !parts.is_empty() {
        doc.body = join_project(&doc.body, &parts);
    }
    Ok(StoredDocument { doc, originals })
}
