//! Reads and writes the document of an item. A project is stored in parts and
//! rebuilt whenever its text is read.

use crate::agent_parser::{parse_and_validate_agent_text, parse_literal, strip_ci_prefix};
use crate::agent_text::{TextMetrics, kind_code, kind_name};
use crate::document::{self, Part, compose_text, join_project, split_project};
use crate::error::{Error, Result};
use sqlx::{PgPool, Postgres, Row, Transaction};
use uuid::Uuid;

const MAX_TEXT_BYTES: usize = 1_048_576;

/// A whole document as clients send and receive it, without its header line.
#[derive(Debug, Clone)]
pub struct Document {
    pub kind: &'static str,
    pub name: String,
    pub body: String,
}

impl Document {
    /// Checks every command. Agents write text by hand, so they need the
    /// numbered line that is wrong.
    pub fn checked(raw: &str) -> Result<Self> {
        let parsed = parse_and_validate_agent_text(raw)?;
        Ok(Self {
            kind: kind_name(parsed.kind_code),
            name: parsed.name,
            body: document::body_of(&parsed.normalized_text),
        })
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
        Ok(Self {
            kind: kind_name(code),
            name: parse_literal(name)?,
            body: document::body_of(raw),
        })
    }

    pub fn text(&self) -> String {
        compose_text(self.kind, &self.name, &self.body)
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
            .map(|p| Self {
                kind: p.kind,
                name: p.name,
                body: p.body,
            })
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
            wire_count, mod_count, pad_count, bars, bpm_x100, meter_packed, note_count
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         RETURNING id",
    )
    .bind(item)
    .bind(project)
    .bind(part)
    .bind(kind_code(doc.kind))
    .bind(&doc.name)
    .bind(stored_body)
    .bind(i32::try_from(doc.text().len()).unwrap_or(i32::MAX))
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
    .fetch_one(&mut **tx)
    .await?;
    Ok(id)
}

/// Replaces the document of an item.
pub async fn save_document(
    tx: &mut Transaction<'_, Postgres>,
    item_id: Uuid,
    doc: &Document,
) -> Result<()> {
    sqlx::query("DELETE FROM documents WHERE item_id = $1")
        .bind(item_id)
        .execute(&mut **tx)
        .await?;
    let split = (doc.kind == "project")
        .then(|| split_project(&doc.body))
        .flatten();
    let Some(split) = split else {
        insert_row(tx, Owner::Item(item_id), doc, &doc.body).await?;
        return Ok(());
    };
    let project = insert_row(tx, Owner::Item(item_id), doc, &split.body).await?;
    for part in split.parts {
        let doc = Document {
            kind: part.kind,
            name: part.name,
            body: part.body,
        };
        insert_row(tx, Owner::Project(project, &part.part), &doc, &doc.body).await?;
    }
    Ok(())
}

/// Reads the whole document of an item under the item's current title.
pub async fn load_document(pool: &PgPool, item_id: Uuid) -> Result<Document> {
    let rows = sqlx::query(
        "SELECT d.part, d.kind_code, d.name, d.body, i.title
         FROM documents root
         JOIN catalog_items i ON i.id = root.item_id
         JOIN documents d ON d.id = root.id OR d.project_id = root.id
         WHERE root.item_id = $1",
    )
    .bind(item_id)
    .fetch_all(pool)
    .await?;
    let mut whole = None;
    let mut parts = Vec::new();
    for row in rows {
        let kind = kind_name(row.get("kind_code"));
        let body: String = row.get("body");
        match row.get::<Option<String>, _>("part") {
            Some(part) => parts.push(Part {
                part,
                kind,
                name: row.get("name"),
                body,
                depth: 1,
            }),
            None => {
                whole = Some(Document {
                    kind,
                    name: row.get("title"),
                    body,
                });
            }
        }
    }
    let mut whole = whole.ok_or_else(|| Error::NotFound("this item has no document".into()))?;
    if !parts.is_empty() {
        whole.body = join_project(&whole.body, &parts);
    }
    Ok(whole)
}
