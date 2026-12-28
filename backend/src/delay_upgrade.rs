//! Rewrites `syncdelay` and `echo`, the two modules that `delay` replaced.
//!
//! The API does this once for stored items when it starts. The Studio applies
//! the same rules to files it opens, in `delayUpgrade.ts`.

use crate::document::{NameScope, rack_sections, split_words};
use crate::error::Result;
use crate::store_documents::{Document, load_document, save_document};
use crate::store_variations::lock_families;
use sqlx::{PgPool, Postgres, Row, Transaction, postgres::PgRow};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

/// How the settings of an old module map onto `delay`.
struct Rules {
    kind: &'static str,
    ports: &'static [(&'static str, &'static str)],
    /// Offset and factor that turn an old control position into a new one.
    scales: &'static [(&'static str, f64, f64)],
    options: &'static [&'static str],
    /// Used unless a stereo cable already selects the same thing.
    mono_options: &'static [&'static str],
    /// Old defaults that differ from those of `delay`.
    defaults: &'static [(&'static str, &'static str)],
}

const RULES: [Rules; 2] = [
    Rules {
        kind: "syncdelay",
        ports: &[
            ("Left", "Division"),
            ("Right", "DivisionR"),
            ("Out", "Pair"),
        ],
        scales: &[("Feedback", 0.0, 0.94)],
        options: &["sync true"],
        mono_options: &["mode \"Split\""],
        defaults: &[("Feedback", "0.4"), ("Mix", "0.32")],
    },
    Rules {
        kind: "echo",
        ports: &[("Wet", "Pair")],
        scales: &[
            ("Feedback", 0.0, 0.94),
            ("Time", 10.0 / 890.0, 930.0 / 890.0),
            // ln(18000 / 150) / ln(20000 / 150)
            ("Tone", 0.0, 0.978_466_442_456_731_4),
        ],
        options: &["mode \"Linked\""],
        mono_options: &[],
        defaults: &[
            ("Time", "300"),
            ("Feedback", "0.35"),
            ("Cross", "1"),
            ("Tone", "7200"),
            ("Mix", "1"),
        ],
    },
];

const LONGEST_TIME: f64 = 900.0;

#[derive(Clone)]
struct Renamed {
    name: String,
    rules: &'static Rules,
}

type Names = HashMap<String, Renamed>;

fn added(line: &str) -> Option<(&str, &str, &str)> {
    let rest = line.strip_prefix("Add ")?;
    let (kind, tail) = rest.split_once(' ').unwrap_or((rest, ""));
    match tail.strip_prefix("as ") {
        Some(tail) => {
            let (name, bus) = tail.split_once(' ').unwrap_or((tail, ""));
            Some((kind, name, bus))
        }
        None => Some((kind, kind, tail)),
    }
}

fn names_in(lines: &[&str]) -> Names {
    let all: Vec<_> = lines.iter().filter_map(|l| added(l)).collect();
    let mut taken: HashSet<String> = all.iter().map(|(_, name, _)| (*name).to_owned()).collect();
    let mut names = Names::new();
    for (kind, name, _) in all {
        let Some(rules) = RULES.iter().find(|r| r.kind == kind) else {
            continue;
        };
        let automatic = name
            .strip_prefix(kind)
            .is_some_and(|number| number.bytes().all(|b| b.is_ascii_digit()));
        let mut new_name = name.to_owned();
        if automatic {
            new_name = "delay".to_owned();
            let mut number = 2;
            while taken.contains(&new_name) {
                new_name = format!("delay{number}");
                number += 1;
            }
            taken.insert(new_name.clone());
        }
        names.insert(
            name.to_owned(),
            Renamed {
                name: new_name,
                rules,
            },
        );
    }
    names
}

fn scaled(rules: &Rules, control: &str, position: f64) -> f64 {
    rules
        .scales
        .iter()
        .find(|(name, ..)| *name == control)
        .map_or(position, |(_, offset, factor)| offset + factor * position)
}

fn new_port<'a>(rules: &Rules, port: &'a str) -> &'a str {
    rules
        .ports
        .iter()
        .find(|(old, _)| *old == port)
        .map_or(port, |(_, new)| *new)
}

/// The module and control that a path such as `syncdelay.Left` names.
fn control<'a>(path: &'a str, names: &'a Names) -> Option<(&'a Renamed, &'a str)> {
    let (module, control) = path.split_once('.')?;
    let renamed = names.get(module)?;
    let rules = renamed.rules;
    rules
        .scales
        .iter()
        .any(|(name, ..)| *name == control)
        .then_some((renamed, control))
}

/// Saved settings are listed by module, then by control.
fn rename_snapshots(data: &str, names: &Names) -> Option<serde_json::Value> {
    let mut snapshots: Vec<serde_json::Map<String, serde_json::Value>> =
        serde_json::from_str(data).ok()?;
    for snapshot in &mut snapshots {
        *snapshot = std::mem::take(snapshot)
            .into_iter()
            .map(|(module, controls)| match (names.get(&module), controls) {
                (Some(renamed), serde_json::Value::Object(controls)) => {
                    let controls = controls
                        .into_iter()
                        .map(|(control, value)| {
                            let value = value.as_f64().map_or(value, |position| {
                                scaled(renamed.rules, &control, position).into()
                            });
                            (new_port(renamed.rules, &control).to_owned(), value)
                        })
                        .collect();
                    (renamed.name.clone(), serde_json::Value::Object(controls))
                }
                (_, controls) => (module, controls),
            })
            .collect();
    }
    serde_json::to_value(snapshots).ok()
}

fn rescale_set(rest: &str, names: &Names) -> Option<String> {
    let (path, value) = rest.split_once(" to ")?;
    let (renamed, control) = control(path, names)?;
    if let Some(position) = value.strip_suffix(" normalized") {
        let position = scaled(renamed.rules, control, position.trim().parse().ok()?);
        return Some(format!("Set {path} to {} normalized", position.min(1.0)));
    }
    let ms: f64 = value.trim_end_matches("ms").trim().parse().ok()?;
    let too_long = control == "Time" && ms > LONGEST_TIME;
    too_long.then(|| format!("Set {path} to {LONGEST_TIME}"))
}

fn rescale_map(line: &str, names: &Names) -> Option<String> {
    let mut words: Vec<&str> = line.split(' ').collect();
    let (renamed, control) = control(words.get(3)?, names)?;
    let depth: f64 = words.get(5)?.parse().ok()?;
    let factor = scaled(renamed.rules, control, 1.0) - scaled(renamed.rules, control, 0.0);
    let depth = (depth * factor).to_string();
    words[5] = &depth;
    Some(words.join(" "))
}

fn rescale_lane(line: &str, names: &Names) -> Option<String> {
    let rest = line.strip_prefix("Automate ")?;
    let path = rest.strip_prefix("scratch ").unwrap_or(rest);
    let (renamed, control) = control(path.split(' ').next()?, names)?;
    let data_at = line.find(['[', '{'])?;
    let mut data: serde_json::Value = serde_json::from_str(&line[data_at..]).ok()?;
    let points = if data.is_array() {
        &mut data
    } else {
        data.get_mut("points")?
    };
    for point in points.as_array_mut()? {
        let value = point.get_mut(1)?;
        *value = scaled(renamed.rules, control, value.as_f64()?).into();
    }
    Some(format!("{}{data}", &line[..data_at]))
}

/// Changes the values in a line whose control has a different range now.
fn rescale(line: &str, names: &Names) -> Option<String> {
    match line.split(' ').next()? {
        "Set" => rescale_set(line.strip_prefix("Set ")?, names),
        "Map" => rescale_map(line, names),
        "Automate" => rescale_lane(line, names),
        "Rack" => {
            let snapshots = rename_snapshots(line.strip_prefix("Rack variations ")?, names)?;
            Some(format!("Rack variations {snapshots}"))
        }
        _ => None,
    }
}

/// Renames modules and sockets wherever a line names them as `module.socket`.
fn rename(line: &str, names: &Names) -> String {
    let words = split_words(line);
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < words.len() {
        let path = names
            .get(words[i])
            .filter(|_| words.get(i + 1) == Some(&"."))
            .zip(words.get(i + 2));
        let Some((renamed, port)) = path else {
            out.push_str(words[i]);
            i += 1;
            continue;
        };
        out.push_str(&format!(
            "{}.{}",
            renamed.name,
            new_port(renamed.rules, port)
        ));
        i += 3;
    }
    out
}

fn upgrade_line(line: &str, names: &Names) -> String {
    if let Some((kind, name, bus)) = added(line) {
        let Some(renamed) = names.get(name).filter(|r| r.rules.kind == kind) else {
            return line.to_owned();
        };
        let alias = if renamed.name == "delay" {
            String::new()
        } else {
            format!(" as {}", renamed.name)
        };
        let bus = if bus.is_empty() {
            String::new()
        } else {
            format!(" {bus}")
        };
        return format!("Add delay{alias}{bus}");
    }
    rename(
        &rescale(line, names).unwrap_or_else(|| line.to_owned()),
        names,
    )
}

/// The settings that make each new module sound like the one it replaces.
fn added_settings(lines: &[&str], names: &Names) -> Vec<String> {
    let mut out = Vec::new();
    for (_, old_name, _) in lines.iter().filter_map(|l| added(l)) {
        let Some(Renamed { name, rules }) = names.get(old_name) else {
            continue;
        };
        let input = format!(" to {old_name}.In");
        // These socket names always carry stereo.
        let stereo = lines
            .iter()
            .filter_map(|l| l.strip_prefix("Connect ")?.strip_suffix(&input))
            .any(|from| from.ends_with(".Stereo") || from.ends_with(".Pair"));
        let mono_options = if stereo { &[][..] } else { rules.mono_options };
        let options = rules.options.iter().chain(mono_options);
        out.extend(options.map(|o| format!("Configure {name}.{o}")));
        for (control, value) in rules.defaults {
            let set = format!("Set {old_name}.{control} to ");
            if !lines.iter().any(|l| l.starts_with(&set)) {
                out.push(format!("Set {name}.{control} to {value}"));
            }
        }
    }
    out
}

/// Rewrites agent text. Text without the old modules comes back unchanged.
pub fn upgrade_delays(text: &str) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let rig_start = lines
        .iter()
        .position(|l| crate::rig_parser::is_rig_header(l.trim()))
        .unwrap_or(lines.len());
    let (head, tail) = lines.split_at(rig_start);
    let is_old = |l: &&str| added(l).is_some_and(|(kind, ..)| RULES.iter().any(|r| r.kind == kind));
    if !head.iter().any(is_old) {
        return text.to_owned();
    }
    let mut out = Vec::with_capacity(lines.len() + 8);
    let mut main_names = Names::new();
    for (scope, section) in rack_sections(head) {
        if scope == NameScope::Sequence {
            out.extend(section.iter().map(|l| upgrade_line(l, &main_names)));
            continue;
        }
        let names = names_in(section);
        let last_add = section.iter().rposition(|l| l.starts_with("Add "));
        for (i, line) in section.iter().enumerate() {
            out.push(upgrade_line(line, &names));
            if Some(i) == last_add {
                out.extend(added_settings(section, &names));
            }
        }
        if scope == NameScope::MainPatch {
            main_names.extend(names);
        }
    }
    out.extend(tail.iter().map(|l| (*l).to_owned()));
    out.iter().map(|line| format!("{line}\n")).collect()
}

struct Waiting {
    id: Uuid,
    owner: Option<String>,
    original: Option<String>,
}

const OLD_ITEMS: &str = "FROM documents d
     JOIN catalog_items i ON i.id = d.item_id
     LEFT JOIN documents o ON o.id = d.original_id
     LEFT JOIN catalog_items oi ON oi.id = o.item_id
     WHERE d.module_slugs && ARRAY['syncdelay', 'echo']";

async fn has_old_items(pool: &PgPool) -> Result<bool> {
    let found = sqlx::query_scalar(&format!("SELECT EXISTS (SELECT 1 {OLD_ITEMS})"))
        .fetch_one(pool)
        .await?;
    Ok(found)
}

/// Lists originals first, so that their variations can be stored against them.
async fn old_items(tx: &mut Transaction<'_, Postgres>) -> Result<Vec<Waiting>> {
    let rows = sqlx::query(&format!(
        "SELECT i.id, i.owner_sub, oi.slug AS original {OLD_ITEMS}
         ORDER BY d.original_id IS NOT NULL, d.kind_code = 0, i.created_at, i.id"
    ))
    .fetch_all(&mut **tx)
    .await?;
    let waiting = |row: &PgRow| Waiting {
        id: row.get("id"),
        owner: row.get("owner_sub"),
        original: row.get("original"),
    };
    Ok(rows.iter().map(waiting).collect())
}

/// The new document of an item, or `None` when its new text would not read back.
async fn upgraded(pool: &PgPool, item: &Waiting) -> Result<Option<Document>> {
    let stored = load_document(pool, item.id, item.owner.as_deref()).await?;
    match Document::checked(&upgrade_delays(&stored.doc.text())) {
        Ok(mut doc) => {
            doc.from.clone_from(&item.original);
            Ok(Some(doc))
        }
        Err(err) => {
            tracing::error!(item = %item.id, %err, "old delay could not be converted");
            Ok(None)
        }
    }
}

async fn upgrade_items(pool: &PgPool) -> Result<usize> {
    let mut tx = pool.begin().await?;
    lock_families(&mut tx).await?;
    let mut ready = Vec::new();
    // Saving an original rewrites its variations, so every text is read first.
    for item in old_items(&mut tx).await? {
        if let Some(doc) = upgraded(pool, &item).await? {
            ready.push((item, doc));
        }
    }
    for (item, doc) in &ready {
        save_document(&mut tx, item.id, doc, item.owner.as_deref()).await?;
    }
    tx.commit().await?;
    Ok(ready.len())
}

/// Rewrites every stored item that still uses an old module. An item that cannot
/// be rewritten stays as it is, and the Studio converts it on opening.
pub async fn upgrade_stored_delays(pool: &PgPool) -> Result<usize> {
    if !has_old_items(pool).await? {
        return Ok(0);
    }
    let count = upgrade_items(pool).await?;
    tracing::info!(count, "converted old delays");
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_shared_cases_convert_as_the_studio_converts_them() {
        let old = include_str!("../schema/delay_upgrade.before.txt");
        let new = include_str!("../schema/delay_upgrade.after.txt");
        assert_eq!(upgrade_delays(old), new);
        assert_eq!(upgrade_delays(new), new);
        Document::checked(new).unwrap();
    }

    #[test]
    fn upgrade_delays_stops_before_rig_sections() {
        let legacy_with_rig = "\
Voltaflora project 1 \"Legacy Rig\"
Patch \"Main\"
Add osc
Add echo
Connect osc.Out to echo.In
Connect echo.Out to instrument

Sketch \"Verse\"
Tempo 120
Bars 1
Meter 4/4
Play C4 at 0 for 4

Bench patch \"alt\"
Add osc
Connect osc.Out to instrument

State \"drop\" {\"set\":{\"echo.Mix\":0.5}}
";
        let upgraded = upgrade_delays(legacy_with_rig);
        assert!(upgraded.contains("Add delay\n"), "{upgraded}");
        assert!(!upgraded.contains("Add echo"), "{upgraded}");
        assert!(upgraded.contains("Bench patch \"alt\""));
        assert!(upgraded.contains("State \"drop\" {\"set\":{\"echo.Mix\":0.5}}"));
        Document::checked(&upgraded).expect("upgraded legacy project with rig is valid");

        let legacy_with_bench_echo = "\
Voltaflora project 1 \"Legacy Bench Echo\"
Patch \"Main\"
Add osc
Add echo
Connect osc.Out to echo.In
Connect echo.Out to instrument

Sketch \"Verse\"
Tempo 120
Bars 1
Meter 4/4
Play C4 at 0 for 4

Bench patch \"untouched_bench\"
Add echo
Connect echo.Out to instrument
";
        let upgraded_bench = upgrade_delays(legacy_with_bench_echo);
        assert!(upgraded_bench.contains("Add delay\n"), "{upgraded_bench}");
        assert!(
            upgraded_bench.contains(
                "Bench patch \"untouched_bench\"\nAdd echo\nConnect echo.Out to instrument\n"
            ),
            "{upgraded_bench}"
        );
    }
}
