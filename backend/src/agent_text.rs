use crate::error::{Error, Result};
use crate::models::{ComponentBundle, ComponentRecord, ModuleBadge, SampleBankBadge};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Read;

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
    let (name, family) = match slug {
        "osc" => ("Oscillator", "Oscillators"),
        "duplex" => ("Duplex", "Oscillators"),
        "fm" => ("FM Operator", "Oscillators"),
        "noise" => ("Noise", "Oscillators"),
        "filter" => ("Filter", "Tone & dynamics"),
        "stereofilter" => ("Stereo filter", "Tone & dynamics"),
        "lpg" => ("Low-Pass Gate", "Tone & dynamics"),
        "env" => ("Envelope", "Modulation"),
        "slope" => ("Slope", "Modulation"),
        "lfo" => ("LFO", "Modulation"),
        "orbit" => ("Orbit LFO", "Modulation"),
        "vca" => ("VCA", "Tone & dynamics"),
        "fold" => ("Wavefolder", "Tone & dynamics"),
        "resonator" => ("Modal Resonator", "Resonators"),
        "pluck" => ("Pluck", "Resonators"),
        "syncdelay" => ("Sync delay", "Effects"),
        "reverb" => ("Reverb", "Effects"),
        "chorus" => ("Chorus", "Effects"),
        "phaser" => ("Phaser", "Effects"),
        "ensemble" => ("BBD Ensemble", "Effects"),
        "tape" => ("Tape & Console", "Effects"),
        "drive" => ("Drive", "Tone & dynamics"),
        "amp" => ("Amp & Cab", "Tone & dynamics"),
        "wah" => ("Auto-Wah", "Effects"),
        "flanger" => ("Flanger", "Effects"),
        "tremolo" => ("Tremolo", "Effects"),
        "rotary" => ("Rotary", "Effects"),
        "convolver" => ("Convolution", "Effects"),
        "compressor" => ("Compressor", "Tone & dynamics"),
        "eq" => ("Parametric EQ", "Tone & dynamics"),
        "pitchshift" => ("Pitch Shifter", "Effects"),
        "ringmod" => ("Ring / Freq Shift", "Effects"),
        "bitcrush" => ("Bitcrusher", "Effects"),
        "trancegate" => ("Trance Gate", "Effects"),
        "stutter" => ("Beat Repeat", "Effects"),
        "sampler" => ("Sampler", "Samples & drums"),
        "bernoulli" => ("Bernoulli gate", "Logic & timing"),
        "turing" => ("Turing register", "Logic & timing"),
        "function" => ("Function", "Modulation"),
        "notes" => ("Patch Notes", "Mix & routing"),
        "bus" => ("Patch Bus", "Mix & routing"),
        _ => {
            return ModuleBadge {
                slug: slug.to_owned(),
                name: title_case_slug(slug),
                family: "Modules".to_owned(),
            };
        }
    };
    ModuleBadge {
        slug: slug.to_owned(),
        name: name.to_owned(),
        family: family.to_owned(),
    }
}

pub fn bank_badge(slug: &str) -> SampleBankBadge {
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

fn gunzip_bounded(gz_bytes: &[u8]) -> Result<String> {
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
