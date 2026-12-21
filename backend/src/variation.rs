//! A variation of a patch has the same modules as its original and differs only
//! in its settings and connections. It is stored as the lines that changed.

use crate::agent_parser::{parse_literal, strip_ci_prefix};
use crate::agent_text::{ParamSchema, agent_registry};
use crate::document::{added_module, quoted, rename_references, sound_of};
use crate::error::{Error, Result};
use std::collections::HashMap;

/// Above this many line pairs, comparing every pair costs more than it saves.
const MAX_COMPARED_PAIRS: usize = 4_000_000;

/// Splits off the `From "slug"` line that names the patch this one came from.
pub fn take_original(body: &str) -> (String, Option<String>) {
    let mut slug = None;
    let mut out = String::new();
    for line in body.lines() {
        if let Some(name) = strip_ci_prefix(line.trim(), "From ") {
            slug = slug.or_else(|| parse_literal(name).ok());
            continue;
        }
        out.push_str(line);
        out.push('\n');
    }
    (out, slug)
}

pub fn with_original(body: &str, slug: &str) -> String {
    format!("From {}\n{body}", quoted(slug))
}

/// For each line of `a`, the matching line of `b`, keeping both in order.
fn common_lines(a: &[&str], b: &[&str]) -> Vec<Option<usize>> {
    let mut matched = vec![None; a.len()];
    let start = a.iter().zip(b).take_while(|(x, y)| x == y).count();
    let end = a[start..]
        .iter()
        .rev()
        .zip(b[start..].iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    for (i, slot) in matched.iter_mut().enumerate().take(start) {
        *slot = Some(i);
    }
    for k in 1..=end {
        matched[a.len() - k] = Some(b.len() - k);
    }
    let (mid_a, mid_b) = (&a[start..a.len() - end], &b[start..b.len() - end]);
    if mid_a.len().saturating_mul(mid_b.len()) > MAX_COMPARED_PAIRS {
        return matched;
    }
    let width = mid_b.len() + 1;
    let mut best = vec![0u32; (mid_a.len() + 1) * width];
    for i in (0..mid_a.len()).rev() {
        for j in (0..mid_b.len()).rev() {
            best[i * width + j] = if mid_a[i] == mid_b[j] {
                best[(i + 1) * width + j + 1] + 1
            } else {
                best[(i + 1) * width + j].max(best[i * width + j + 1])
            };
        }
    }
    let (mut i, mut j) = (0, 0);
    while i < mid_a.len() && j < mid_b.len() {
        if mid_a[i] == mid_b[j] {
            matched[start + i] = Some(start + j);
            i += 1;
            j += 1;
        } else if best[(i + 1) * width + j] >= best[i * width + j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    matched
}

/// The lines that turn `original` into `body`. `@4` starts a change at line 4 of
/// the original, `-` removes a line and `+` adds one.
pub fn delta(original: &str, body: &str) -> String {
    let a: Vec<&str> = original.lines().collect();
    let b: Vec<&str> = body.lines().collect();
    let matched = common_lines(&a, &b);
    let mut out = String::new();
    let (mut i, mut j) = (0, 0);
    while i < a.len() || j < b.len() {
        if i < a.len() && matched[i] == Some(j) {
            i += 1;
            j += 1;
            continue;
        }
        out.push_str(&format!("@{}\n", i + 1));
        while i < a.len() && matched[i].is_none() {
            out.push_str(&format!("-{}\n", a[i]));
            i += 1;
        }
        let next = matched.get(i).copied().flatten().unwrap_or(b.len());
        for line in &b[j..next] {
            out.push_str(&format!("+{line}\n"));
        }
        j = next;
    }
    out
}

/// Rebuilds the whole text of a variation.
pub fn apply(original: &str, delta: &str) -> Result<String> {
    let broken = || Error::Internal("a variation does not fit its original".into());
    let a: Vec<&str> = original.lines().collect();
    let mut out: Vec<&str> = Vec::new();
    let mut i = 0;
    for line in delta.lines() {
        if let Some(at) = line.strip_prefix('@') {
            let at: usize = at.parse().map_err(|_| broken())?;
            out.extend(a.get(i..at.saturating_sub(1)).ok_or_else(broken)?);
            i = at.saturating_sub(1);
        } else if let Some(removed) = line.strip_prefix('-') {
            if a.get(i) != Some(&removed) {
                return Err(broken());
            }
            i += 1;
        } else {
            out.push(line.strip_prefix('+').ok_or_else(broken)?);
        }
    }
    out.extend(a.get(i..).unwrap_or_default());
    Ok(out.iter().map(|line| format!("{line}\n")).collect())
}

fn modules_of(sound: &[String]) -> Vec<(String, String)> {
    sound
        .iter()
        .filter_map(|line| added_module(line))
        .map(|(kind, name, _)| (kind.to_owned(), name.to_owned()))
        .collect()
}

/// Whether two patches use the same modules, whatever their settings.
pub fn same_modules(a: &str, b: &str) -> bool {
    let kinds = |body: &str| {
        let mut kinds: Vec<String> = modules_of(&sound_of("patch", body))
            .into_iter()
            .map(|(kind, _)| kind)
            .collect();
        kinds.sort();
        kinds
    };
    kinds(a) == kinds(b)
}

/// Names in `b` mapped to the names of the same modules in `a`.
fn paired_names(a: &[String], b: &[String]) -> HashMap<String, String> {
    let mut left = modules_of(a);
    let mut renamed = Vec::new();
    for module in modules_of(b) {
        match left.iter().position(|m| *m == module) {
            Some(i) => {
                left.remove(i);
            }
            None => renamed.push(module),
        }
    }
    let mut pairs = HashMap::new();
    for (kind, name) in renamed {
        if let Some(i) = left.iter().position(|(k, _)| *k == kind) {
            pairs.insert(name, left.remove(i).1);
        }
    }
    pairs
}

fn short_number(n: f64) -> String {
    let size = if n == 0.0 {
        0.0
    } else {
        n.abs().log10().floor()
    };
    let scale = 10f64.powi((2.0 - size).clamp(0.0, 6.0) as i32);
    format!("{}", (n * scale).round() / scale)
}

fn readable_number(n: f64, control: Option<&ParamSchema>) -> String {
    let registry = agent_registry();
    let unit = control.map_or("", |c| c.unit.as_str());
    if let Some(choices) = registry.choices.get(unit) {
        return choices
            .get(n.max(0.0) as usize)
            .map_or_else(|| short_number(n), Clone::clone);
    }
    if unit == "%" {
        return format!("{}%", short_number(n * 100.0));
    }
    if registry.typed_units.iter().any(|u| u == unit) {
        return format!("{} {unit}", short_number(n));
    }
    short_number(n)
}

fn readable_value(value: &str, control: Option<&ParamSchema>) -> String {
    let value = value.trim();
    if let Some(Ok(position)) = value.strip_suffix(" normalized").map(str::parse::<f64>) {
        return format!("{}% of its range", short_number(position * 100.0));
    }
    value
        .parse()
        .map_or_else(|_| value.to_owned(), |n| readable_number(n, control))
}

/// One thing a line sets.
struct Setting {
    name: String,
    value: String,
    /// The value when no line sets it.
    unset: String,
}

/// `kinds` gives the module type behind each name.
fn setting(line: &str, kinds: &HashMap<String, String>) -> Option<Setting> {
    let plain = |name: String, value: &str| Setting {
        name,
        value: readable_value(value, None),
        unset: "default".into(),
    };
    if let Some(rest) = strip_ci_prefix(line, "Set ") {
        let (target, value) = rest.split_once(" to ")?;
        let (module, control) = target.split_once('.')?;
        let schema = kinds
            .get(module)
            .and_then(|kind| agent_registry().modules.get(kind))
            .and_then(|m| m.params.get(control));
        return Some(Setting {
            name: format!("{module} {control}"),
            value: readable_value(value, schema),
            unset: schema.map_or("default".into(), |s| readable_number(s.default, schema)),
        });
    }
    if let Some(rest) = strip_ci_prefix(line, "Voice ") {
        let (name, value) = rest.split_once(' ')?;
        return Some(plain(format!("Voice {name}"), value));
    }
    for name in ["Voices", "Unison"] {
        if let Some(value) = strip_ci_prefix(line, &format!("{name} ")) {
            return Some(plain(name.to_owned(), value));
        }
    }
    let (route, amount) = strip_ci_prefix(line, "Map ")?.split_once(" by ")?;
    let (source, target) = route.split_once(" to ")?;
    let amount = amount.split_once(" with ").map_or(amount, |(n, _)| n);
    let (amount, via) = amount.split_once(" via ").unwrap_or((amount, ""));
    let mut value = readable_value(amount, None);
    if !via.is_empty() {
        value.push_str(&format!(" through {via}"));
    }
    Some(Setting {
        name: format!("{source} modulating {target}"),
        value,
        unset: "off".into(),
    })
}

fn describe_cable(line: &str, added: bool) -> Option<String> {
    let (from, to) = strip_ci_prefix(line, "Connect ")?.split_once(" to ")?;
    Some(if added {
        format!("Connected {from} to {to}")
    } else {
        format!("Disconnected {from} from {to}")
    })
}

/// How `b` differs from `a`, one short sentence for each change.
pub fn describe_changes(a: &str, b: &str) -> Vec<String> {
    let a = sound_of("patch", a);
    let b = sound_of("patch", b);
    let names = paired_names(&a, &b);
    let kinds: HashMap<String, String> = modules_of(&a).into_iter().map(|(k, n)| (n, k)).collect();
    let b: Vec<String> = b
        .iter()
        .filter(|line| added_module(line).is_none())
        .map(|line| rename_references(line, |name| names.get(name).cloned()))
        .collect();
    let mut added: Vec<&String> = b.iter().filter(|l| !a.contains(l)).collect();
    let mut out = Vec::new();
    let mut other = false;
    for line in &a {
        if added_module(line).is_some() || b.contains(line) {
            continue;
        }
        let Some(before) = setting(line, &kinds) else {
            let words = describe_cable(line, false);
            other |= words.is_none();
            out.extend(words);
            continue;
        };
        let same = |l: &&String| setting(l, &kinds).is_some_and(|s| s.name == before.name);
        let after = match added.iter().position(same) {
            Some(i) => setting(added.remove(i), &kinds).map_or(before.unset, |s| s.value),
            None => before.unset,
        };
        if before.value == after {
            other = true;
        } else {
            out.push(format!("{}: {} → {after}", before.name, before.value));
        }
    }
    for line in added {
        let words = match setting(line, &kinds) {
            Some(s) => {
                (s.unset != s.value).then(|| format!("{}: {} → {}", s.name, s.unset, s.value))
            }
            None => describe_cable(line, true),
        };
        other |= words.is_none();
        out.extend(words);
    }
    if other {
        out.push("Small changes to other settings".into());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const WARM: &str = "Voices 4\nAdd osc\nSet osc.Wave to Saw\nAdd filter\nSet filter.Cutoff to 900 Hz\n\nConnect note.Pitch to osc.Pitch\nConnect osc.Out to filter.In\nConnect filter.Out to instrument\nMap note.Velocity to filter.Cutoff by 0.3\n";

    #[test]
    fn a_delta_rebuilds_the_exact_text() {
        let bright = WARM.replace("900 Hz", "4 kHz").replace("Voices 4\n", "");
        let change = delta(WARM, &bright);
        assert_eq!(
            change,
            "@1\n-Voices 4\n@5\n-Set filter.Cutoff to 900 Hz\n+Set filter.Cutoff to 4 kHz\n"
        );
        assert_eq!(delta(WARM, WARM), "");
        let texts = [
            WARM,
            &bright,
            "",
            "\n",
            "-x\n+y\n@3\n",
            "Add osc\n\n\nAdd osc\n",
        ];
        for from in texts {
            for to in texts {
                assert_eq!(apply(from, &delta(from, to)).unwrap(), to);
            }
        }
        assert!(apply("Something else\n", &change).is_err());
    }

    #[test]
    fn only_settings_and_connections_make_a_variation() {
        assert!(same_modules(WARM, &WARM.replace("900 Hz", "4 kHz")));
        assert!(same_modules(
            WARM,
            &WARM.replace("Add osc\n", "Add osc as lead\n")
        ));
        assert!(!same_modules(WARM, &format!("{WARM}Add vca\n")));
        assert!(!same_modules(
            WARM,
            &WARM.replace("Add filter", "Add ladder")
        ));
        // The mixer is not part of the instrument.
        assert!(same_modules(
            WARM,
            &format!("Send A\nAdd reverb in A\n{WARM}")
        ));
    }

    #[test]
    fn changes_are_described_in_words() {
        let next = WARM
            .replace("900 Hz", "4 kHz")
            .replace("Voices 4\n", "Unison 2\n")
            .replace("Connect osc.Out to filter.In\n", "")
            .replace("Connect filter.Out", "Connect osc.Out")
            .replace("by 0.3", "by 0.5");
        assert_eq!(
            describe_changes(WARM, &next),
            [
                "Voices: 4 → default",
                "filter Cutoff: 900 Hz → 4 kHz",
                "Disconnected osc.Out from filter.In",
                "Disconnected filter.Out from instrument",
                "note.Velocity modulating filter.Cutoff: 0.3 → 0.5",
                "Unison: default → 2",
                "Connected osc.Out to instrument",
            ]
        );
        let renamed = WARM
            .replace("Add osc\n", "Add osc as lead\n")
            .replace("osc.", "lead.");
        assert!(describe_changes(WARM, &renamed).is_empty());

        let exact = "Add filter\nSet filter.Cutoff to 1199.99999\n";
        let knobs = "Add filter\nSet filter.Res to 0.254\nSet filter.Drive to 0.351 normalized\n";
        assert_eq!(
            describe_changes(exact, knobs),
            [
                "filter Cutoff: 1200 Hz → 730 Hz",
                "filter Res: 59% → 25.4%",
                "filter Drive: 0% → 35.1% of its range",
            ]
        );
    }

    #[test]
    fn the_original_is_named_on_its_own_line() {
        let text = with_original(WARM, "warm-bass");
        assert!(text.starts_with("From \"warm-bass\"\n"));
        assert_eq!(
            take_original(&text),
            (WARM.to_owned(), Some("warm-bass".into()))
        );
        assert_eq!(take_original(WARM), (WARM.to_owned(), None));
    }
}
