//! The storage that `documents` replaced: gzipped components addressed by hash.
//!
//! Everything that still touches it is in this file, so removing the old tables
//! means deleting this file and its three callers. It copies old items into
//! `documents` when the API starts, and keeps two public routes alive for
//! Pathiel builds that carry an older copy of the embedded rack.

use crate::api::gzip_text;
use crate::document::compose_text;
use crate::error::{Error, Result};
use crate::store_documents::{Document, save_document};
use crate::variation::take_original;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use flate2::read::GzDecoder;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Postgres, Row, Transaction, postgres::PgRow};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use uuid::Uuid;

const MAX_TEXT_BYTES: u64 = 1_048_576;
/// Any fixed number: only one API instance copies at a time.
const COPY_LOCK: i64 = 7_265_110;

fn gunzip(bytes: &[u8]) -> Result<String> {
    let mut text = String::new();
    GzDecoder::new(bytes)
        .take(MAX_TEXT_BYTES + 1)
        .read_to_string(&mut text)
        .map_err(|e| Error::Internal(format!("stored component is unreadable: {e}")))?;
    Ok(text)
}

fn single_component_bundle(name: &str, kind: &str, text: &str, gz: &[u8]) -> Value {
    let sha = hex::encode(Sha256::digest(text.as_bytes()));
    json!({
        "version": 2,
        "rootSha256": sha,
        "name": name,
        "components": [{
            "sha256": sha,
            "kind": kind,
            "ownBytesB64": URL_SAFE_NO_PAD.encode(gz),
            "rawSize": text.len(),
            "refs": [],
        }],
    })
}

/// The bundle format older embeds expect, made from the current document.
pub fn bundle_of(doc: &Document) -> Result<Value> {
    // Older embeds do not know the From command.
    let body = take_original(&doc.body).0;
    let text = compose_text(doc.kind, &doc.name, &body);
    Ok(single_component_bundle(
        &doc.name,
        doc.kind,
        &text,
        &gzip_text(&text)?,
    ))
}

/// A component an older embed pinned by hash. It opens while an item that can
/// be opened without signing in still has the text it was pinned from.
pub async fn pinned_bundle(pool: &PgPool, sha256_hex: &str) -> Result<Value> {
    let sha = hex::decode(sha256_hex)
        .ok()
        .filter(|bytes| bytes.len() == 32)
        .ok_or_else(|| Error::BadRequest("invalid sha256 hex digest".into()))?;
    let row = sqlx::query(
        "WITH RECURSIVE holders(sha256) AS (
            SELECT $1::bytea
            UNION
            SELECT r.parent_sha256 FROM component_refs r JOIN holders h ON h.sha256 = r.child_sha256
         )
         SELECT c.own_bytes, i.title, c.sha256 = i.root_sha256 AS is_root
         FROM components c, holders h
         JOIN catalog_items i ON i.root_sha256 = h.sha256
         WHERE c.sha256 = $1 AND i.visibility <> 'private'
         ORDER BY is_root DESC, i.is_official DESC, i.created_at LIMIT 1",
    )
    .bind(&sha)
    .fetch_optional(pool)
    .await?
    .ok_or_else(|| Error::NotFound(format!("component not found: {sha256_hex}")))?;
    let gz: Vec<u8> = row.get("own_bytes");
    let text = gunzip(&gz)?;
    let doc = Document::unchecked(&text)?;
    let name = if row.get("is_root") {
        row.get("title")
    } else {
        doc.name
    };
    Ok(single_component_bundle(&name, doc.kind, &text, &gz))
}

/// Copies one item. An item that cannot be read is logged and left for later.
async fn copy_item(tx: &mut Transaction<'_, Postgres>, row: &PgRow) -> Result<bool> {
    let id: Uuid = row.get("id");
    let gz: Vec<u8> = row.get("own_bytes");
    match gunzip(&gz).and_then(|text| Document::unchecked(&readable_names(&text))) {
        Ok(doc) => {
            save_document(tx, id, &doc, None).await?;
            Ok(true)
        }
        Err(err) => {
            tracing::error!(item = %id, %err, "item could not be copied");
            Ok(false)
        }
    }
}

const WAITING: &str = "FROM catalog_items i JOIN components c ON c.sha256 = i.root_sha256
     WHERE NOT EXISTS (SELECT 1 FROM documents d WHERE d.item_id = i.id)";

/// Reads the items to copy while keeping any other server from copying them.
async fn lock_waiting_items(tx: &mut Transaction<'_, Postgres>) -> Result<Vec<PgRow>> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(COPY_LOCK)
        .execute(&mut **tx)
        .await?;
    let rows = sqlx::query(&format!("SELECT i.id, c.own_bytes {WAITING}"))
        .fetch_all(&mut **tx)
        .await?;
    Ok(rows)
}

async fn has_waiting_items(pool: &PgPool) -> Result<bool> {
    let waiting = sqlx::query_scalar(&format!("SELECT EXISTS (SELECT 1 {WAITING})"))
        .fetch_one(pool)
        .await?;
    Ok(waiting)
}

async fn copy_waiting_items(pool: &PgPool) -> Result<usize> {
    let mut tx = pool.begin().await?;
    let mut copied = 0;
    for row in lock_waiting_items(&mut tx).await? {
        copied += usize::from(copy_item(&mut tx, &row).await?);
    }
    tx.commit().await?;
    Ok(copied)
}

/// Copies every item that has no document yet. Each item is stored in parts
/// only if the parts rebuild to the same lines, and whole otherwise.
pub async fn copy_components_to_documents(pool: &PgPool) -> Result<usize> {
    if !has_waiting_items(pool).await? {
        return Ok(0);
    }
    let copied = copy_waiting_items(pool).await?;
    tracing::info!(copied, "copied items into documents");
    Ok(copied)
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_' || c == '-'
}

fn random_name_type(word: &str) -> Option<&str> {
    let (kind, id) = word.rsplit_once('_')?;
    let random = id.len() == 8 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (random && !kind.is_empty()).then_some(kind)
}

/// Module names are local to a rack. The sequence plays the main patch, so its
/// stored loops use the names of that patch.
#[derive(Clone, Copy, PartialEq, Eq)]
enum NameScope {
    MainPatch,
    OtherRack,
    Sequence,
}

fn scope_start(line: &str) -> Option<NameScope> {
    let starts = |prefixes: &[&str]| prefixes.iter().any(|p| line.starts_with(p));
    if starts(&["Voltaflora ", "Patch "]) {
        Some(NameScope::MainPatch)
    } else if starts(&["Alternate ", "Instrument ", "Pad ", "Kit bus "]) {
        Some(NameScope::OtherRack)
    } else {
        starts(&["Sketch "]).then_some(NameScope::Sequence)
    }
}

fn split_words(line: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let mut rest = line;
    while let Some(first) = rest.chars().next() {
        let same = is_word(first);
        let end = rest.find(|c| is_word(c) != same).unwrap_or(rest.len());
        let (word, tail) = rest.split_at(end);
        words.push(word);
        rest = tail;
    }
    words
}

/// Older text names modules `filter_1a2b3c4d`. The Studio renames them when it
/// opens a file: the type, then the type with the lowest free number.
pub fn readable_names(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let mut out = String::with_capacity(text.len());
    let mut main_names = HashMap::new();
    let mut scope = NameScope::MainPatch;
    let mut start = 0;
    while start < lines.len() {
        // Rows of the sequence start with the same words as racks do.
        let next = lines[start + 1..].iter().position(|l| {
            scope_start(l).is_some()
                && (scope != NameScope::Sequence || is_pad_rack(l) || l.starts_with("Kit bus "))
        });
        let end = next.map_or(lines.len(), |i| start + 1 + i);
        let section = &lines[start..end];
        let own_names;
        let names = if scope == NameScope::Sequence {
            &main_names
        } else {
            own_names = rack_names(section);
            &own_names
        };
        for line in section {
            out.push_str(&rename_line(line, names));
            out.push('\n');
        }
        if scope == NameScope::MainPatch {
            main_names.extend(names.clone());
        }
        scope = lines.get(end).and_then(|l| scope_start(l)).unwrap_or(scope);
        start = end;
    }
    out
}

fn is_pad_rack(line: &str) -> bool {
    line.starts_with("Pad ") && line.contains("\"name\"")
}

fn rack_names<'a>(lines: &[&'a str]) -> HashMap<&'a str, String> {
    let mut names: HashMap<&str, String> = HashMap::new();
    for line in lines {
        // Send ports were random too, and always belong to the bus they are listed with.
        let send: Vec<&str> = line.split_whitespace().collect();
        if let ["Send", bus, input, output] = send[..] {
            names.insert(input, format!("{bus}in"));
            names.insert(output, format!("{bus}out"));
        }
    }
    let added: Vec<&str> = lines
        .iter()
        .filter_map(|l| l.strip_prefix("Add "))
        .map(|rest| rest.split_whitespace().collect::<Vec<_>>())
        .filter_map(|w| match w[..] {
            [_, "as", name, ..] => Some(name),
            [slug, ..] => Some(slug),
            [] => None,
        })
        .collect();
    let mut taken: HashSet<String> = added
        .iter()
        .filter(|name| random_name_type(name).is_none())
        .map(|name| (*name).to_owned())
        .collect();
    for word in added {
        let Some(kind) = random_name_type(word) else {
            continue;
        };
        let mut name = kind.to_owned();
        let mut number = 2;
        while taken.contains(&name) {
            name = format!("{kind}{number}");
            number += 1;
        }
        taken.insert(name.clone());
        names.insert(word, name);
    }
    names
}

fn rename_line(line: &str, names: &HashMap<&str, String>) -> String {
    let words = split_words(line);
    if !words.iter().any(|w| names.contains_key(w)) {
        return line.to_owned();
    }
    if line.starts_with("Send ") {
        return line
            .split_whitespace()
            .take(2)
            .collect::<Vec<_>>()
            .join(" ");
    }
    let renamed: String = words
        .iter()
        .map(|w| names.get(w).map_or(*w, String::as_str))
        .collect();
    let added: Vec<&str> = renamed.split_whitespace().collect();
    match added[..] {
        ["Add", slug, "as", name, ref rest @ ..] if slug == name => {
            [&["Add", slug][..], rest].concat().join(" ")
        }
        _ => renamed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_names_become_readable_and_other_text_is_untouched() {
        let old = "Voltaflora project 1 \"Song_deadbeef x\"\n\nPatch \"A\"\nSend A sendin_0a1b2c3d sendout_4e5f6a7b\n\
             Add osc as osc_11112222\nAdd osc as osc_33334444\nAdd filter\nAdd filter as filter_55556666\n\
             Add chorus as chorus_77778888 in A\nSet osc_33334444.Tune to 7\n\
             Connect sendin_0a1b2c3d.Stereo to chorus_77778888.In\nRack locks [\"osc_11112222.Tune\"]\n\n\
             Alternate patch \"B\"\nAdd osc as osc_99990000\nSketch \"S\"\nPlay C4 at 1\nPad 1 {\"level\":1}\nStored loop\nAutomate osc_33334444.Tune Linear []\n\
             Kit \"K\"\nPad 1 {\"name\":\"Tone\"}\nAdd osc as osc_12341234\n";
        let new = readable_names(old);
        let body = new.split_once('\n').unwrap().1;
        assert_eq!(
            body,
            "\nPatch \"A\"\nSend A\nAdd osc\nAdd osc as osc2\nAdd filter\nAdd filter as filter2\n\
             Add chorus in A\nSet osc2.Tune to 7\nConnect Ain.Stereo to chorus.In\n\
             Rack locks [\"osc.Tune\"]\n\nAlternate patch \"B\"\nAdd osc\nSketch \"S\"\nPlay C4 at 1\nPad 1 {\"level\":1}\nStored loop\nAutomate osc2.Tune Linear []\n\
             Kit \"K\"\nPad 1 {\"name\":\"Tone\"}\nAdd osc\n"
        );
        assert_eq!(readable_names(&new), new);
        let plain = "Voltaflora patch 1 \"A\"\nAdd osc as my_osc\n";
        assert_eq!(readable_names(plain), plain);
    }
}
