use crate::agent_parser::{parse_and_validate_agent_text, parse_root_pc};
use crate::agent_text::agent_registry;
use crate::error::{Error, Result};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const QUANTIZE_VALUES: &[&str] = &["immediate", "beat", "bar", "loop"];
const FORBIDDEN_NAMES: &[&str] = &["__proto__", "prototype", "constructor"];
const TRANSITION_TARGETS: &[&str] = &[
    "tempo",
    "key",
    "transpose",
    "loop",
    "sequence",
    "drums",
    "fx",
    "fxA",
    "fxB",
    "fxC",
    "inst",
    "inst1",
    "inst2",
    "inst3",
    "inst4",
    "set",
];
const SLOT_KEYS: &[&str] = &["1", "2", "3", "4"];
const BUS_KEYS: &[&str] = &["A", "B", "C"];
const STEP_KEYS: &[&str] = &["atBar", "apply", "fade", "quantize"];
const PROFILE_KEYS: &[&str] = &["quantize", "fade", "steps"];
const INST_KEYS: &[&str] = &["patch", "notes", "pattern"];
const DRUMS_KEYS: &[&str] = &["beat", "kit", "pattern"];
const KEY_SPEC_KEYS: &[&str] = &["root", "scale"];
const PATCH_KEYS: &[&str] = &[
    "transition",
    "fade",
    "quantize",
    "tempo",
    "key",
    "transpose",
    "loop",
    "sequence",
    "inst",
    "drums",
    "fx",
    "set",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BenchKind {
    Patch,
    Fx,
    Notes,
    Drums,
    Sketch,
    Kit,
}

impl BenchKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Patch => "patch",
            Self::Fx => "fx",
            Self::Notes => "notes",
            Self::Drums => "drums",
            Self::Sketch => "sketch",
            Self::Kit => "kit",
        }
    }

    pub fn from_str_ci(raw: &str) -> Option<Self> {
        if raw.eq_ignore_ascii_case("patch") {
            Some(Self::Patch)
        } else if raw.eq_ignore_ascii_case("fx") {
            Some(Self::Fx)
        } else if raw.eq_ignore_ascii_case("notes") {
            Some(Self::Notes)
        } else if raw.eq_ignore_ascii_case("drums") {
            Some(Self::Drums)
        } else if raw.eq_ignore_ascii_case("sketch") {
            Some(Self::Sketch)
        } else if raw.eq_ignore_ascii_case("kit") {
            Some(Self::Kit)
        } else {
            None
        }
    }
}

#[derive(Debug, Clone)]
pub struct RigLineEntry {
    pub line_num: usize,
    pub text: String,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedRig {
    pub bench: BTreeMap<BenchKind, BTreeMap<String, String>>,
    pub transitions: BTreeMap<String, Value>,
    pub states: BTreeMap<String, Value>,
    pub cues: BTreeMap<String, Value>,
    pub layers: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RecordKind {
    Transition,
    State,
    Cue,
    Layer,
}

impl RecordKind {
    const fn label(self) -> &'static str {
        match self {
            Self::Transition => "transition",
            Self::State => "state",
            Self::Cue => "cue",
            Self::Layer => "layer",
        }
    }

    fn from_word_ci(word: &str) -> Option<Self> {
        if word.eq_ignore_ascii_case("transition") {
            Some(Self::Transition)
        } else if word.eq_ignore_ascii_case("state") {
            Some(Self::State)
        } else if word.eq_ignore_ascii_case("cue") {
            Some(Self::Cue)
        } else if word.eq_ignore_ascii_case("layer") {
            Some(Self::Layer)
        } else {
            None
        }
    }
}

struct BenchBlock {
    kind: BenchKind,
    id: String,
    line_num: usize,
    body: Vec<String>,
}

struct PendingRecord {
    line_num: usize,
    name: String,
    payload: Map<String, Value>,
}

#[derive(Default)]
struct RawRig {
    bench: BTreeMap<BenchKind, BTreeMap<String, String>>,
    transitions: Vec<PendingRecord>,
    states: Vec<PendingRecord>,
    cues: Vec<PendingRecord>,
    layers: Vec<PendingRecord>,
    transition_names: BTreeSet<String>,
    state_names: BTreeSet<String>,
    cue_names: BTreeSet<String>,
    layer_names: BTreeSet<String>,
}

pub fn is_rig_header(line: &str) -> bool {
    let word = line.split_whitespace().next().unwrap_or("");
    word.eq_ignore_ascii_case("bench") || RecordKind::from_word_ci(word).is_some()
}

pub fn parse_and_validate_rig(entries: &[RigLineEntry]) -> Result<ParsedRig> {
    let mut raw = RawRig::default();
    let mut active_bench: Option<BenchBlock> = None;

    for entry in entries {
        if is_rig_header(&entry.text) {
            if let Some(block) = active_bench.take() {
                flush_bench_block(&mut raw, block)?;
            }
            active_bench = handle_rig_header(entry, &mut raw)
                .map_err(|e| Error::BadRequest(format!("Line {} · {e}", entry.line_num)))?;
            continue;
        }
        let Some(block) = active_bench.as_mut() else {
            let preview: String = entry.text.chars().take(60).collect();
            return Err(Error::BadRequest(format!(
                "Line {} · Unexpected line outside Bench block: {preview}",
                entry.line_num
            )));
        };
        block.body.push(entry.text.clone());
    }

    if let Some(block) = active_bench.take() {
        flush_bench_block(&mut raw, block)?;
    }

    validate_raw_rig(raw)
}

fn handle_rig_header(entry: &RigLineEntry, raw: &mut RawRig) -> Result<Option<BenchBlock>> {
    let word = entry.text.split_whitespace().next().unwrap_or("");
    if word.eq_ignore_ascii_case("bench") {
        let block = parse_bench_header(&entry.text, entry.line_num, raw)?;
        return Ok(Some(block));
    }
    let kind = RecordKind::from_word_ci(word)
        .ok_or_else(|| Error::BadRequest("Expected <Header> \"<name>\" <json>".into()))?;
    parse_record_header(kind, &entry.text, entry.line_num, raw)?;
    Ok(None)
}

fn parse_quoted_prefix(rest: &str) -> Result<(String, &str)> {
    if !rest.starts_with('"') {
        return Err(Error::BadRequest("Expected a quoted name (\"...\")".into()));
    }
    let mut escaped = false;
    for (idx, ch) in rest.char_indices().skip(1) {
        if escaped {
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == '"' {
            let quoted = &rest[..=idx];
            let name: String = serde_json::from_str(quoted)
                .map_err(|e| Error::BadRequest(format!("Invalid quoted name: {e}")))?;
            return Ok((name, rest[idx + 1..].trim()));
        }
    }
    Err(Error::BadRequest("Unterminated quoted name".into()))
}

fn parse_bench_header(line: &str, line_num: usize, raw: &RawRig) -> Result<BenchBlock> {
    let after_bench = line
        .split_once(char::is_whitespace)
        .map(|(_, rest)| rest.trim_start())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| Error::BadRequest("Expected Bench <kind> \"<id>\"".into()))?;
    let (kind_raw, after_kind) = after_bench
        .split_once(char::is_whitespace)
        .ok_or_else(|| Error::BadRequest("Expected Bench <kind> \"<id>\"".into()))?;
    let kind = BenchKind::from_str_ci(kind_raw)
        .ok_or_else(|| Error::BadRequest(format!("Unknown bench kind \"{kind_raw}\"")))?;
    let (id, trailing) = parse_quoted_prefix(after_kind.trim_start())?;
    if !trailing.is_empty() {
        return Err(Error::BadRequest(format!(
            "Unexpected text after Bench {} id",
            kind.as_str()
        )));
    }
    assert_name(&id, &format!("bench {}", kind.as_str()))?;
    if id == "$base" {
        return Err(Error::BadRequest("Bench id \"$base\" is reserved".into()));
    }
    if raw
        .bench
        .get(&kind)
        .is_some_and(|bucket| bucket.contains_key(&id))
    {
        return Err(Error::BadRequest(format!(
            "Duplicate bench {} \"{id}\"",
            kind.as_str()
        )));
    }
    Ok(BenchBlock {
        kind,
        id,
        line_num,
        body: Vec::new(),
    })
}

fn parse_record_header(
    kind: RecordKind,
    line: &str,
    line_num: usize,
    raw: &mut RawRig,
) -> Result<()> {
    let after_kw = line
        .split_once(char::is_whitespace)
        .map(|(_, rest)| rest.trim_start())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| Error::BadRequest("Expected <Header> \"<name>\" <json>".into()))?;
    let (name, json_text) = parse_quoted_prefix(after_kw)?;
    let label = kind.label();
    if json_text.is_empty() {
        return Err(Error::BadRequest(format!(
            "Expected JSON object for {label} \"{name}\""
        )));
    }
    assert_name(&name, label)?;
    if matches!(kind, RecordKind::State) && name == "$base" {
        return Err(Error::BadRequest("State name \"$base\" is reserved".into()));
    }
    let (seen, list) = match kind {
        RecordKind::Transition => (&mut raw.transition_names, &mut raw.transitions),
        RecordKind::State => (&mut raw.state_names, &mut raw.states),
        RecordKind::Cue => (&mut raw.cue_names, &mut raw.cues),
        RecordKind::Layer => (&mut raw.layer_names, &mut raw.layers),
    };
    if !seen.insert(name.clone()) {
        return Err(Error::BadRequest(format!("Duplicate {label} \"{name}\"")));
    }
    let val: Value = serde_json::from_str(json_text)
        .map_err(|e| Error::BadRequest(format!("Invalid JSON for {label} \"{name}\": {e}")))?;
    assert_no_forbidden_keys(&val)?;
    let Some(payload) = val.as_object().cloned() else {
        return Err(Error::BadRequest(format!(
            "Expected JSON object for {label} \"{name}\""
        )));
    };
    list.push(PendingRecord {
        line_num,
        name,
        payload,
    });
    Ok(())
}

fn assert_no_forbidden_keys(val: &Value) -> Result<()> {
    match val {
        Value::Object(map) => {
            for (k, v) in map {
                if FORBIDDEN_NAMES.contains(&k.as_str()) {
                    return Err(Error::BadRequest(format!(
                        "Forbidden key \"{k}\" in rig JSON"
                    )));
                }
                assert_no_forbidden_keys(v)?;
            }
            Ok(())
        }
        Value::Array(arr) => {
            for item in arr {
                assert_no_forbidden_keys(item)?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

fn flush_bench_block(raw: &mut RawRig, block: BenchBlock) -> Result<()> {
    let quoted_id = Value::from(block.id.as_str()).to_string();
    let mut doc_text = format!("Voltaflora {} 1 {quoted_id}\n", block.kind.as_str());
    for line in &block.body {
        doc_text.push_str(line);
        doc_text.push('\n');
    }
    if let Err(err) = parse_and_validate_agent_text(&doc_text) {
        return Err(Error::BadRequest(format!(
            "Line {} · Bench {} \"{}\": {err}",
            block.line_num,
            block.kind.as_str(),
            block.id
        )));
    }
    raw.bench
        .entry(block.kind)
        .or_default()
        .insert(block.id, doc_text);
    Ok(())
}

fn validate_raw_rig(raw: RawRig) -> Result<ParsedRig> {
    let mut transitions = BTreeMap::new();
    for rec in raw.transitions {
        validate_transition_profile(&rec.payload, &rec.name)
            .map_err(|e| Error::BadRequest(format!("Line {} · {e}", rec.line_num)))?;
        transitions.insert(rec.name, Value::Object(rec.payload));
    }
    let states = validate_patch_records(raw.states, "state", &raw.bench, &transitions)?;
    let cues = validate_patch_records(raw.cues, "cue", &raw.bench, &transitions)?;
    let layers = validate_patch_records(raw.layers, "layer", &raw.bench, &transitions)?;
    Ok(ParsedRig {
        bench: raw.bench,
        transitions,
        states,
        cues,
        layers,
    })
}

fn validate_patch_records(
    records: Vec<PendingRecord>,
    label: &str,
    bench: &BTreeMap<BenchKind, BTreeMap<String, String>>,
    transitions: &BTreeMap<String, Value>,
) -> Result<BTreeMap<String, Value>> {
    let mut out = BTreeMap::new();
    for rec in records {
        let ctx = format!("{label} \"{}\"", rec.name);
        validate_rig_patch(&rec.payload, bench, transitions, &ctx)
            .map_err(|e| Error::BadRequest(format!("Line {} · {e}", rec.line_num)))?;
        out.insert(rec.name, Value::Object(rec.payload));
    }
    Ok(out)
}

// ── Schema validators (exact parity with frontend/src/rig/model.ts) ─────────

fn assert_name(name: &str, label: &str) -> Result<()> {
    let len = name.chars().count();
    if len == 0 || len > 64 || name.trim() != name {
        return Err(Error::BadRequest(format!(
            "Invalid {label} name \"{name}\" (use 1–64 trimmed characters)"
        )));
    }
    if FORBIDDEN_NAMES.contains(&name) {
        return Err(Error::BadRequest(format!(
            "Invalid {label} name \"{name}\" (reserved identifier)"
        )));
    }
    Ok(())
}

fn assert_allowed_keys(obj: &Map<String, Value>, allowed: &[&str], ctx: &str) -> Result<()> {
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(Error::BadRequest(format!(
                "Unknown field \"{key}\" in {ctx}"
            )));
        }
    }
    Ok(())
}

fn assert_record<'a>(val: &'a Value, label: &str) -> Result<&'a Map<String, Value>> {
    val.as_object()
        .ok_or_else(|| Error::BadRequest(format!("Expected an object for {label}")))
}

fn assert_finite_range(val: &Value, min: f64, max: f64, label: &str) -> Result<()> {
    let Some(n) = val.as_f64() else {
        return Err(Error::BadRequest(format!(
            "Invalid {label}: expected number between {min} and {max}"
        )));
    };
    if !n.is_finite() || n < min || n > max {
        return Err(Error::BadRequest(format!(
            "Invalid {label}: expected number between {min} and {max}"
        )));
    }
    Ok(())
}

fn assert_quantize(val: &Value, ctx: &str) -> Result<()> {
    match val.as_str() {
        Some(s) if QUANTIZE_VALUES.contains(&s) => Ok(()),
        _ => Err(Error::BadRequest(format!(
            "Invalid quantize {val} in {ctx}"
        ))),
    }
}

fn assert_fade(val: &Value, ctx: &str) -> Result<()> {
    match val.as_f64() {
        Some(n) if n.is_finite() && n >= 0.0 => Ok(()),
        _ => Err(Error::BadRequest(format!("Invalid fade {val} in {ctx}"))),
    }
}

fn as_integer(val: &Value) -> Option<i64> {
    if let Some(i) = val.as_i64() {
        return Some(i);
    }
    if let Some(u) = val.as_u64() {
        return i64::try_from(u).ok();
    }
    let f = val.as_f64()?;
    if f.is_finite() && f.fract() == 0.0 && f >= (i64::MIN as f64) && f < (i64::MAX as f64) {
        Some(f as i64)
    } else {
        None
    }
}

fn assert_apply_targets(val: &Value, ctx: &str) -> Result<()> {
    let Some(arr) = val.as_array().filter(|a| !a.is_empty()) else {
        return Err(Error::BadRequest(format!(
            "Invalid apply in {ctx}: expected non-empty array of targets"
        )));
    };
    for target in arr {
        match target.as_str() {
            Some(s) if TRANSITION_TARGETS.contains(&s) => {}
            _ => {
                return Err(Error::BadRequest(format!(
                    "Invalid transition target {target} in {ctx}"
                )));
            }
        }
    }
    Ok(())
}

fn validate_transition_step(val: &Value, ctx: &str) -> Result<()> {
    let step = assert_record(val, ctx)?;
    assert_allowed_keys(step, STEP_KEYS, ctx)?;
    let valid_bar = step
        .get("atBar")
        .and_then(as_integer)
        .is_some_and(|n| n >= 0);
    if !valid_bar {
        return Err(Error::BadRequest(format!(
            "Invalid atBar in {ctx}: expected non-negative integer"
        )));
    }
    let apply = step.get("apply").unwrap_or(&Value::Null);
    assert_apply_targets(apply, ctx)?;
    if let Some(fade) = step.get("fade") {
        assert_fade(fade, ctx)?;
    }
    if let Some(q) = step.get("quantize") {
        assert_quantize(q, ctx)?;
    }
    Ok(())
}

fn validate_transition_profile(profile: &Map<String, Value>, name: &str) -> Result<()> {
    assert_name(name, "transition")?;
    let ctx = format!("transition \"{name}\"");
    assert_allowed_keys(profile, PROFILE_KEYS, &ctx)?;
    if let Some(q) = profile.get("quantize") {
        assert_quantize(q, &ctx)?;
    }
    if let Some(fade) = profile.get("fade") {
        assert_fade(fade, &ctx)?;
    }
    if let Some(steps_val) = profile.get("steps") {
        let Some(steps) = steps_val.as_array().filter(|a| !a.is_empty()) else {
            return Err(Error::BadRequest(format!(
                "Invalid steps in {ctx}: expected non-empty array"
            )));
        };
        for (idx, step) in steps.iter().enumerate() {
            validate_transition_step(step, &format!("{ctx} step {}", idx + 1))?;
        }
    }
    Ok(())
}

fn assert_bench_ref(
    val: &Value,
    kind: BenchKind,
    bench: &BTreeMap<BenchKind, BTreeMap<String, String>>,
    ctx: &str,
) -> Result<()> {
    let Some(r) = val.as_str() else {
        return Err(Error::BadRequest(format!(
            "Expected bench {} id string in {ctx}",
            kind.as_str()
        )));
    };
    if r == "$base" {
        return Ok(());
    }
    if bench
        .get(&kind)
        .is_some_and(|bucket| bucket.contains_key(r))
    {
        return Ok(());
    }
    Err(Error::BadRequest(format!(
        "Unknown bench {} \"{r}\" referenced in {ctx}",
        kind.as_str()
    )))
}

fn is_pattern_index(val: &Value) -> bool {
    as_integer(val).is_some_and(|n| (0..=16).contains(&n))
}

fn assert_pattern(val: &Value, ctx: &str) -> Result<()> {
    if is_pattern_index(val) {
        return Ok(());
    }
    if let Some(arr) = val.as_array()
        && !arr.is_empty()
        && arr.iter().all(is_pattern_index)
    {
        return Ok(());
    }
    Err(Error::BadRequest(format!(
        "Invalid pattern in {ctx}: expected integer 0..16 or non-empty array of 0..16"
    )))
}

fn validate_key_root(val: &Value, ctx: &str) -> Result<()> {
    if let Some(n) = as_integer(val) {
        if (0..=11).contains(&n) {
            return Ok(());
        }
        return Err(Error::BadRequest(format!(
            "Invalid key root {val} in {ctx}: expected integer 0..11 or note name"
        )));
    }
    if let Some(s) = val.as_str()
        && !s.trim().bytes().any(|b| b.is_ascii_digit())
        && parse_root_pc(s).is_ok()
    {
        return Ok(());
    }
    Err(Error::BadRequest(format!(
        "Invalid key root {val} in {ctx}: expected integer 0..11 or note name"
    )))
}

fn validate_single_key_spec(val: &Value, ctx: &str) -> Result<()> {
    let obj = assert_record(val, ctx)?;
    assert_allowed_keys(obj, KEY_SPEC_KEYS, ctx)?;
    let root = obj
        .get("root")
        .ok_or_else(|| Error::BadRequest(format!("Missing \"root\" in {ctx}")))?;
    validate_key_root(root, ctx)?;
    let scale = obj
        .get("scale")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::BadRequest(format!("Missing or invalid \"scale\" in {ctx}")))?;
    if !agent_registry().scales.iter().any(|s| s == scale) {
        return Err(Error::BadRequest(format!(
            "Unknown scale \"{scale}\" in {ctx}"
        )));
    }
    Ok(())
}

fn validate_key_field(val: &Value, ctx: &str) -> Result<()> {
    if val.is_null() {
        return Ok(());
    }
    let key_ctx = format!("key in {ctx}");
    let obj = assert_record(val, &key_ctx)?;
    if obj.contains_key("root") || obj.contains_key("scale") {
        return validate_single_key_spec(val, &key_ctx);
    }
    if obj.is_empty() {
        return Err(Error::BadRequest(format!(
            "Invalid key in {ctx}: expected {{ root, scale }} or slot map"
        )));
    }
    for (slot, entry) in obj {
        if !SLOT_KEYS.contains(&slot.as_str()) {
            return Err(Error::BadRequest(format!(
                "Invalid instrument slot \"{slot}\" in {ctx} key"
            )));
        }
        if !entry.is_null() {
            validate_single_key_spec(entry, &format!("key[{slot}] in {ctx}"))?;
        }
    }
    Ok(())
}

fn validate_transpose(val: &Value, ctx: &str) -> Result<()> {
    if val.is_number() {
        return assert_finite_range(val, -48.0, 48.0, &format!("transpose in {ctx}"));
    }
    let map = assert_record(val, &format!("transpose in {ctx}"))?;
    for (slot, semitones) in map {
        if !SLOT_KEYS.contains(&slot.as_str()) {
            return Err(Error::BadRequest(format!(
                "Invalid instrument slot \"{slot}\" in {ctx} transpose"
            )));
        }
        assert_finite_range(
            semitones,
            -48.0,
            48.0,
            &format!("transpose[{slot}] in {ctx}"),
        )?;
    }
    Ok(())
}

fn validate_loop(val: &Value, ctx: &str) -> Result<()> {
    if val.is_null() {
        return Ok(());
    }
    if let Some(arr) = val.as_array()
        && arr.len() == 2
        && let (Some(a), Some(b)) = (as_integer(&arr[0]), as_integer(&arr[1]))
        && a >= 1
        && a <= b
        && b <= 16
    {
        return Ok(());
    }
    Err(Error::BadRequest(format!(
        "Invalid loop in {ctx}: expected null or [a, b] integers with 1 <= a <= b <= 16"
    )))
}

fn validate_inst_map(
    val: &Value,
    bench: &BTreeMap<BenchKind, BTreeMap<String, String>>,
    ctx: &str,
) -> Result<()> {
    let inst = assert_record(val, &format!("inst in {ctx}"))?;
    for (slot, entry) in inst {
        if !SLOT_KEYS.contains(&slot.as_str()) {
            return Err(Error::BadRequest(format!(
                "Invalid instrument slot \"{slot}\" in {ctx}"
            )));
        }
        let slot_ctx = format!("{ctx} inst[{slot}]");
        let target = assert_record(entry, &slot_ctx)?;
        assert_allowed_keys(target, INST_KEYS, &slot_ctx)?;
        if let Some(p) = target.get("patch") {
            assert_bench_ref(p, BenchKind::Patch, bench, &slot_ctx)?;
        }
        if let Some(n) = target.get("notes") {
            assert_bench_ref(n, BenchKind::Notes, bench, &slot_ctx)?;
        }
        if let Some(pat) = target.get("pattern") {
            assert_pattern(pat, &slot_ctx)?;
        }
    }
    Ok(())
}

fn validate_drums_target(
    val: &Value,
    bench: &BTreeMap<BenchKind, BTreeMap<String, String>>,
    ctx: &str,
) -> Result<()> {
    let drums_ctx = format!("{ctx} drums");
    let drums = assert_record(val, &drums_ctx)?;
    assert_allowed_keys(drums, DRUMS_KEYS, &drums_ctx)?;
    if let Some(beat) = drums.get("beat") {
        assert_bench_ref(beat, BenchKind::Drums, bench, &drums_ctx)?;
    }
    if let Some(kit) = drums.get("kit") {
        assert_bench_ref(kit, BenchKind::Kit, bench, &drums_ctx)?;
    }
    if let Some(pat) = drums.get("pattern") {
        assert_pattern(pat, &drums_ctx)?;
    }
    Ok(())
}

fn validate_fx_map(
    val: &Value,
    bench: &BTreeMap<BenchKind, BTreeMap<String, String>>,
    ctx: &str,
) -> Result<()> {
    let fx = assert_record(val, &format!("fx in {ctx}"))?;
    for (bus, target) in fx {
        if !BUS_KEYS.contains(&bus.as_str()) {
            return Err(Error::BadRequest(format!(
                "Invalid fx bus \"{bus}\" in {ctx}"
            )));
        }
        assert_bench_ref(target, BenchKind::Fx, bench, &format!("{ctx} fx.{bus}"))?;
    }
    Ok(())
}

fn validate_knob_set(val: &Value, ctx: &str) -> Result<()> {
    let set = assert_record(val, &format!("set in {ctx}"))?;
    for (knob, knob_val) in set {
        if knob.trim().is_empty() {
            return Err(Error::BadRequest(format!(
                "Invalid empty knob name in {ctx}"
            )));
        }
        assert_finite_range(knob_val, 0.0, 1.0, &format!("knob \"{knob}\" in {ctx}"))?;
    }
    Ok(())
}

fn validate_rig_patch_timing(
    patch: &Map<String, Value>,
    transitions: &BTreeMap<String, Value>,
    ctx: &str,
) -> Result<()> {
    if let Some(tr) = patch.get("transition") {
        match tr.as_str() {
            Some(name) if transitions.contains_key(name) => {}
            _ => {
                return Err(Error::BadRequest(format!(
                    "Unknown transition {tr} in {ctx}"
                )));
            }
        }
    }
    if let Some(fade) = patch.get("fade") {
        assert_fade(fade, ctx)?;
    }
    if let Some(q) = patch.get("quantize") {
        assert_quantize(q, ctx)?;
    }
    if let Some(tempo) = patch.get("tempo") {
        assert_finite_range(tempo, 35.0, 250.0, &format!("tempo in {ctx}"))?;
    }
    if let Some(key) = patch.get("key") {
        validate_key_field(key, ctx)?;
    }
    if let Some(tr) = patch.get("transpose") {
        validate_transpose(tr, ctx)?;
    }
    if let Some(lp) = patch.get("loop") {
        validate_loop(lp, ctx)?;
    }
    Ok(())
}

fn validate_rig_patch(
    patch: &Map<String, Value>,
    bench: &BTreeMap<BenchKind, BTreeMap<String, String>>,
    transitions: &BTreeMap<String, Value>,
    ctx: &str,
) -> Result<()> {
    assert_allowed_keys(patch, PATCH_KEYS, ctx)?;
    validate_rig_patch_timing(patch, transitions, ctx)?;
    if let Some(seq) = patch.get("sequence") {
        assert_bench_ref(seq, BenchKind::Sketch, bench, ctx)?;
    }
    if let Some(inst) = patch.get("inst") {
        validate_inst_map(inst, bench, ctx)?;
    }
    if let Some(drums) = patch.get("drums") {
        validate_drums_target(drums, bench, ctx)?;
    }
    if let Some(fx) = patch.get("fx") {
        validate_fx_map(fx, bench, ctx)?;
    }
    if let Some(set) = patch.get("set") {
        validate_knob_set(set, ctx)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entries_from(text: &str) -> Vec<RigLineEntry> {
        text.lines()
            .enumerate()
            .filter_map(|(i, line)| {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    None
                } else {
                    Some(RigLineEntry {
                        line_num: i + 1,
                        text: trimmed.to_owned(),
                    })
                }
            })
            .collect()
    }

    const VALID_RIG: &str = r#"
Bench patch "lead_bright"
Voices 4
Add osc
Add env
Add vca
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument

Bench fx "dub_space"
Add reverb
Connect fxin.Stereo to reverb.In
Connect reverb.Out to fxout.In

Bench notes "lead_hook"
Bars 1
Meter 4/4
Play C4 at 0 for 4
Play G4 at 8 for 4

Bench drums "break_fill"
Bars 1
Meter 4/4
Pad 1 plays kick on 1/16
Hit 1 at 0

Bench sketch "bridge_seq"
Tempo 124
Bars 2
Meter 4/4
Play A3 at 0 for 8

Bench kit "tight_kit"
Pad 1 {"name":"Kick"}
Add osc
Connect osc.Out to instrument
Kit bus "Glue"
Voices 1
Add reverb
Clear connections
Connect kit.Pair to reverb.In
Connect reverb.Out to instrument

Transition "build" {"quantize":"bar","fade":1.5,"steps":[{"atBar":0,"apply":["drums","set"],"fade":0.5},{"atBar":2,"apply":["inst1","fxA"],"quantize":"beat"}]}
State "verse" {"tempo":118,"transpose":-2,"loop":[1,4],"inst":{"1":{"patch":"$base","pattern":1}},"drums":{"beat":"break_fill","kit":"tight_kit","pattern":[1,2]},"fx":{"A":"dub_space"},"set":{"filter.Cutoff":0.45}}
State "drop" {"transition":"build","tempo":126,"transpose":{"1":0,"2":12},"loop":null,"sequence":"bridge_seq","inst":{"1":{"patch":"lead_bright","notes":"lead_hook","pattern":[1,2]}},"fx":{"A":"$base"},"set":{"filter.Cutoff":0.9}}
Cue "fill_4" {"quantize":"beat","fade":0.25,"drums":{"beat":"break_fill"}}
Layer "dub_wash" {"fade":2,"fx":{"A":"dub_space"},"set":{"strips.MainSendA":0.8}}
"#;

    #[test]
    fn parses_complete_valid_rig_with_all_bench_kinds_and_sections() {
        let rig = parse_and_validate_rig(&entries_from(VALID_RIG)).expect("valid rig");
        assert_eq!(rig.bench.len(), 6);
        assert!(rig.bench[&BenchKind::Patch].contains_key("lead_bright"));
        assert!(rig.bench[&BenchKind::Fx].contains_key("dub_space"));
        assert!(rig.bench[&BenchKind::Notes].contains_key("lead_hook"));
        assert!(rig.bench[&BenchKind::Drums].contains_key("break_fill"));
        assert!(rig.bench[&BenchKind::Sketch].contains_key("bridge_seq"));
        assert!(rig.bench[&BenchKind::Kit].contains_key("tight_kit"));
        assert_eq!(rig.transitions.len(), 1);
        assert_eq!(rig.states.len(), 2);
        assert_eq!(rig.cues.len(), 1);
        assert_eq!(rig.layers.len(), 1);
    }

    #[test]
    fn rejects_malformed_bench_subdocument_with_line_number() {
        let bad = "Bench patch \"broken\"\nAdd bogus_module\n";
        let err = parse_and_validate_rig(&entries_from(bad)).unwrap_err();
        let msg = err.to_string();
        assert!(msg.contains("Line 1"), "{msg}");
        assert!(msg.contains("Bench patch \"broken\""), "{msg}");
        assert!(msg.contains("bogus_module"), "{msg}");
    }

    #[test]
    fn rejects_duplicates_and_reserved_base_id() {
        let dup_bench = "Bench patch \"a\"\nAdd osc\nBench patch \"a\"\nAdd osc\n";
        assert!(
            parse_and_validate_rig(&entries_from(dup_bench))
                .unwrap_err()
                .to_string()
                .contains("Duplicate bench patch")
        );

        let dup_state = "State \"s1\" {\"tempo\":120}\nState \"s1\" {\"tempo\":125}\n";
        assert!(
            parse_and_validate_rig(&entries_from(dup_state))
                .unwrap_err()
                .to_string()
                .contains("Duplicate state")
        );

        let reserved = "Bench patch \"$base\"\nAdd osc\n";
        assert!(
            parse_and_validate_rig(&entries_from(reserved))
                .unwrap_err()
                .to_string()
                .contains("$base")
        );
    }

    #[test]
    fn rejects_invalid_references_unknown_fields_and_out_of_range_values() {
        let cases = [
            (
                "State \"s\" {\"transition\":\"missing\"}",
                "Unknown transition",
            ),
            (
                "State \"s\" {\"inst\":{\"1\":{\"patch\":\"nope\"}}}",
                "Unknown bench patch",
            ),
            ("State \"s\" {\"fx\":{\"A\":\"nope\"}}", "Unknown bench fx"),
            (
                "State \"s\" {\"sequence\":\"nope\"}",
                "Unknown bench sketch",
            ),
            (
                "State \"s\" {\"drums\":{\"kit\":\"nope\"}}",
                "Unknown bench kit",
            ),
            ("State \"s\" {\"extra\":1}", "Unknown field"),
            ("State \"s\" {\"tempo\":300}", "tempo"),
            ("State \"s\" {\"transpose\":60}", "transpose"),
            (
                "State \"s\" {\"transpose\":{\"5\":0}}",
                "Invalid instrument slot",
            ),
            ("State \"s\" {\"loop\":[3,1]}", "Invalid loop"),
            ("State \"s\" {\"loop\":[0,2]}", "Invalid loop"),
            ("State \"s\" {\"loop\":[1,17]}", "Invalid loop"),
            ("State \"s\" {\"set\":{\"filter.Cutoff\":1.5}}", "knob"),
            (
                "State \"s\" {\"inst\":{\"1\":{\"pattern\":[]}}}",
                "Invalid pattern",
            ),
            (
                "State \"s\" {\"inst\":{\"1\":{\"pattern\":17}}}",
                "Invalid pattern",
            ),
            (
                "Transition \"t\" {\"quantize\":\"month\"}",
                "Invalid quantize",
            ),
            ("Transition \"t\" {\"fade\":-1}", "Invalid fade"),
            ("Transition \"t\" {\"steps\":[]}", "Invalid steps"),
            (
                "Transition \"t\" {\"steps\":[{\"atBar\":-1,\"apply\":[\"set\"]}]}",
                "Invalid atBar",
            ),
            (
                "Transition \"t\" {\"steps\":[{\"atBar\":0,\"apply\":[]}]}",
                "Invalid apply",
            ),
            (
                "Transition \"t\" {\"steps\":[{\"atBar\":0,\"apply\":[\"bogus\"]}]}",
                "Invalid transition target",
            ),
            ("State \" bad \" {\"tempo\":120}", "Invalid state name"),
            ("State \"$base\" {\"tempo\":120}", "reserved"),
            ("State \"__proto__\" {\"tempo\":120}", "reserved identifier"),
            (
                "Transition \"constructor\" {\"fade\":1}",
                "reserved identifier",
            ),
            ("Bench patch \"prototype\"\nAdd osc", "reserved identifier"),
            ("State \"s\" {\"set\":{\"__proto__\":0.5}}", "Forbidden key"),
            (
                "State \"s\" {\"set\":{\"constructor\":0.5}}",
                "Forbidden key",
            ),
            ("State \"s\" {\"set\":{\"prototype\":0.5}}", "Forbidden key"),
            (
                "State \"s\" {\"inst\":{\"1\":{\"extra\":1}}}",
                "Unknown field",
            ),
            ("State \"s\" {\"drums\":{\"extra\":1}}", "Unknown field"),
            (
                "Transition \"t\" {\"steps\":[{\"atBar\":0,\"apply\":[\"set\"],\"extra\":1}]}",
                "Unknown field",
            ),
            ("State \"s\" {\"fx\":{\"D\":\"$base\"}}", "Invalid fx bus"),
            ("Bench kit \"empty_kit\"\n", "Kit bus"),
            (
                "State \"ok\" {\"tempo\":120}\nAdd osc\n",
                "Unexpected line outside Bench block",
            ),
        ];
        for (input, expected) in cases {
            let err = parse_and_validate_rig(&entries_from(input))
                .expect_err(&format!("expected error for: {input}"));
            assert!(
                err.to_string().contains(expected),
                "for `{input}`, got `{err}`, expected `{expected}`"
            );
        }
    }

    #[test]
    fn accepts_forward_refs_base_refs_case_insensitive_headers_and_escaped_quotes() {
        let input = r#"
state "drop \"1\"" {"transition":"sweep","sequence":"$base","inst":{"1":{"patch":"lead_a","notes":"$base","pattern":0}},"drums":{"beat":"$base","kit":"$base","pattern":[0,1,16]},"fx":{"A":"$base","B":"$base","C":"$base"}}
transition "sweep" {"quantize":"loop","fade":0,"steps":[{"atBar":0,"apply":["tempo","set"]}]}
cue "hit \"A\"" {"fade":0.5,"set":{"osc.Tune":0.25}}
layer "pad \"B\"" {"inst":{"2":{"patch":"$base"}}}
bench PATCH "lead_a"
Add osc
Connect osc.Out to instrument
"#;
        let rig = parse_and_validate_rig(&entries_from(input)).expect("valid forward-ref rig");
        assert!(rig.states.contains_key("drop \"1\""));
        assert!(rig.transitions.contains_key("sweep"));
        assert!(rig.cues.contains_key("hit \"A\""));
        assert!(rig.layers.contains_key("pad \"B\""));
        assert!(rig.bench[&BenchKind::Patch].contains_key("lead_a"));
    }

    #[test]
    fn validates_key_patch_field_and_key_transition_target() {
        let valid = r#"
Transition "key_shift" {"quantize":"bar","steps":[{"atBar":0,"apply":["key","tempo"]},{"atBar":1,"apply":["transpose"]}]}
State "minor_d" {"transition":"key_shift","key":{"root":"D","scale":"Minor"}}
State "int_root" {"key":{"root":5,"scale":"Phrygian"}}
State "flat_root" {"key":{"root":"E♭","scale":"Lydian"}}
State "enharmonic" {"key":{"1":{"root":"F♯","scale":"Minor"},"2":{"root":"Cb","scale":"Major"},"3":{"root":"B#","scale":"Dorian"}}}
State "reset_key" {"key":null}
State "per_slot" {"key":{"1":{"root":"F#","scale":"Harmonic minor"},"2":null,"4":{"root":0,"scale":"Major"}}}
Cue "nudge_key" {"key":{"root":"Bb","scale":"Dorian"}}
Layer "key_override" {"key":{"1":{"root":7,"scale":"Whole tone"}}}
"#;
        let rig = parse_and_validate_rig(&entries_from(valid)).expect("valid key rig");
        assert_eq!(rig.states.len(), 6);
        assert_eq!(rig.transitions.len(), 1);
        assert_eq!(rig.cues.len(), 1);
        assert_eq!(rig.layers.len(), 1);

        let invalid_cases = [
            ("State \"s\" {\"key\":{}}", "Invalid key"),
            ("State \"s\" {\"key\":\"D Minor\"}", "Expected an object"),
            ("State \"s\" {\"key\":[0,\"Minor\"]}", "Expected an object"),
            (
                "State \"s\" {\"key\":{\"root\":-1,\"scale\":\"Minor\"}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"root\":12,\"scale\":\"Minor\"}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"root\":2.5,\"scale\":\"Minor\"}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"root\":\"2\",\"scale\":\"Minor\"}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"root\":\"+2\",\"scale\":\"Minor\"}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"root\":true,\"scale\":\"Minor\"}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"root\":\"H\",\"scale\":\"Minor\"}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"root\":\"D\",\"scale\":\"Bogus\"}}",
                "Unknown scale",
            ),
            (
                "State \"s\" {\"key\":{\"root\":\"D\",\"scale\":\"minor\"}}",
                "Unknown scale",
            ),
            ("State \"s\" {\"key\":{\"root\":\"D\"}}", "scale"),
            ("State \"s\" {\"key\":{\"scale\":\"Minor\"}}", "root"),
            (
                "State \"s\" {\"key\":{\"root\":\"D\",\"scale\":\"Minor\",\"extra\":1}}",
                "Unknown field",
            ),
            (
                "State \"s\" {\"key\":{\"5\":{\"root\":\"D\",\"scale\":\"Minor\"}}}",
                "Invalid instrument slot",
            ),
            (
                "State \"s\" {\"key\":{\"1\":{\"root\":\"D\",\"scale\":\"Minor\",\"extra\":true}}}",
                "Unknown field",
            ),
            (
                "State \"s\" {\"key\":{\"1\":{\"root\":\"H\",\"scale\":\"Minor\"}}}",
                "Invalid key root",
            ),
            (
                "State \"s\" {\"key\":{\"1\":\"D Minor\"}}",
                "Expected an object",
            ),
            (
                "State \"s\" {\"key\":{\"__proto__\":{\"root\":\"D\",\"scale\":\"Minor\"}}}",
                "Forbidden key",
            ),
        ];
        for (input, expected) in invalid_cases {
            let err = parse_and_validate_rig(&entries_from(input))
                .expect_err(&format!("expected error for: {input}"));
            assert!(
                err.to_string().contains(expected),
                "for `{input}`, got `{err}`, expected `{expected}`"
            );
        }
    }
}
