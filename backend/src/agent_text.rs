use crate::error::{Error, Result};
use crate::models::{ComponentBundle, ComponentRecord, ModuleBadge, SampleBankBadge};
use crate::module_flags::module_capabilities;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{Read, Write};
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

pub fn gzip_text(text: &str) -> Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(text.as_bytes())
        .map_err(|e| Error::Internal(format!("gzip encode failed: {e}")))?;
    encoder
        .finish()
        .map_err(|e| Error::Internal(format!("gzip finish failed: {e}")))
}

const MAX_GZIP_BYTES: usize = 262_144;
const MAX_RAW_TEXT_BYTES: usize = 1_048_576;
const MAX_COMPONENTS_PER_BUNDLE: usize = 64;

const VALID_ROLES: &[&str] = &[
    "inst_a",
    "inst_b",
    "send_fx",
    "kit",
    "sketch",
    "kit_pad",
    "kit_bus",
    "notes_track",
    "drums_track",
];

const BUILTIN_MODULES: &[&str] = &[
    "out", "instout", "fxin", "fxout", "strips", "summer", "sendin", "sendout", "kit",
];

pub fn role_index(role: &str) -> usize {
    VALID_ROLES.iter().position(|r| *r == role).unwrap_or(255)
}

pub fn encode_base64url(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn decode_base64url(input: &str) -> Result<Vec<u8>> {
    URL_SAFE_NO_PAD
        .decode(input.trim())
        .map_err(|_| Error::BadRequest("invalid base64url payload".into()))
}

pub fn parse_sha256_hex(hex_str: &str) -> Result<Vec<u8>> {
    if hex_str.len() != 64 {
        return Err(Error::BadRequest("invalid sha256 hex digest".into()));
    }
    hex::decode(hex_str).map_err(|_| Error::BadRequest("invalid sha256 hex digest".into()))
}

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

#[derive(Debug, Clone)]
pub struct InspectedComponent {
    pub sha256: Vec<u8>,
    pub sha256_hex: String,
    pub kind_code: i16,
    pub own_bytes: Vec<u8>,
    pub raw_size: i32,
    pub module_slugs: Vec<String>,
    pub bank_slugs: Vec<String>,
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
    pub refs: Vec<(String, i16, Vec<u8>)>,
}

#[derive(Debug, Clone)]
pub struct InspectedBundle {
    pub root_sha256: Vec<u8>,
    pub root_kind_code: i16,
    pub components: Vec<InspectedComponent>,
}

pub fn gunzip_bounded(gz_bytes: &[u8]) -> Result<String> {
    if gz_bytes.is_empty() || gz_bytes.len() > MAX_GZIP_BYTES {
        return Err(Error::BadRequest("invalid gzipped payload size".into()));
    }
    let decoder = GzDecoder::new(gz_bytes);
    let mut raw = Vec::new();
    decoder
        .take((MAX_RAW_TEXT_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .map_err(|_| Error::BadRequest("invalid gzip stream in component payload".into()))?;
    if raw.is_empty() || raw.len() > MAX_RAW_TEXT_BYTES {
        return Err(Error::BadRequest(
            "decompressed agent text exceeds limit".into(),
        ));
    }
    String::from_utf8(raw).map_err(|_| Error::BadRequest("agent text must be valid UTF-8".into()))
}

#[derive(Default)]
struct TextMetrics {
    modules: BTreeSet<String>,
    banks: BTreeSet<String>,
    instrument_count: i16,
    voice_count: i16,
    module_count: i16,
    wire_count: i16,
    mod_count: i16,
    pad_count: i16,
    bars: i16,
    bpm_x100: i32,
    meter_packed: i16,
    note_count: i32,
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

fn inspect_record(rec: &ComponentRecord) -> Result<InspectedComponent> {
    let kcode = kind_code(&rec.kind)
        .ok_or_else(|| Error::BadRequest(format!("unknown component kind: {}", rec.kind)))?;
    let sha_bytes = parse_sha256_hex(&rec.sha256)?;
    let gz_bytes = decode_base64url(&rec.own_bytes_b64)?;
    let text = gunzip_bounded(&gz_bytes)?;

    let first_line = text.lines().next().unwrap_or("");
    let expected_prefix = format!("Voltaflora {} ", rec.kind);
    if !first_line.starts_with(&expected_prefix) {
        return Err(Error::BadRequest(format!(
            "agent text header mismatch for kind {}",
            rec.kind
        )));
    }

    let computed = Sha256::digest(text.as_bytes());
    if computed.as_slice() != sha_bytes.as_slice() {
        return Err(Error::BadRequest(format!(
            "sha256 mismatch for component {}",
            rec.sha256
        )));
    }

    let mut metrics = TextMetrics::default();
    for raw_line in text.lines() {
        parse_line_into_metrics(raw_line.trim(), &mut metrics);
    }
    if kcode == 0 || kcode == 1 {
        metrics.instrument_count = metrics.instrument_count.max(1);
        metrics.voice_count = metrics.voice_count.max(1);
    }

    let mut refs = Vec::with_capacity(rec.refs.len());
    for r in &rec.refs {
        if !VALID_ROLES.contains(&r.role.as_str()) {
            return Err(Error::BadRequest(format!("invalid ref role: {}", r.role)));
        }
        refs.push((
            r.role.clone(),
            i16::from(r.slot),
            parse_sha256_hex(&r.child_sha256)?,
        ));
    }

    Ok(InspectedComponent {
        sha256: sha_bytes,
        sha256_hex: rec.sha256.clone(),
        kind_code: kcode,
        own_bytes: gz_bytes,
        raw_size: text.len() as i32,
        module_slugs: metrics.modules.into_iter().collect(),
        bank_slugs: metrics.banks.into_iter().collect(),
        instrument_count: metrics.instrument_count,
        voice_count: metrics.voice_count,
        module_count: metrics.module_count,
        wire_count: metrics.wire_count,
        mod_count: metrics.mod_count,
        pad_count: metrics.pad_count,
        bars: metrics.bars,
        bpm_x100: metrics.bpm_x100,
        meter_packed: metrics.meter_packed,
        note_count: metrics.note_count,
        refs,
    })
}

fn check_dag_cycles(
    node: &str,
    by_sha: &HashMap<&str, &ComponentRecord>,
    visiting: &mut HashSet<String>,
    visited: &mut HashSet<String>,
) -> Result<()> {
    if visited.contains(node) {
        return Ok(());
    }
    if !visiting.insert(node.to_owned()) {
        return Err(Error::BadRequest(
            "cycle detected in component graph".into(),
        ));
    }
    if let Some(rec) = by_sha.get(node) {
        for r in &rec.refs {
            if !by_sha.contains_key(r.child_sha256.as_str()) {
                return Err(Error::BadRequest(format!(
                    "missing referenced child component {}",
                    r.child_sha256
                )));
            }
            check_dag_cycles(&r.child_sha256, by_sha, visiting, visited)?;
        }
    }
    visiting.remove(node);
    visited.insert(node.to_owned());
    Ok(())
}

pub fn inspect_and_validate_bundle(bundle: &ComponentBundle) -> Result<InspectedBundle> {
    if bundle.components.is_empty() || bundle.components.len() > MAX_COMPONENTS_PER_BUNDLE {
        return Err(Error::BadRequest("invalid component bundle size".into()));
    }
    let mut by_sha = HashMap::new();
    for rec in &bundle.components {
        by_sha.insert(rec.sha256.as_str(), rec);
    }
    if !by_sha.contains_key(bundle.root_sha256.as_str()) {
        return Err(Error::BadRequest(
            "root component missing from bundle".into(),
        ));
    }
    check_dag_cycles(
        &bundle.root_sha256,
        &by_sha,
        &mut HashSet::new(),
        &mut HashSet::new(),
    )?;

    let mut inspected = Vec::with_capacity(bundle.components.len());
    let mut root_kind_code = None;
    for rec in &bundle.components {
        let item = inspect_record(rec)?;
        if item.sha256_hex == bundle.root_sha256 {
            root_kind_code = Some(item.kind_code);
        }
        inspected.push(item);
    }

    Ok(InspectedBundle {
        root_sha256: parse_sha256_hex(&bundle.root_sha256)?,
        root_kind_code: root_kind_code.ok_or_else(|| Error::BadRequest("missing root".into()))?,
        components: inspected,
    })
}
