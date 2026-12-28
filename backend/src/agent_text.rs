use crate::models::{ModuleBadge, SampleBankBadge};
use crate::module_flags::module_capabilities;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

const AGENT_REGISTRY_JSON: &str = include_str!("../schema/agent_registry.json");

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParamSchema {
    pub min: f64,
    pub max: f64,
    pub default: f64,
    pub unit: String,
    pub integer: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModuleSchema {
    pub name: String,
    pub family: String,
    pub builtin: bool,
    pub inputs: BTreeMap<String, Vec<String>>,
    pub outputs: BTreeMap<String, String>,
    pub params: BTreeMap<String, ParamSchema>,
    pub can_bypass: bool,
    pub has_seq: bool,
}

#[derive(Debug, Deserialize)]
pub struct SampleBankSchema {
    pub name: String,
    pub group: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentRegistry {
    pub modules: BTreeMap<String, ModuleSchema>,
    pub choices: BTreeMap<String, Vec<String>>,
    pub typed_units: Vec<String>,
    pub node_options: Vec<String>,
    pub rates: Vec<String>,
    pub swing_feels: Vec<String>,
    pub drum_sounds: Vec<String>,
    pub drum_grids: Vec<String>,
    pub phrase_steps: Vec<String>,
    pub scales: Vec<String>,
    pub sample_banks: BTreeMap<String, SampleBankSchema>,
}

pub fn agent_registry() -> &'static AgentRegistry {
    static REGISTRY: OnceLock<AgentRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        serde_json::from_str(AGENT_REGISTRY_JSON).expect("valid embedded agent_registry.json")
    })
}

const BUILTIN_MODULES: &[&str] = &[
    "out", "instout", "fxin", "fxout", "strips", "summer", "sendin", "sendout", "kit",
];

pub fn kind_code(kind: &str) -> Option<i16> {
    match kind {
        "project" => Some(0),
        "patch" => Some(1),
        "kit" => Some(2),
        "sketch" => Some(3),
        "notes" => Some(4),
        "drums" => Some(5),
        "fx" => Some(6),
        _ => None,
    }
}

pub fn kind_name(code: i16) -> &'static str {
    match code {
        0 => "project",
        1 => "patch",
        2 => "kit",
        3 => "sketch",
        4 => "notes",
        5 => "drums",
        6 => "fx",
        _ => "patch",
    }
}

fn title_case_slug(slug: &str) -> String {
    slug.split(['-', '_'])
        .filter(|s| !s.is_empty())
        .map(|word| {
            let mut chars = word.chars();
            match chars.next() {
                Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn module_badge(slug: &str) -> ModuleBadge {
    let capabilities = module_capabilities(slug);
    if let Some(schema) = agent_registry().modules.get(slug) {
        return ModuleBadge {
            slug: slug.to_owned(),
            name: schema.name.clone(),
            family: schema.family.clone(),
            capabilities,
        };
    }
    ModuleBadge {
        slug: slug.to_owned(),
        name: title_case_slug(slug),
        family: "Modules".to_owned(),
        capabilities,
    }
}

pub fn bank_badge(slug: &str) -> SampleBankBadge {
    if let Some(bank) = agent_registry().sample_banks.get(slug) {
        return SampleBankBadge {
            slug: slug.to_owned(),
            name: bank.name.clone(),
            group: bank.group.clone(),
        };
    }
    SampleBankBadge {
        slug: slug.to_owned(),
        name: title_case_slug(slug),
        group: "Samples".to_owned(),
    }
}

/// What the catalog shows and filters by, counted from the text.
#[derive(Debug, Default)]
pub struct TextMetrics {
    pub modules: BTreeSet<String>,
    pub banks: BTreeSet<String>,
    pub instrument_count: i16,
    pub voice_count: i16,
    pub module_count: i16,
    pub wire_count: i16,
    pub mod_count: i16,
    pub pad_count: i16,
    pub bars: i16,
    pub bpm_x100: i32,
    pub meter_packed: i16,
    pub note_count: i32,
}

impl TextMetrics {
    pub fn measure(kind: &str, text: &str) -> Self {
        let mut metrics = Self::default();
        for line in text.lines() {
            let trimmed = line.trim();
            if kind == "project" && crate::rig_parser::is_rig_header(trimmed) {
                break;
            }
            parse_line_into_metrics(trimmed, &mut metrics);
        }
        if matches!(kind, "project" | "patch") {
            metrics.instrument_count = metrics.instrument_count.max(1);
            metrics.voice_count = metrics.voice_count.max(1);
        }
        metrics
    }
}

fn parse_meter(rest: &str) -> i16 {
    let mut parts = rest.trim().split('/');
    let num = parts.next().and_then(|s| s.parse::<u8>().ok()).unwrap_or(4);
    let den = parts.next().and_then(|s| s.parse::<u8>().ok()).unwrap_or(4);
    i16::from_be_bytes([num, den])
}

fn parse_rack_line(cmd: &str, rest: &str, m: &mut TextMetrics) {
    match cmd {
        "Add" => {
            if let Some(slug) = rest.split_whitespace().next() {
                let clean = slug.to_ascii_lowercase();
                if !BUILTIN_MODULES.contains(&clean.as_str()) {
                    m.modules.insert(clean);
                    m.module_count = m.module_count.saturating_add(1);
                }
            }
        }
        "Connect" => m.wire_count = m.wire_count.saturating_add(1),
        "Map" => m.mod_count = m.mod_count.saturating_add(1),
        "Pad" => m.pad_count = m.pad_count.saturating_add(1),
        "Sample" => {
            if let Some(slug) = rest.split_whitespace().next() {
                let clean = slug.trim_matches('"').to_ascii_lowercase();
                if !clean.is_empty() && !clean.starts_with("data:") {
                    m.banks.insert(clean);
                }
            }
        }
        _ => {}
    }
}

fn parse_music_line(cmd: &str, rest: &str, m: &mut TextMetrics) {
    match cmd {
        "Voices" => {
            if let Ok(v) = rest.trim().parse::<i16>() {
                m.voice_count = m.voice_count.max(v);
            }
        }
        "Instruments" => {
            if let Ok(v) = rest.trim().parse::<i16>() {
                m.instrument_count = m.instrument_count.max(v);
            }
        }
        "Tempo" => {
            if let Ok(bpm) = rest.trim().parse::<f64>() {
                m.bpm_x100 = (bpm * 100.0).round() as i32;
            }
        }
        "Bars" => {
            if let Ok(b) = rest.trim().parse::<i16>() {
                m.bars = b;
            }
        }
        "Meter" => m.meter_packed = parse_meter(rest),
        "Note" => m.note_count = m.note_count.saturating_add(1),
        _ => {}
    }
}

fn parse_line_into_metrics(line: &str, m: &mut TextMetrics) {
    let Some((cmd, rest)) = line.split_once(' ') else {
        return;
    };
    parse_rack_line(cmd, rest, m);
    parse_music_line(cmd, rest, m);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_metrics_stop_at_rig_boundary() {
        let body = "\
Master volume 0.7
Active bank A

Patch \"Main\"
Voices 4
Add osc
Connect osc.Out to instrument

Sketch \"Main Seq\"
Tempo 120
Bars 4
Meter 4/4
Pad 1 plays kick on 1/16
Hit 1 at 0

Bench drums \"fill\"
Bars 1
Meter 3/4
Pad 1 plays snare on 1/16
Pad 2 plays hat on 1/16
Hit 1 at 0

Bench sketch \"fast_bridge\"
Tempo 150
Bars 2
Meter 7/8
Play C4 at 0 for 4

Bench kit \"alt_kit\"
Pad 1 {\"name\":\"Sub\"}
Voices 8
Add osc
Connect osc.Out to instrument
Kit bus \"Glue\"
Voices 1
Add reverb
Connect kit.Pair to reverb.In
Connect reverb.Out to instrument

State \"drop\" {\"tempo\":150}
";
        let m = TextMetrics::measure("project", body);
        assert_eq!(m.bars, 4);
        assert_eq!(m.bpm_x100, 12000);
        assert_eq!(m.meter_packed, i16::from_be_bytes([4, 4]));
        assert_eq!(m.pad_count, 1);
        assert_eq!(m.voice_count, 4);
    }
}
