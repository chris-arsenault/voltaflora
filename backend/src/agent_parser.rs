use crate::agent_text::{ModuleSchema, ParamSchema, agent_registry, kind_code};
use crate::error::{Error, Result};
use crate::rig_parser::{self, ParsedRig, RigLineEntry};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

const MAX_RAW_TEXT_BYTES: usize = 1_048_576;
const MAX_MODULES_PER_RACK: usize = 128;

const SCALAR_TYPES: &[&str] = &[
    "audio", "cv", "pitch", "velocity", "gate", "trigger", "hz", "integer",
];

const BUILTIN_RACK_NAMES: &[&str] = &[
    "note",
    "instrument",
    "effect",
    "return",
    "fxin",
    "fxout",
    "instout",
    "strips",
    "summer",
    "kit",
    "sendin",
    "sendout",
];

const MOD_OPTIONS: &[&str] = &[
    "curve", "via", "center", "span", "low", "high", "polarity", "slew", "transfer",
];

const VOICE_SETTINGS: &[&str] = &[
    "voices", "unison", "glide", "legato", "detune", "width", "phase", "steal", "sleep",
];

const NOTE_MARKS: &[&str] = &["slur", "tie", "accent", "staccato"];

const NOTE_EXPRESSION: &[&str] = &[
    "pressure",
    "pressureEnd",
    "timbre",
    "timbreEnd",
    "bend",
    "gate",
    "strength",
    "strum",
    "voice",
];

const HIT_KEYS: &[&str] = &[
    "velocity", "chance", "ratchets", "roll", "flam", "every", "nudge", "pitch", "sound",
];

const HIT_JSON_KEYS: &[&str] = &[
    "vel", "chance", "repeat", "roll", "flam", "every", "shift", "pitch", "sound",
];

const ROLL_SHAPES: &[&str] = &["even", "build", "fade", "rush", "bounce", "rise"];

const PAD_MUSIC_KEYS: &[&str] = &[
    "target", "bars", "span", "pitch", "level", "insert", "muted", "solo", "send", "seed", "human",
];

#[derive(Debug, Clone)]
pub struct ParsedDocument {
    pub kind: String,
    pub kind_code: i16,
    pub name: String,
    pub normalized_text: String,
    pub sections: ParsedSections,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedSections {
    pub main_patch: Option<RackSection>,
    pub alt_patch: Option<RackSection>,
    pub extra_instruments: Vec<(u8, RackSection)>,
    pub sketch_name: Option<String>,
    pub sketch_lines: Vec<String>,
    pub kit_name: Option<String>,
    pub kit_pads: Vec<PadSection>,
    pub kit_bus: Option<RackSection>,
    pub rig: Option<ParsedRig>,
    pub bars: u8,
    pub meter: String,
    pub key: Option<Value>,
    pub track_keys: BTreeMap<usize, Value>,
}

#[derive(Debug, Clone)]
pub struct RackSection {
    pub name: String,
    pub lines: Vec<String>,
    pub send_modules: BTreeMap<char, Vec<String>>,
    pub user_module_slugs: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct PadSection {
    pub slot: u8,
    pub name: String,
    pub header_json: String,
    pub rack: RackSection,
}

#[derive(Debug, Clone)]
struct BusLaneSpec {
    inputs: usize,
    kind: String,
}

#[derive(Debug, Clone)]
struct NodeInstance {
    slug: String,
    domain: Option<String>,
    seq_count: Option<usize>,
    seq_reverse: bool,
    seq_kind: Option<String>,
    bus_lanes: Option<Vec<BusLaneSpec>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RackMode {
    Session,
    Pure,
    Fx,
    KitBus,
}

struct RackValidator {
    mode: RackMode,
    nodes: HashMap<String, NodeInstance>,
    wired_inputs: HashSet<String>,
    sends: HashSet<char>,
    extra_channels: HashSet<String>,
    instrument_count: u8,
    user_module_count: usize,
    user_module_slugs: Vec<String>,
    send_modules: BTreeMap<char, Vec<String>>,
}

impl RackValidator {
    fn new(mode: RackMode, instrument_count: u8) -> Self {
        let mut nodes = HashMap::new();
        match mode {
            RackMode::Fx => {
                insert_builtin(&mut nodes, "fxin");
                insert_builtin(&mut nodes, "fxout");
            }
            RackMode::Pure => {
                insert_builtin(&mut nodes, "instout");
            }
            RackMode::KitBus => {
                insert_builtin(&mut nodes, "instout");
                insert_builtin(&mut nodes, "kit");
                insert_builtin(&mut nodes, "strips");
                insert_builtin(&mut nodes, "summer");
            }
            RackMode::Session => {
                insert_builtin(&mut nodes, "strips");
                insert_builtin(&mut nodes, "summer");
                insert_builtin(&mut nodes, "kit");
            }
        }
        Self {
            mode,
            nodes,
            wired_inputs: HashSet::new(),
            sends: HashSet::new(),
            extra_channels: HashSet::new(),
            instrument_count: instrument_count.max(1),
            user_module_count: 0,
            user_module_slugs: Vec::new(),
            send_modules: BTreeMap::new(),
        }
    }

    fn read_line(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "From ") {
            if matches!(self.mode, RackMode::Fx | RackMode::KitBus) {
                return Err(Error::BadRequest("Only a patch can use From".into()));
            }
            let _ = parse_literal(rest)?;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Label ") {
            let _ = parse_literal(rest)?;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Voices ") {
            return parse_voices(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Unison ") {
            return parse_unison(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Voice ") {
            return parse_voice_setting(rest).map(|_| true);
        }
        if let Some(rest) = line.strip_prefix("Send ") {
            return self.handle_send(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Channel ") {
            return self.handle_channel(rest).map(|_| true);
        }
        self.read_graph_line(line)
    }

    fn read_graph_line(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "Add ") {
            return self.handle_add(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Set ") {
            return self.handle_set(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Configure ") {
            return self.handle_configure(rest).map(|_| true);
        }
        if line.eq_ignore_ascii_case("Clear connections") {
            self.wired_inputs.clear();
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Connect ") {
            return self.handle_connect(rest).map(|_| true);
        }
        self.read_mod_and_meta_line(line)
    }

    fn read_mod_and_meta_line(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "Map ") {
            return self.handle_map(rest).map(|_| true);
        }
        if let Some(rest) = line.strip_prefix("Automate ") {
            return self.handle_automate(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Generate ") {
            return self.handle_generate(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Rack ") {
            return parse_rack_extra(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Group ") {
            let _: Value = parse_json_value(rest)?;
            return Ok(true);
        }
        Ok(false)
    }

    fn handle_send(&mut self, rest: &str) -> Result<()> {
        if matches!(self.mode, RackMode::Pure | RackMode::Fx) {
            return Err(Error::BadRequest(
                "Effect sends belong to the session mixer".into(),
            ));
        }
        let parts: Vec<&str> = rest.split_whitespace().collect();
        if parts.is_empty() || parts.len() == 2 || parts.len() > 3 {
            return Err(Error::BadRequest("Invalid Send command".into()));
        }
        let bus = match parts[0] {
            "A" => 'A',
            "B" => 'B',
            "C" => 'C',
            _ => return Err(Error::BadRequest(format!("Invalid send {}", parts[0]))),
        };
        self.sends.insert(bus);
        self.nodes
            .insert(format!("{bus}in"), NodeInstance::builtin("sendin"));
        self.nodes
            .insert(format!("{bus}out"), NodeInstance::builtin("sendout"));
        if parts.len() == 3 {
            self.nodes
                .insert(parts[1].to_owned(), NodeInstance::builtin("sendin"));
            self.nodes
                .insert(parts[2].to_owned(), NodeInstance::builtin("sendout"));
        }
        Ok(())
    }

    fn handle_channel(&mut self, rest: &str) -> Result<()> {
        if matches!(self.mode, RackMode::Pure | RackMode::Fx) {
            return Err(Error::BadRequest(
                "Mixer channels belong to the session mixer".into(),
            ));
        }
        let ch = rest.trim();
        let Some(num_str) = ch.strip_prefix("In").or_else(|| ch.strip_prefix("in")) else {
            return Err(Error::BadRequest(format!("Invalid mixer channel {ch}")));
        };
        let n: u32 = num_str
            .parse()
            .map_err(|_| Error::BadRequest(format!("Invalid mixer channel {ch}")))?;
        if n == 0 {
            return Err(Error::BadRequest(format!("Invalid mixer channel {ch}")));
        }
        self.extra_channels.insert(format!("In{n}"));
        Ok(())
    }

    fn handle_add(&mut self, rest: &str) -> Result<()> {
        let (slug, name, section) = parse_add_clause(rest)?;
        let reg = agent_registry();
        let Some(schema) = reg.modules.get(&slug) else {
            return Err(Error::BadRequest(format!(
                "Unknown or reserved module {slug}"
            )));
        };
        if schema.builtin {
            return Err(Error::BadRequest(format!(
                "Unknown or reserved module {slug}"
            )));
        }
        if is_reserved_name(&name) || self.nodes.contains_key(&name) {
            return Err(Error::BadRequest(format!(
                "Duplicate or reserved module name {name}"
            )));
        }
        if let Some(bus) = section
            && !self.sends.contains(&bus)
        {
            return Err(Error::BadRequest(format!(
                "Invalid send {bus}: declare Send {bus} before Add ... in {bus}"
            )));
        }
        if self.user_module_count + 4 >= MAX_MODULES_PER_RACK {
            return Err(Error::BadRequest("The rack holds up to 128 modules".into()));
        }
        self.user_module_count += 1;
        self.user_module_slugs.push(slug.clone());
        if let Some(bus) = section {
            self.send_modules.entry(bus).or_default().push(name.clone());
        }
        self.nodes.insert(name, NodeInstance::from_slug(slug));
        Ok(())
    }

    fn handle_set(&mut self, rest: &str) -> Result<()> {
        let (target, val_str) = split_ci_once(rest, " to ")
            .ok_or_else(|| Error::BadRequest("Expected 'Set <mod>.<Control> to <val>'".into()))?;
        let (node_name, param_name) = split_port(target)?;
        let spec = self.resolve_param(node_name, param_name)?;
        validate_knob_value(&spec, val_str.trim())
    }

    fn handle_configure(&mut self, rest: &str) -> Result<()> {
        let (target, json_str) = rest.split_once(' ').ok_or_else(|| {
            Error::BadRequest("Expected 'Configure <mod>.<option> <JSON>'".into())
        })?;
        let (node_name, opt_name) = split_port(target)?;
        let reg = agent_registry();
        if opt_name == "section" || !reg.node_options.iter().any(|o| o == opt_name) {
            return Err(Error::BadRequest(format!(
                "Unknown module option {opt_name}"
            )));
        }
        let val = parse_json_value(json_str)?;
        let node = self.nodes.get_mut(node_name).ok_or_else(|| {
            Error::BadRequest(format!(
                "Unknown module {node_name}. Add it before using it."
            ))
        })?;
        apply_configure(node, opt_name, &val)
    }

    fn handle_connect(&mut self, rest: &str) -> Result<()> {
        let (src_raw, dst_raw) = split_ci_once(rest, " to ")
            .ok_or_else(|| Error::BadRequest("Expected 'Connect <src> to <dst>'".into()))?;
        let src_type = self.resolve_output_type(src_raw.trim())?;
        let (dst_key, accepted) = self.resolve_input_types(dst_raw.trim())?;
        if !self.wired_inputs.insert(dst_key) {
            return Err(Error::BadRequest(format!(
                "Already connected to {}",
                dst_raw.trim()
            )));
        }
        if !accepted.iter().any(|t| t == &src_type) {
            return Err(Error::BadRequest(format!(
                "{} is {src_type}. {} accepts {}.",
                src_raw.trim(),
                dst_raw.trim(),
                accepted.join(" or ")
            )));
        }
        Ok(())
    }

    fn handle_map(&mut self, rest: &str) -> Result<()> {
        let (src_raw, after_to) = split_ci_once(rest, " to ")
            .ok_or_else(|| Error::BadRequest("Expected 'Map <src> to <dest> by <depth>'".into()))?;
        let (dst_raw, after_by) = split_ci_once(after_to, " by ")
            .ok_or_else(|| Error::BadRequest("Expected 'Map <src> to <dest> by <depth>'".into()))?;
        let src_type = self.resolve_output_type(src_raw.trim())?;
        if !SCALAR_TYPES.contains(&src_type.as_str()) {
            return Err(Error::BadRequest(format!(
                "Use a decoder before mapping {src_raw} ({src_type})"
            )));
        }
        let (dst_node, dst_param) = split_port(dst_raw.trim())?;
        let _ = self.resolve_param(dst_node, dst_param)?;
        let (depth_part, opts_json) = split_with_clause(after_by);
        let (depth_str, via_opt) = match split_ci_once(depth_part, " via ") {
            Some((d, v)) => (d.trim(), Some(v.trim())),
            None => (depth_part.trim(), None),
        };
        let depth = parse_number(depth_str)?;
        if !(-1.0..=1.0).contains(&depth) {
            return Err(Error::BadRequest("Map depth must be from -1 to 1".into()));
        }
        if let Some(via) = via_opt {
            let _ = self.resolve_output_type(via)?;
        }
        if let Some(opts) = opts_json {
            let obj = parse_json_object(opts, MOD_OPTIONS)?;
            if let Some(via_val) = obj.get("via").and_then(Value::as_str) {
                let _ = self.resolve_output_type(via_val)?;
            }
        }
        Ok(())
    }

    fn handle_automate(&mut self, rest: &str) -> Result<()> {
        let rest = rest.strip_prefix("scratch ").unwrap_or(rest);
        let (target, after_target) = rest
            .split_once(' ')
            .ok_or_else(|| Error::BadRequest("Invalid Automate command".into()))?;
        let (node_name, param_name) = split_port(target)?;
        let _ = self.resolve_param(node_name, param_name)?;
        let (shape, after_shape) = after_target
            .split_once(' ')
            .ok_or_else(|| Error::BadRequest("Invalid Automate command".into()))?;
        if !matches!(shape, "Linear" | "Smooth" | "Step") {
            return Err(Error::BadRequest(format!(
                "Automate shape must be Linear, Smooth, or Step (got {shape})"
            )));
        }
        let json_str = after_shape.strip_prefix("off ").unwrap_or(after_shape);
        let val = parse_json_value(json_str)?;
        validate_automate_points(&val)
    }

    fn handle_generate(&mut self, rest: &str) -> Result<()> {
        let (target, src) = split_ci_once(rest, " from ")
            .ok_or_else(|| Error::BadRequest("Expected 'Generate <kind> from <src>'".into()))?;
        let src_type = self.resolve_output_type(src.trim())?;
        let allowed: &[&str] = match target.trim().to_ascii_lowercase().as_str() {
            "event" => &["event"],
            "pitch" => &["pitch"],
            "gate" => &["gate", "trigger"],
            "velocity" => &["velocity", "cv"],
            other => {
                return Err(Error::BadRequest(format!(
                    "Unknown generator input {other}"
                )));
            }
        };
        if !allowed.contains(&src_type.as_str()) {
            return Err(Error::BadRequest(format!(
                "Invalid generator: {} produces {src_type}",
                src.trim()
            )));
        }
        Ok(())
    }

    fn resolve_output_type(&self, raw: &str) -> Result<String> {
        let canonical = canonical_source(raw);
        let (node_name, port) = split_port(&canonical)?;
        if let Some(ty) = builtin_source_output(node_name, port) {
            return Ok(ty.to_owned());
        }
        let node = self.nodes.get(node_name).ok_or_else(|| {
            Error::BadRequest(format!(
                "Unknown module {node_name}. Add it before using it."
            ))
        })?;
        dynamic_output_type(node, port, &self.sends)
            .ok_or_else(|| Error::BadRequest(format!("Unknown output {raw}")))
    }

    fn resolve_input_types(&self, raw: &str) -> Result<(String, Vec<String>)> {
        if raw == "instrument" {
            let key = match self.mode {
                RackMode::Fx => "fxout.In",
                RackMode::Pure | RackMode::KitBus => "instout.In",
                RackMode::Session => "strips.Main",
            };
            return Ok((key.to_owned(), vec!["audio".into(), "stereo".into()]));
        }
        if self.mode == RackMode::Fx && matches!(raw, "effect" | "return") {
            return Ok(("fxout.In".to_owned(), vec!["audio".into(), "stereo".into()]));
        }
        let (node_name, port) = split_port(raw)?;
        let node = self.nodes.get(node_name).ok_or_else(|| {
            Error::BadRequest(format!(
                "Unknown module {node_name}. Add it before using it."
            ))
        })?;
        let types = dynamic_input_types(
            node,
            port,
            &self.sends,
            &self.extra_channels,
            self.instrument_count,
        )
        .ok_or_else(|| Error::BadRequest(format!("Unknown input {raw}")))?;
        Ok((format!("{node_name}.{port}"), types))
    }

    fn resolve_param(&self, node_name: &str, param: &str) -> Result<ParamSpec> {
        let node = self.nodes.get(node_name).ok_or_else(|| {
            Error::BadRequest(format!(
                "Unknown module {node_name}. Add it before using it."
            ))
        })?;
        dynamic_param_spec(
            node,
            param,
            &self.sends,
            &self.extra_channels,
            self.instrument_count,
        )
        .ok_or_else(|| Error::BadRequest(format!("Unknown param {node_name}.{param}")))
    }
}

#[derive(Debug, Clone)]
struct ParamSpec {
    min: f64,
    max: f64,
    unit: String,
    integer: bool,
}

impl From<&ParamSchema> for ParamSpec {
    fn from(s: &ParamSchema) -> Self {
        Self {
            min: s.min,
            max: s.max,
            unit: s.unit.clone(),
            integer: s.integer,
        }
    }
}

impl NodeInstance {
    fn builtin(slug: &str) -> Self {
        Self {
            slug: slug.to_owned(),
            domain: None,
            seq_count: None,
            seq_reverse: false,
            seq_kind: None,
            bus_lanes: None,
        }
    }

    fn from_slug(slug: String) -> Self {
        Self {
            slug,
            domain: None,
            seq_count: None,
            seq_reverse: false,
            seq_kind: None,
            bus_lanes: None,
        }
    }
}

fn insert_builtin(nodes: &mut HashMap<String, NodeInstance>, slug: &str) {
    nodes.insert(slug.to_owned(), NodeInstance::builtin(slug));
}

fn is_bus_like(slug: &str) -> bool {
    matches!(slug, "bus" | "compin" | "compout")
}

fn default_bus_lanes(slug: &str) -> Vec<BusLaneSpec> {
    match slug {
        "compin" => vec![
            BusLaneSpec {
                inputs: 1,
                kind: "pitch".into(),
            },
            BusLaneSpec {
                inputs: 1,
                kind: "gate".into(),
            },
            BusLaneSpec {
                inputs: 2,
                kind: "audio".into(),
            },
        ],
        "compout" => vec![BusLaneSpec {
            inputs: 2,
            kind: "audio".into(),
        }],
        _ => vec![
            BusLaneSpec {
                inputs: 2,
                kind: "audio".into(),
            },
            BusLaneSpec {
                inputs: 2,
                kind: "audio".into(),
            },
        ],
    }
}

fn apply_configure(node: &mut NodeInstance, opt: &str, val: &Value) -> Result<()> {
    match (node.slug.as_str(), opt) {
        (_, "bypass") => validate_bool_opt(val, "bypass"),
        (_, "scope") => validate_scope_opt(val),
        (_, "desc") => validate_desc_opt(val),
        (_, "comp") => validate_comp_opt(val),
        ("bus" | "compin" | "compout", "lanes") => apply_bus_lanes(node, val),
        ("voiceselect", "domain") => apply_voiceselect_domain(node, val),
        (_, "seq") => apply_seq_configure(node, val),
        ("sampler", "sample") => validate_sampler_opt(val),
        _ => Ok(()),
    }
}

fn validate_desc_opt(val: &Value) -> Result<()> {
    match val.as_str() {
        Some(s) if s.chars().count() <= 40 => Ok(()),
        _ => Err(Error::BadRequest(
            "Configure desc must be a string up to 40 characters".into(),
        )),
    }
}

fn validate_comp_opt(val: &Value) -> Result<()> {
    match val.as_str() {
        Some(s) if !s.is_empty() && s.len() <= 48 => Ok(()),
        _ => Err(Error::BadRequest(
            "Configure comp must be a non-empty component id".into(),
        )),
    }
}

fn validate_bool_opt(val: &Value, opt: &str) -> Result<()> {
    if !val.is_boolean() {
        return Err(Error::BadRequest(format!(
            "Configure {opt} expects true or false"
        )));
    }
    Ok(())
}

fn validate_scope_opt(val: &Value) -> Result<()> {
    match val.as_str() {
        Some("auto" | "voice" | "shared") => Ok(()),
        _ => Err(Error::BadRequest(
            "Configure scope must be \"auto\", \"voice\", or \"shared\"".into(),
        )),
    }
}

fn apply_bus_lanes(node: &mut NodeInstance, val: &Value) -> Result<()> {
    let arr = val
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 8)
        .ok_or_else(|| Error::BadRequest("Invalid bus configuration".into()))?;
    let mut specs = Vec::with_capacity(arr.len());
    for item in arr {
        let inputs = item
            .get("inputs")
            .and_then(Value::as_u64)
            .filter(|&n| (1..=8).contains(&n))
            .ok_or_else(|| Error::BadRequest("Invalid bus configuration".into()))?;
        let kind = match item.get("kind") {
            None => "audio".to_owned(),
            Some(v) => match v.as_str() {
                Some(k @ ("audio" | "cv" | "pitch" | "gate" | "trigger" | "velocity")) => {
                    k.to_owned()
                }
                _ => return Err(Error::BadRequest("Invalid bus lane signal kind".into())),
            },
        };
        specs.push(BusLaneSpec {
            inputs: inputs as usize,
            kind,
        });
    }
    node.bus_lanes = Some(specs);
    Ok(())
}

fn apply_voiceselect_domain(node: &mut NodeInstance, val: &Value) -> Result<()> {
    let d = val
        .as_str()
        .ok_or_else(|| Error::BadRequest("Invalid voiceselect configuration".into()))?;
    node.domain = Some(d.to_owned());
    Ok(())
}

fn apply_seq_configure(node: &mut NodeInstance, val: &Value) -> Result<()> {
    let schema = agent_registry().modules.get(&node.slug);
    if !schema.is_some_and(|s| s.has_seq) {
        return Err(Error::BadRequest("Expected sequencer settings".into()));
    }
    let obj = val
        .as_object()
        .ok_or_else(|| Error::BadRequest("Expected sequencer settings".into()))?;
    if node.slug == "seqswitch" {
        if let Some(c) = obj.get("count").and_then(Value::as_u64) {
            if !(2..=8).contains(&c) {
                return Err(Error::BadRequest("Invalid seqswitch count".into()));
            }
            node.seq_count = Some(c as usize);
        }
        if let Some(rev) = obj.get("reverse").and_then(Value::as_bool) {
            node.seq_reverse = rev;
        }
        if let Some(k) = obj.get("kind").and_then(Value::as_str) {
            node.seq_kind = Some(k.to_owned());
        }
    }
    Ok(())
}

fn validate_sampler_opt(val: &Value) -> Result<()> {
    if let Some(n) = val.as_u64() {
        if n <= 7 {
            return Ok(());
        }
        return Err(Error::BadRequest("Invalid sampler configuration".into()));
    }
    if let Some(obj) = val.as_object() {
        if let Some(bank) = obj.get("bank").and_then(Value::as_str)
            && !agent_registry().sample_banks.contains_key(bank)
        {
            return Err(Error::BadRequest(format!("Unknown sample bank {bank}")));
        }
        return Ok(());
    }
    Err(Error::BadRequest("Invalid sampler configuration".into()))
}

fn dynamic_output_type(node: &NodeInstance, port: &str, sends: &HashSet<char>) -> Option<String> {
    if node.slug == "voiceselect" && port == "Out" {
        return Some(node.domain.clone().unwrap_or_else(|| "pitch".into()));
    }
    if is_bus_like(&node.slug) {
        return bus_output_type(node, port);
    }
    if node.slug == "seqswitch" {
        return seqswitch_output_type(node, port);
    }
    if node.slug == "strips" {
        return strips_output_type(port, sends);
    }
    agent_registry()
        .modules
        .get(&node.slug)
        .and_then(|s: &ModuleSchema| s.outputs.get(port).cloned())
}

fn strips_output_type(port: &str, sends: &HashSet<char>) -> Option<String> {
    let source_prefixes = ["Main", "Drums", "Inst2", "Inst3", "Inst4"];
    for prefix in source_prefixes {
        let Some(rest) = port.strip_prefix(prefix) else {
            continue;
        };
        if rest == "Dry" {
            return Some("stereo".into());
        }
        if rest.len() == 1
            && let Some(bus) = rest.chars().next()
            && sends.contains(&bus)
        {
            return Some("stereo".into());
        }
    }
    None
}

fn bus_output_type(node: &NodeInstance, port: &str) -> Option<String> {
    let defaults;
    let lanes = match node.bus_lanes.as_deref() {
        Some(l) => l,
        None => {
            defaults = default_bus_lanes(&node.slug);
            &defaults
        }
    };
    let rest = port.strip_prefix('L')?;
    if let Some(s) = rest.strip_suffix("Out") {
        let idx: usize = s.parse().ok()?;
        return lanes.get(idx.checked_sub(1)?).map(|l| l.kind.clone());
    }
    let idx: usize = rest.strip_suffix("Pair")?.parse().ok()?;
    (1..=lanes.len())
        .contains(&idx)
        .then(|| "stereo".to_owned())
}

fn seqswitch_output_type(node: &NodeInstance, port: &str) -> Option<String> {
    let kind = node.seq_kind.clone().unwrap_or_else(|| "audio".into());
    let count = node.seq_count.unwrap_or(4);
    if !node.seq_reverse {
        return (port == "Out").then_some(kind);
    }
    let idx: usize = port.strip_prefix("Out")?.parse().ok()?;
    (1..=count).contains(&idx).then_some(kind)
}

fn dynamic_input_types(
    node: &NodeInstance,
    port: &str,
    sends: &HashSet<char>,
    extra_channels: &HashSet<String>,
    instrument_count: u8,
) -> Option<Vec<String>> {
    if node.slug == "voiceselect" && port == "In" {
        return Some(vec![node.domain.clone().unwrap_or_else(|| "pitch".into())]);
    }
    if is_bus_like(&node.slug) {
        return bus_input_types(node, port);
    }
    if node.slug == "seqswitch" {
        return seqswitch_input_types(node, port);
    }
    if node.slug == "summer" {
        return summer_input_types(port, sends, extra_channels);
    }
    if matches!(node.slug.as_str(), "strips" | "sendin")
        && is_extra_inst_input(port, instrument_count)
    {
        return Some(vec!["audio".into(), "stereo".into()]);
    }
    agent_registry()
        .modules
        .get(&node.slug)
        .and_then(|s| s.inputs.get(port).cloned())
}

fn summer_input_types(
    port: &str,
    sends: &HashSet<char>,
    extra_channels: &HashSet<String>,
) -> Option<Vec<String>> {
    if matches!(port, "Main" | "Drums" | "Inst2" | "Inst3" | "Inst4") {
        return Some(vec!["stereo".into()]);
    }
    let is_send = port.len() == 1 && port.chars().next().is_some_and(|c| sends.contains(&c));
    if is_send || extra_channels.contains(port) {
        return Some(vec!["audio".into(), "stereo".into()]);
    }
    None
}

fn bus_input_types(node: &NodeInstance, port: &str) -> Option<Vec<String>> {
    let defaults;
    let lanes = match node.bus_lanes.as_deref() {
        Some(l) => l,
        None => {
            defaults = default_bus_lanes(&node.slug);
            &defaults
        }
    };
    let rest = port.strip_prefix('L')?;
    let (lane_str, in_str) = rest.split_once("In")?;
    let lane_idx: usize = lane_str.parse().ok()?;
    let in_idx: usize = in_str.parse().ok()?;
    let max_in = lanes.get(lane_idx.checked_sub(1)?)?.inputs;
    if !(1..=max_in).contains(&in_idx) {
        return None;
    }
    Some(
        [
            "audio", "stereo", "cv", "pitch", "gate", "trigger", "velocity",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect(),
    )
}

fn seqswitch_input_types(node: &NodeInstance, port: &str) -> Option<Vec<String>> {
    if let Some(base) = agent_registry()
        .modules
        .get("seqswitch")
        .and_then(|s| s.inputs.get(port))
        && !port.starts_with("In")
    {
        return Some(base.clone());
    }
    let kind = node.seq_kind.clone().unwrap_or_else(|| "audio".into());
    let count = node.seq_count.unwrap_or(4);
    if node.seq_reverse {
        return (port == "In").then(|| vec![kind]);
    }
    let idx: usize = port.strip_prefix("In")?.parse().ok()?;
    (1..=count).contains(&idx).then(|| vec![kind])
}

fn is_extra_inst_input(port: &str, instrument_count: u8) -> bool {
    let Some(num) = port.strip_prefix("Inst").and_then(|s| s.parse::<u8>().ok()) else {
        return false;
    };
    (2..=instrument_count.max(4)).contains(&num)
}

fn dynamic_param_spec(
    node: &NodeInstance,
    param: &str,
    sends: &HashSet<char>,
    extra_channels: &HashSet<String>,
    instrument_count: u8,
) -> Option<ParamSpec> {
    if is_bus_like(&node.slug) {
        return bus_param_spec(node, param);
    }
    if node.slug == "strips"
        && let Some(spec) = strips_dynamic_param(param, sends, instrument_count)
    {
        return Some(spec);
    }
    if node.slug == "summer"
        && let Some(spec) = summer_dynamic_param(param, sends, extra_channels)
    {
        return Some(spec);
    }
    agent_registry()
        .modules
        .get(&node.slug)
        .and_then(|s| s.params.get(param))
        .map(ParamSpec::from)
}

fn bus_param_spec(node: &NodeInstance, param: &str) -> Option<ParamSpec> {
    let defaults;
    let lanes = match node.bus_lanes.as_deref() {
        Some(l) => l,
        None => {
            defaults = default_bus_lanes(&node.slug);
            &defaults
        }
    };
    let idx: usize = param
        .strip_prefix('L')?
        .strip_suffix("Level")?
        .parse()
        .ok()?;
    (1..=lanes.len()).contains(&idx).then(|| ParamSpec {
        min: 0.0,
        max: 2.0,
        unit: "×".into(),
        integer: false,
    })
}

fn strips_dynamic_param(
    param: &str,
    sends: &HashSet<char>,
    instrument_count: u8,
) -> Option<ParamSpec> {
    if let Some(rest) = param.strip_prefix("Inst") {
        let digit = rest.chars().next()?;
        let num = digit.to_digit(10)? as u8;
        if !(2..=instrument_count.max(4)).contains(&num) {
            return None;
        }
        return strip_suffix_param(&rest[1..], sends);
    }
    if let Some(rest) = param
        .strip_prefix("Main")
        .or_else(|| param.strip_prefix("Drums"))
    {
        return strip_suffix_param(rest, sends);
    }
    None
}

fn strip_suffix_param(suffix: &str, sends: &HashSet<char>) -> Option<ParamSpec> {
    match suffix {
        "Vol" => Some(ParamSpec {
            min: 0.0,
            max: 2.0,
            unit: "fader".into(),
            integer: false,
        }),
        "Pan" => Some(ParamSpec {
            min: -1.0,
            max: 1.0,
            unit: "pan".into(),
            integer: false,
        }),
        _ => {
            let bus = suffix.strip_prefix("Send")?.chars().next()?;
            if suffix.len() == 5 && sends.contains(&bus) {
                Some(ParamSpec {
                    min: 0.0,
                    max: 1.0,
                    unit: "%".into(),
                    integer: false,
                })
            } else {
                None
            }
        }
    }
}

fn summer_dynamic_param(
    param: &str,
    sends: &HashSet<char>,
    extra_channels: &HashSet<String>,
) -> Option<ParamSpec> {
    let (prefix, is_vol) = if let Some(p) = param.strip_suffix("Vol") {
        (p, true)
    } else {
        let p = param.strip_suffix("Pan")?;
        (p, false)
    };
    let valid_send = prefix.len() == 1 && sends.contains(&prefix.chars().next()?);
    let valid_ch = extra_channels.contains(prefix)
        || matches!(prefix, "Main" | "Drums" | "Inst2" | "Inst3" | "Inst4");
    if !valid_send && !valid_ch {
        return None;
    }
    if is_vol {
        Some(ParamSpec {
            min: 0.0,
            max: 2.0,
            unit: "sendGain".into(),
            integer: false,
        })
    } else {
        Some(ParamSpec {
            min: -1.0,
            max: 1.0,
            unit: "pan".into(),
            integer: false,
        })
    }
}

fn builtin_source_output(node: &str, port: &str) -> Option<&'static str> {
    if node == "note" {
        return match port {
            "Pitch" => Some("pitch"),
            "Velocity" => Some("velocity"),
            "Gate" | "Slur" | "Staccato" | "Accent" => Some("gate"),
            "Trigger" => Some("trigger"),
            "Pressure" | "Timbre" | "Bend" | "Volume" => Some("cv"),
            _ => None,
        };
    }
    if let Some(pad_num) = node.strip_prefix("pad").and_then(|s| s.parse::<u8>().ok())
        && (1..=32).contains(&pad_num)
    {
        return match port {
            "Trigger" => Some("trigger"),
            "Gate" => Some("gate"),
            "Pitch" => Some("pitch"),
            "Velocity" => Some("velocity"),
            "Chance" | "Nudge" => Some("cv"),
            "Ratchets" | "Index" => Some("integer"),
            "Event" => Some("event"),
            _ => None,
        };
    }
    if matches!(node, "mainHeld" | "inst2Held" | "inst3Held" | "inst4Held") {
        return match port {
            "Pitch" => Some("pitch"),
            "Velocity" => Some("velocity"),
            "Gate" => Some("gate"),
            "Trigger" => Some("trigger"),
            _ => None,
        };
    }
    None
}

fn canonical_source(path: &str) -> String {
    if let Some((head, "Onset")) = path.split_once('.')
        && (head == "note"
            || head.starts_with("pad")
            || matches!(head, "mainHeld" | "inst2Held" | "inst3Held" | "inst4Held"))
    {
        return format!("{head}.Trigger");
    }
    path.to_owned()
}

fn validate_knob_value(spec: &ParamSpec, raw: &str) -> Result<()> {
    let text = parse_literal(raw)?;
    if let Some(norm_str) = text.strip_suffix(" normalized") {
        let p = parse_number(norm_str.trim())?;
        if !(0.0..=1.0).contains(&p) {
            return Err(Error::BadRequest(
                "Normalized values run from 0 to 1".into(),
            ));
        }
        return Ok(());
    }
    let val = parse_control_numeric(spec, &text)?;
    let eps = 1e-6;
    if val < spec.min - eps || val > spec.max + eps {
        return Err(Error::BadRequest(format!(
            "Value {val} outside range {}..{}",
            spec.min, spec.max
        )));
    }
    if spec.integer && (val - val.round()).abs() > 1e-6 {
        return Err(Error::BadRequest(format!(
            "Use a whole number from {} to {}",
            spec.min, spec.max
        )));
    }
    Ok(())
}

fn parse_control_numeric(spec: &ParamSpec, text: &str) -> Result<f64> {
    if let Some(list) = agent_registry().choices.get(&spec.unit)
        && let Some(idx) = list.iter().position(|s| s.eq_ignore_ascii_case(text))
    {
        return Ok(idx as f64);
    }
    if matches!(spec.unit.as_str(), "sendGain" | "fader")
        && let Some(db_str) = strip_ci_suffix(text, "dB")
    {
        let db = parse_number(db_str.trim())?;
        return Ok(10.0_f64.powf(db / 20.0));
    }
    if matches!(spec.unit.as_str(), "%" | "sendGain")
        && let Some(pct) = text.strip_suffix('%')
    {
        return Ok(parse_number(pct.trim())? / 100.0);
    }
    if !spec.unit.is_empty()
        && !matches!(spec.unit.as_str(), "%" | "fader" | "sendGain")
        && let Some(stripped) = text.strip_suffix(&spec.unit)
    {
        return parse_number(stripped.trim());
    }
    parse_number(text)
}

fn validate_automate_points(val: &Value) -> Result<()> {
    let points = if let Some(arr) = val.as_array() {
        arr
    } else if let Some(arr) = val.get("points").and_then(Value::as_array) {
        arr
    } else {
        return Err(Error::BadRequest(
            "Invalid patch data: automate points".into(),
        ));
    };
    if points.len() < 2 {
        return Err(Error::BadRequest(
            "Automate requires at least 2 points".into(),
        ));
    }
    let mut prev_t = -1.0_f64;
    for (idx, pt) in points.iter().enumerate() {
        let pair = pt
            .as_array()
            .filter(|a| a.len() == 2 || a.len() == 3)
            .ok_or_else(|| Error::BadRequest("Invalid automate point".into()))?;
        let t = pair[0]
            .as_f64()
            .ok_or_else(|| Error::BadRequest("Invalid automate time".into()))?;
        let y = pair[1]
            .as_f64()
            .ok_or_else(|| Error::BadRequest("Invalid automate position".into()))?;
        if !(0.0..=1.0).contains(&t) || !(0.0..=1.0).contains(&y) {
            return Err(Error::BadRequest("Automate point out of range".into()));
        }
        if idx == 0 && t != 0.0 {
            return Err(Error::BadRequest(
                "First automate point must be at time 0".into(),
            ));
        }
        if idx + 1 == points.len() && t != 1.0 {
            return Err(Error::BadRequest(
                "Last automate point must be at time 1".into(),
            ));
        }
        if idx > 0 && t <= prev_t {
            return Err(Error::BadRequest(
                "Automate times must strictly rise".into(),
            ));
        }
        prev_t = t;
    }
    Ok(())
}

fn parse_add_clause(rest: &str) -> Result<(String, String, Option<char>)> {
    let tokens: Vec<&str> = rest.split_whitespace().collect();
    if tokens.is_empty() {
        return Err(Error::BadRequest("Expected module code after Add".into()));
    }
    let slug = tokens[0].to_owned();
    let mut name = slug.clone();
    let mut section = None;
    let mut idx = 1;
    if tokens
        .get(idx)
        .is_some_and(|t| t.eq_ignore_ascii_case("as"))
    {
        let Some(&alias) = tokens.get(idx + 1) else {
            return Err(Error::BadRequest("Expected alias after 'as'".into()));
        };
        if !is_valid_alias(alias) {
            return Err(Error::BadRequest(format!("Invalid module name {alias}")));
        }
        name = alias.to_owned();
        idx += 2;
    }
    if tokens
        .get(idx)
        .is_some_and(|t| t.eq_ignore_ascii_case("in"))
    {
        let Some(&bus) = tokens.get(idx + 1) else {
            return Err(Error::BadRequest(
                "Expected send bus A, B, or C after 'in'".into(),
            ));
        };
        section = match bus {
            "A" => Some('A'),
            "B" => Some('B'),
            "C" => Some('C'),
            _ => return Err(Error::BadRequest(format!("Invalid send {bus}"))),
        };
        idx += 2;
    }
    if idx != tokens.len() {
        return Err(Error::BadRequest(format!(
            "Unexpected tokens in Add {rest}"
        )));
    }
    Ok((slug, name, section))
}

fn is_valid_alias(s: &str) -> bool {
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_alphabetic() && chars.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn is_reserved_name(name: &str) -> bool {
    if BUILTIN_RACK_NAMES.contains(&name) {
        return true;
    }
    if matches!(
        name,
        "Ain" | "Aout" | "Bin" | "Bout" | "Cin" | "Cout" | "mainHeld" | "constructor"
    ) {
        return true;
    }
    // Signal sources such as pad3.Trigger and inst2Held.Pitch.
    name.strip_prefix("pad")
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        || matches!(name, "inst2Held" | "inst3Held" | "inst4Held")
}

fn parse_voices(rest: &str) -> Result<()> {
    let n: u8 = rest
        .trim()
        .parse()
        .map_err(|_| Error::BadRequest("Unknown allocation mode".into()))?;
    if !matches!(n, 1 | 2 | 3 | 4 | 6 | 8) {
        return Err(Error::BadRequest(
            "Voices must be 1, 2, 3, 4, 6, or 8".into(),
        ));
    }
    Ok(())
}

fn parse_unison(rest: &str) -> Result<()> {
    let n: u8 = rest
        .trim()
        .parse()
        .map_err(|_| Error::BadRequest("Unknown allocation mode".into()))?;
    if !(1..=4).contains(&n) {
        return Err(Error::BadRequest("Unison must be 1..4".into()));
    }
    Ok(())
}

fn parse_voice_setting(rest: &str) -> Result<()> {
    let (key, val_str) = rest
        .split_once(' ')
        .ok_or_else(|| Error::BadRequest("Expected 'Voice <setting> <JSON>'".into()))?;
    if !VOICE_SETTINGS.contains(&key) {
        return Err(Error::BadRequest(format!("Unknown voice setting {key}")));
    }
    let val = parse_json_value(val_str)?;
    validate_voice_value(key, &val)
}

fn validate_voice_value(key: &str, val: &Value) -> Result<()> {
    match key {
        "legato" | "sleep" => validate_bool_opt(val, key),
        "steal" => match val.as_str() {
            Some("Oldest" | "Lowest" | "Quietest") => Ok(()),
            _ => Err(Error::BadRequest("Unknown allocation mode".into())),
        },
        "glide" => check_json_range(val, 0.0, 500.0),
        "detune" => check_json_range(val, 0.0, 60.0),
        "width" | "phase" => check_json_range(val, 0.0, 1.0),
        _ => Ok(()),
    }
}

fn check_json_range(val: &Value, min: f64, max: f64) -> Result<()> {
    let n = val
        .as_f64()
        .ok_or_else(|| Error::BadRequest("Setting outside supported range".into()))?;
    if !(min..=max).contains(&n) {
        return Err(Error::BadRequest("Setting outside supported range".into()));
    }
    Ok(())
}

fn parse_rack_extra(rest: &str) -> Result<()> {
    let (_, val_str) = rest
        .split_once(' ')
        .ok_or_else(|| Error::BadRequest("Invalid Rack command".into()))?;
    let _: Value = parse_json_value(val_str)?;
    Ok(())
}

// ── Music validation ────────────────────────────────────────────────────────

struct MusicValidator {
    full: bool,
    melody: bool,
    rhythm: bool,
    bars: u8,
    explicit_bars: bool,
    meter: String,
    active_track: usize,
    track_keys: BTreeMap<usize, Value>,
    track_orders: BTreeMap<usize, Vec<u8>>,
    track_patterns: BTreeMap<usize, HashSet<u8>>,
    track_has_plain_notes: HashSet<usize>,
    in_scratch_or_loop: bool,
    current_pattern: Option<u8>,
    drum_pad_count: usize,
    drum_order: Option<Vec<u8>>,
    drum_beats: HashSet<u8>,
    current_beat: Option<u8>,
    has_plain_drums: bool,
}

impl MusicValidator {
    fn new(kind: &str) -> Self {
        let full = matches!(kind, "project" | "sketch");
        Self {
            full,
            melody: full || kind == "notes",
            rhythm: full || kind == "drums",
            bars: 1,
            explicit_bars: false,
            meter: "4/4".to_owned(),
            active_track: 0,
            track_keys: BTreeMap::new(),
            track_orders: BTreeMap::new(),
            track_patterns: BTreeMap::new(),
            track_has_plain_notes: HashSet::new(),
            in_scratch_or_loop: false,
            current_pattern: None,
            drum_pad_count: 3,
            drum_order: None,
            drum_beats: HashSet::new(),
            current_beat: None,
            has_plain_drums: false,
        }
    }

    fn read_line(&mut self, line: &str) -> Result<bool> {
        if self.read_timing_line(line)? {
            return Ok(true);
        }
        if self.read_melody_line(line)? {
            return Ok(true);
        }
        self.read_drum_line(line)
    }

    fn read_timing_line(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "Bars ") {
            self.bars = parse_index(rest.trim(), 16)?;
            self.explicit_bars = true;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Meter ") {
            validate_meter(rest.trim())?;
            self.meter = rest.trim().to_owned();
            return Ok(true);
        }
        if !self.full {
            return Ok(false);
        }
        if let Some(rest) = strip_ci_prefix(line, "Tempo ") {
            let bpm = parse_number(rest.trim())?;
            if !(35.0..=250.0).contains(&bpm) {
                return Err(Error::BadRequest("Tempo must be 35..250".into()));
            }
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Swing ") {
            return validate_swing(rest).map(|_| true);
        }
        if let Some(rest) =
            strip_ci_prefix(line, "Loop bars ").or_else(|| strip_ci_prefix(line, "Loop bar "))
        {
            return validate_loop_bars(rest).map(|_| true);
        }
        if line.eq_ignore_ascii_case("Scratchpad") {
            self.in_scratch_or_loop = true;
            return Ok(true);
        }
        if line.eq_ignore_ascii_case("Stored loop")
            || strip_ci_prefix(line, "Stored loop with ").is_some()
        {
            if let Some(rest) = strip_ci_prefix(line, "Stored loop with ") {
                let _: Value = parse_json_value(rest)?;
            }
            self.in_scratch_or_loop = true;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Instrument ") {
            return self.handle_instrument_track(rest);
        }
        Ok(false)
    }

    fn handle_instrument_track(&mut self, rest: &str) -> Result<bool> {
        let trimmed = rest.trim();
        let num_str = trimmed
            .strip_suffix(" notes")
            .or_else(|| trimmed.strip_suffix(" Notes"))
            .unwrap_or(trimmed);
        if let Ok(num) = num_str.trim().parse::<usize>()
            && (2..=4).contains(&num)
        {
            self.active_track = num - 1;
            self.in_scratch_or_loop = false;
            self.current_pattern = None;
            return Ok(true);
        }
        Ok(false)
    }

    fn read_melody_line(&mut self, line: &str) -> Result<bool> {
        if !self.melody {
            return Ok(false);
        }
        if self.read_melody_meta(line)? {
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Instrument order ") {
            return self.handle_instrument_order(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Pattern ") {
            return self.handle_pattern(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Play ") {
            return self.handle_play(rest).map(|_| true);
        }
        Ok(false)
    }

    fn read_melody_meta(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "Notes ") {
            let _ = parse_literal(rest)?;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Key ") {
            let key = parse_key_spec(rest)?;
            self.track_keys.insert(self.active_track, key);
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Playback ") {
            validate_playback_mode(rest)?;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Phrase ") {
            let _: Value = parse_json_value(rest)?;
            return Ok(true);
        }
        if let Some(rest) =
            strip_ci_prefix(line, "Offset ").or_else(|| strip_ci_prefix(line, "Repeats "))
        {
            let _: u16 = rest
                .trim()
                .parse()
                .map_err(|_| Error::BadRequest("Expected whole number".into()))?;
            return Ok(true);
        }
        Ok(false)
    }

    fn handle_instrument_order(&mut self, rest: &str) -> Result<()> {
        if self.track_orders.contains_key(&self.active_track)
            || self.track_has_plain_notes.contains(&self.active_track)
        {
            return Err(Error::BadRequest(
                "Set the instrument order once before the patterns".into(),
            ));
        }
        self.track_orders
            .insert(self.active_track, parse_order(rest)?);
        self.current_pattern = None;
        self.in_scratch_or_loop = false;
        Ok(())
    }

    fn handle_pattern(&mut self, rest: &str) -> Result<()> {
        if !self.track_orders.contains_key(&self.active_track) {
            return Err(Error::BadRequest("Declare Instrument order first".into()));
        }
        let pat = parse_index(rest.trim(), 16)?;
        self.track_patterns
            .entry(self.active_track)
            .or_default()
            .insert(pat);
        self.current_pattern = Some(pat);
        self.in_scratch_or_loop = false;
        Ok(())
    }

    fn handle_play(&mut self, rest: &str) -> Result<()> {
        if !self.in_scratch_or_loop
            && self.track_orders.contains_key(&self.active_track)
            && self.current_pattern.is_none()
        {
            return Err(Error::BadRequest(
                "Use Pattern after declaring Instrument order".into(),
            ));
        }
        let (pitch_str, after_at) = split_ci_once(rest, " at ").ok_or_else(|| {
            Error::BadRequest("Expected 'Play <pitch> at <time> for <len>'".into())
        })?;
        let (time_str, after_for) = split_ci_once(after_at, " for ").ok_or_else(|| {
            Error::BadRequest("Expected 'Play <pitch> at <time> for <len>'".into())
        })?;
        let (dur_str, mods_str) = match after_for.trim().split_once(' ') {
            Some((d, m)) => (d, m),
            None => (after_for.trim(), ""),
        };
        let p = parse_pitch(pitch_str.trim())?;
        let _ = parse_time(time_str.trim())?;
        let d = parse_time(dur_str.trim())?;
        if !(0.0..=127.0).contains(&p) || d <= 0.0 {
            return Err(Error::BadRequest(
                "Check pitch, duration and velocity (0-1)".into(),
            ));
        }
        validate_note_modifiers(mods_str)?;
        if !self.in_scratch_or_loop && !self.track_orders.contains_key(&self.active_track) {
            self.track_has_plain_notes.insert(self.active_track);
        }
        Ok(())
    }

    fn read_drum_line(&mut self, line: &str) -> Result<bool> {
        if !self.rhythm {
            return Ok(false);
        }
        if let Some(rest) = strip_ci_prefix(line, "Drums ") {
            let _ = parse_literal(rest)?;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Pad ") {
            return self.handle_music_pad(rest).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Drum order ") {
            if self.has_plain_drums || self.drum_order.is_some() {
                return Err(Error::BadRequest(
                    "Set the drum order once before beats".into(),
                ));
            }
            self.drum_order = Some(parse_order(rest)?);
            self.current_beat = None;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Beat ") {
            if self.drum_order.is_none() {
                return Err(Error::BadRequest("Declare Drum order first".into()));
            }
            let beat = parse_index(rest.trim(), 16)?;
            self.drum_beats.insert(beat);
            self.current_beat = Some(beat);
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Hits ") {
            return self.handle_hits(rest, true).map(|_| true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Hit ") {
            return self.handle_hits(rest, false).map(|_| true);
        }
        Ok(false)
    }

    fn handle_music_pad(&mut self, rest: &str) -> Result<()> {
        let (num_str, after_plays) = split_ci_once(rest, " plays ").ok_or_else(|| {
            Error::BadRequest("Expected 'Pad <n> plays <sound> on <grid>'".into())
        })?;
        let (sound_str, after_on) = split_ci_once(after_plays, " on ").ok_or_else(|| {
            Error::BadRequest("Expected 'Pad <n> plays <sound> on <grid>'".into())
        })?;
        let pad_idx = usize::from(parse_index(num_str.trim(), 32)?) - 1;
        let (grid_part, opts_json) = split_with_clause(after_on);
        let reg = agent_registry();
        if !reg
            .drum_sounds
            .iter()
            .any(|s| s.eq_ignore_ascii_case(sound_str.trim()))
            || !reg.drum_grids.iter().any(|g| g == grid_part.trim())
        {
            return Err(Error::BadRequest("Unknown pad sound or grid".into()));
        }
        if pad_idx > self.drum_pad_count {
            return Err(Error::BadRequest("Add pads in order".into()));
        }
        if pad_idx == self.drum_pad_count {
            self.drum_pad_count += 1;
        }
        if let Some(opts) = opts_json {
            let _ = parse_json_object(opts, PAD_MUSIC_KEYS)?;
        }
        Ok(())
    }

    fn handle_hits(&mut self, rest: &str, many: bool) -> Result<()> {
        let (pad_str, after_at) = split_ci_once(rest, " at ")
            .ok_or_else(|| Error::BadRequest("Expected 'Hit(s) <pad> at <time>'".into()))?;
        let pad = usize::from(parse_index(pad_str.trim(), 32)?);
        if pad > self.drum_pad_count {
            return Err(Error::BadRequest(format!(
                "Pad {pad} out of range (have {} pads)",
                self.drum_pad_count
            )));
        }
        if self.drum_order.is_some() && self.current_beat.is_none() {
            return Err(Error::BadRequest(
                "Use Beat after declaring Drum order".into(),
            ));
        }
        if self.drum_order.is_none() {
            self.has_plain_drums = true;
        }
        if many {
            for tok in after_at.split_whitespace() {
                validate_drum_time(tok)?;
            }
            return Ok(());
        }
        let mut parts = after_at.trim().splitn(2, char::is_whitespace);
        let pos = parts
            .next()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| Error::BadRequest("Expected drum hit time".into()))?;
        validate_drum_time(pos)?;
        if let Some(opts) = parts.next() {
            validate_hit_modifiers(opts)?;
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<()> {
        if !self.explicit_bars {
            for order in self.track_orders.values() {
                self.bars = self.bars.max(order.len() as u8);
            }
            if let Some(order) = &self.drum_order {
                self.bars = self.bars.max(order.len() as u8);
            }
        }
        for (track, order) in &self.track_orders {
            if order.len() < usize::from(self.bars) {
                return Err(Error::BadRequest(
                    "Provide an order number for every bar. Use 0 for rests.".into(),
                ));
            }
            let pats = self.track_patterns.get(track);
            for &n in order {
                if n != 0 && !pats.is_some_and(|set| set.contains(&n)) {
                    return Err(Error::BadRequest(format!("Missing Pattern {n}")));
                }
            }
        }
        if let Some(order) = &self.drum_order {
            if order.len() < usize::from(self.bars) {
                return Err(Error::BadRequest(
                    "Provide an order number for every bar. Use 0 for rests.".into(),
                ));
            }
            for &n in order {
                if n != 0 && !self.drum_beats.contains(&n) {
                    return Err(Error::BadRequest(format!("Missing Beat {n}")));
                }
            }
        }
        Ok(())
    }
}

// ── Top-level document parser ───────────────────────────────────────────────

enum DocPhase {
    Header,
    ProjectHeader,
    Rack,
    Music,
    Kit,
}

enum ActiveRackSlot {
    MainPatch,
    AltPatch,
    ExtraInstrument(u8),
    KitPad(usize),
    KitBus,
}

struct DocParser {
    kind: String,
    kind_code: i16,
    name: String,
    phase: DocPhase,
    has_patch: bool,
    has_alt_patch: bool,
    has_sketch: bool,
    has_kit: bool,
    instrument_count: u8,
    rack: Option<RackValidator>,
    rack_slot: Option<ActiveRackSlot>,
    rack_name: String,
    rack_lines: Vec<String>,
    music: Option<MusicValidator>,
    sections: ParsedSections,
}

impl DocParser {
    fn new() -> Self {
        Self {
            kind: String::new(),
            kind_code: 0,
            name: String::new(),
            phase: DocPhase::Header,
            has_patch: false,
            has_alt_patch: false,
            has_sketch: false,
            has_kit: false,
            instrument_count: 1,
            rack: None,
            rack_slot: None,
            rack_name: String::new(),
            rack_lines: Vec::new(),
            music: None,
            sections: ParsedSections {
                bars: 1,
                meter: "4/4".to_owned(),
                ..Default::default()
            },
        }
    }

    fn flush_rack(&mut self) {
        let (Some(slot), Some(val)) = (self.rack_slot.take(), self.rack.take()) else {
            return;
        };
        let sec = RackSection {
            name: std::mem::take(&mut self.rack_name),
            lines: std::mem::take(&mut self.rack_lines),
            send_modules: val.send_modules,
            user_module_slugs: val.user_module_slugs,
        };
        match slot {
            ActiveRackSlot::MainPatch => self.sections.main_patch = Some(sec),
            ActiveRackSlot::AltPatch => self.sections.alt_patch = Some(sec),
            ActiveRackSlot::ExtraInstrument(num) => {
                self.sections.extra_instruments.push((num, sec));
            }
            ActiveRackSlot::KitPad(idx) => {
                if let Some(pad) = self.sections.kit_pads.get_mut(idx) {
                    pad.rack = sec;
                }
            }
            ActiveRackSlot::KitBus => self.sections.kit_bus = Some(sec),
        }
    }

    fn start_rack(&mut self, slot: ActiveRackSlot, name: String, mode: RackMode) {
        self.flush_rack();
        self.rack_slot = Some(slot);
        self.rack_name = name;
        self.rack_lines.clear();
        self.rack = Some(RackValidator::new(mode, self.instrument_count));
        self.phase = DocPhase::Rack;
    }

    fn feed_line(&mut self, line: &str) -> Result<()> {
        if matches!(self.phase, DocPhase::Header) {
            return self.parse_header(line);
        }
        if self.kind == "project"
            && self.has_sketch
            && !self.has_kit
            && let Some(rest) = strip_ci_prefix(line, "Kit ")
        {
            self.sections.kit_name = Some(parse_literal(rest)?);
            self.has_kit = true;
            self.phase = DocPhase::Kit;
            return Ok(());
        }
        if self.has_kit {
            return self.feed_kit_line(line);
        }
        if self.kind == "project" && self.try_project_directive(line)? {
            return Ok(());
        }
        match self.phase {
            DocPhase::Rack => self.feed_rack_line(line),
            DocPhase::Music => self.feed_music_line(line),
            _ => Err(Error::BadRequest(format!(
                "Unknown command \"{}\"",
                &line[..line.len().min(75)]
            ))),
        }
    }

    fn parse_header(&mut self, line: &str) -> Result<()> {
        let rest = strip_ci_prefix(line, "Voltaflora ").ok_or_else(|| {
            Error::BadRequest(
                "Start with Voltaflora patch 1 \"Name\" or a project, fx, kit, sketch, notes, or drums header".into(),
            )
        })?;
        let (kind_raw, after_kind) = rest
            .split_once(' ')
            .ok_or_else(|| Error::BadRequest("Invalid Voltaflora header".into()))?;
        let (ver, title_raw) = after_kind
            .trim_start()
            .split_once(' ')
            .ok_or_else(|| Error::BadRequest("Invalid Voltaflora header".into()))?;
        if ver != "1" {
            return Err(Error::BadRequest("Expected format version 1".into()));
        }
        let kind = kind_raw.to_ascii_lowercase();
        let kc = kind_code(&kind)
            .ok_or_else(|| Error::BadRequest(format!("Unknown document kind {kind}")))?;
        let name = parse_literal(title_raw)?;
        if name.trim().is_empty() || name.chars().count() > 96 {
            return Err(Error::BadRequest("Use a name with 1-96 characters".into()));
        }
        self.kind = kind.clone();
        self.kind_code = kc;
        self.name = name.clone();
        match kind.as_str() {
            "patch" => self.start_rack(ActiveRackSlot::MainPatch, name, RackMode::Session),
            "fx" => self.start_rack(ActiveRackSlot::MainPatch, name, RackMode::Fx),
            "kit" => {
                self.has_kit = true;
                self.sections.kit_name = Some(name);
                self.phase = DocPhase::Kit;
            }
            "project" => {
                self.music = Some(MusicValidator::new("project"));
                self.phase = DocPhase::ProjectHeader;
            }
            _ => {
                self.music = Some(MusicValidator::new(&kind));
                self.phase = DocPhase::Music;
            }
        }
        Ok(())
    }

    fn try_project_directive(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "Master volume ") {
            let v = parse_number(rest.trim())?;
            if !(0.0..=1.0).contains(&v) {
                return Err(Error::BadRequest("Master volume must be 0..1".into()));
            }
            return Ok(true);
        }
        if let Some(rest) = line.strip_prefix("Active bank ") {
            if !matches!(rest.trim(), "A" | "B") {
                return Err(Error::BadRequest("Active bank must be A or B".into()));
            }
            return Ok(true);
        }
        Ok(!self.has_sketch && self.try_project_section_header(line)?)
    }

    fn try_project_section_header(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "Instruments ") {
            let n: u8 = rest
                .trim()
                .parse()
                .map_err(|_| Error::BadRequest("Instruments must be 2..4".into()))?;
            if !(2..=4).contains(&n) {
                return Err(Error::BadRequest("Instruments must be 2..4".into()));
            }
            self.instrument_count = n;
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Patch ") {
            if self.has_patch {
                return Err(Error::BadRequest(
                    "Declare the main patch once before the sketch".into(),
                ));
            }
            self.has_patch = true;
            let name = parse_literal(rest)?;
            self.start_rack(ActiveRackSlot::MainPatch, name, RackMode::Session);
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Alternate patch ") {
            if !self.has_patch || self.has_alt_patch {
                return Err(Error::BadRequest(
                    "Declare the alternate after the main patch".into(),
                ));
            }
            self.has_alt_patch = true;
            let name = parse_literal(rest)?;
            self.start_rack(ActiveRackSlot::AltPatch, name, RackMode::Session);
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Sketch ") {
            if !self.has_patch {
                return Err(Error::BadRequest(
                    "Declare the sketch once after the patch".into(),
                ));
            }
            self.flush_rack();
            self.has_sketch = true;
            self.sections.sketch_name = Some(parse_literal(rest)?);
            self.phase = DocPhase::Music;
            return Ok(true);
        }
        self.try_extra_instrument_header(line)
    }

    fn try_extra_instrument_header(&mut self, line: &str) -> Result<bool> {
        if let Some(rest) = strip_ci_prefix(line, "Instrument ") {
            let (num_str, tail) = rest
                .split_once(' ')
                .ok_or_else(|| Error::BadRequest("Invalid Instrument header".into()))?;
            let num: u8 = num_str
                .parse()
                .map_err(|_| Error::BadRequest("Instrument number must be 2..4".into()))?;
            if !(2..=4).contains(&num) {
                return Err(Error::BadRequest("Instrument number must be 2..4".into()));
            }
            if let Some(bank) = strip_ci_prefix(tail.trim(), "bank ") {
                if !matches!(bank.trim(), "A" | "B") {
                    return Err(Error::BadRequest("Instrument bank must be A or B".into()));
                }
                self.instrument_count = self.instrument_count.max(num);
                return Ok(true);
            }
            self.instrument_count = self.instrument_count.max(num);
            let name = parse_literal(tail)?;
            self.start_rack(ActiveRackSlot::ExtraInstrument(num), name, RackMode::Pure);
            return Ok(true);
        }
        if let Some(rest) = strip_ci_prefix(line, "Alternate instrument ") {
            let (num_str, tail) = rest
                .split_once(' ')
                .ok_or_else(|| Error::BadRequest("Invalid Alternate instrument header".into()))?;
            let num: u8 = num_str
                .parse()
                .map_err(|_| Error::BadRequest("Instrument number must be 2..4".into()))?;
            if !(2..=4).contains(&num) {
                return Err(Error::BadRequest("Instrument number must be 2..4".into()));
            }
            let name = parse_literal(tail)?;
            self.start_rack(
                ActiveRackSlot::ExtraInstrument(num + 10),
                name,
                RackMode::Pure,
            );
            return Ok(true);
        }
        Ok(false)
    }

    fn feed_kit_line(&mut self, line: &str) -> Result<()> {
        if let Some(rest) = strip_ci_prefix(line, "Pad ") {
            let (num_str, json_str) = rest
                .split_once(' ')
                .ok_or_else(|| Error::BadRequest("Expected 'Pad <n> <JSON>'".into()))?;
            let num = usize::from(parse_index(num_str, 32)?);
            if num != self.sections.kit_pads.len() + 1 || self.sections.kit_bus.is_some() {
                return Err(Error::BadRequest(
                    "Number pads consecutively before the bus".into(),
                ));
            }
            let val = parse_json_value(json_str)?;
            let name = val
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Pad")
                .to_owned();
            let slot_idx = self.sections.kit_pads.len();
            self.sections.kit_pads.push(PadSection {
                slot: slot_idx as u8,
                name: name.clone(),
                header_json: json_str.trim().to_owned(),
                rack: RackSection {
                    name: name.clone(),
                    lines: Vec::new(),
                    send_modules: BTreeMap::new(),
                    user_module_slugs: Vec::new(),
                },
            });
            self.start_rack(ActiveRackSlot::KitPad(slot_idx), name, RackMode::Session);
            return Ok(());
        }
        if let Some(rest) = strip_ci_prefix(line, "Kit bus ") {
            if self.sections.kit_bus.is_some()
                || matches!(self.rack_slot, Some(ActiveRackSlot::KitBus))
            {
                return Err(Error::BadRequest("Duplicate bus".into()));
            }
            let name = parse_literal(rest)?;
            self.start_rack(ActiveRackSlot::KitBus, name, RackMode::KitBus);
            return Ok(());
        }
        if self.rack.is_some() {
            return self.feed_rack_line(line);
        }
        Err(Error::BadRequest(
            "Expected Pad, Kit bus, or a rack command".into(),
        ))
    }

    fn feed_rack_line(&mut self, line: &str) -> Result<()> {
        let handled = self.rack.as_mut().expect("rack active").read_line(line)?;
        if !handled {
            return Err(Error::BadRequest(format!(
                "Unknown rack command \"{}\"",
                &line[..line.len().min(75)]
            )));
        }
        self.rack_lines.push(line.to_owned());
        Ok(())
    }

    fn feed_music_line(&mut self, line: &str) -> Result<()> {
        let handled = self.music.as_mut().expect("music active").read_line(line)?;
        if !handled {
            return Err(Error::BadRequest(format!(
                "Unknown music command \"{}\"",
                &line[..line.len().min(75)]
            )));
        }
        self.sections.sketch_lines.push(line.to_owned());
        Ok(())
    }

    fn can_start_rig(&self) -> bool {
        self.kind == "project" && self.has_sketch
    }

    fn finish(
        mut self,
        normalized_text: String,
        rig_entries: &[RigLineEntry],
    ) -> Result<ParsedDocument> {
        if matches!(self.phase, DocPhase::Header) {
            return Err(Error::BadRequest(
                "Paste a Voltaflora document first.".into(),
            ));
        }
        self.flush_rack();
        if self.kind == "project" && (!self.has_patch || !self.has_sketch) {
            return Err(Error::BadRequest(
                "A project needs both Patch and Sketch sections.".into(),
            ));
        }
        if let Some(mut music) = self.music.take() {
            music.finish()?;
            self.sections.bars = music.bars;
            self.sections.meter = music.meter;
            self.sections.key = music.track_keys.get(&0).cloned();
            self.sections.track_keys = music.track_keys;
        }
        if self.has_kit && (self.sections.kit_pads.is_empty() || self.sections.kit_bus.is_none()) {
            return Err(Error::BadRequest("A kit needs pads and a Kit bus".into()));
        }
        if !rig_entries.is_empty() {
            self.sections.rig = Some(rig_parser::parse_and_validate_rig(rig_entries)?);
        }
        Ok(ParsedDocument {
            kind: self.kind,
            kind_code: self.kind_code,
            name: self.name,
            normalized_text,
            sections: self.sections,
        })
    }
}

pub fn parse_and_validate_agent_text(raw: &str) -> Result<ParsedDocument> {
    if raw.len() > MAX_RAW_TEXT_BYTES {
        return Err(Error::BadRequest("Agent text exceeds 1 MiB limit".into()));
    }
    if raw.contains("\"data:audio/") {
        return Err(Error::BadRequest(
            "Embedded PCM audio data URLs cannot be uploaded to the catalog.".into(),
        ));
    }
    let stripped = strip_markdown_fence(raw.trim());
    let mut parser = DocParser::new();
    let mut rig_entries = Vec::new();
    let mut in_rig = false;
    for (idx, raw_line) in stripped.lines().enumerate() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if !in_rig && parser.can_start_rig() && rig_parser::is_rig_header(line) {
            in_rig = true;
        }
        if in_rig {
            rig_entries.push(RigLineEntry {
                line_num: idx + 1,
                text: line.to_owned(),
            });
            continue;
        }
        parser
            .feed_line(line)
            .map_err(|e| Error::BadRequest(format!("Line {} · {e}", idx + 1)))?;
    }
    let mut normalized = stripped.to_owned();
    if !normalized.ends_with('\n') {
        normalized.push('\n');
    }
    parser.finish(normalized, &rig_entries)
}

// ── Shared parsing helpers ──────────────────────────────────────────────────

fn strip_markdown_fence(src: &str) -> &str {
    let Some(rest) = src.strip_prefix("```") else {
        return src;
    };
    let Some((_, body)) = rest.split_once('\n') else {
        return src;
    };
    body.strip_suffix("\n```")
        .or_else(|| body.strip_suffix("```"))
        .unwrap_or(src)
}

pub(crate) fn strip_ci_prefix<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.is_char_boundary(prefix.len()) && s[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&s[prefix.len()..])
    } else {
        None
    }
}

fn strip_ci_suffix<'a>(s: &'a str, suffix: &str) -> Option<&'a str> {
    if let Some(start) = s.len().checked_sub(suffix.len())
        && s.is_char_boundary(start)
        && s[start..].eq_ignore_ascii_case(suffix)
    {
        Some(&s[..start])
    } else {
        None
    }
}

fn split_ci_once<'a>(s: &'a str, needle: &str) -> Option<(&'a str, &'a str)> {
    let lower = s.to_ascii_lowercase();
    let idx = lower.find(&needle.to_ascii_lowercase())?;
    Some((&s[..idx], &s[idx + needle.len()..]))
}

fn split_with_clause(s: &str) -> (&str, Option<&str>) {
    if let Some((left, _)) = split_ci_once(s, " with {") {
        let brace_pos = left.len() + " with ".len();
        (left, Some(&s[brace_pos..]))
    } else {
        (s, None)
    }
}

fn split_port(s: &str) -> Result<(&str, &str)> {
    let (node, rest) = s
        .split_once('.')
        .ok_or_else(|| Error::BadRequest(format!("Expected module.port, got {s}")))?;
    if node.is_empty() || rest.is_empty() || rest.contains('.') {
        return Err(Error::BadRequest(format!("Expected module.port, got {s}")));
    }
    Ok((node, rest))
}

pub(crate) fn parse_literal(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.starts_with('"') {
        serde_json::from_str::<String>(trimmed)
            .map_err(|e| Error::BadRequest(format!("Invalid quoted string: {e}")))
    } else {
        Ok(trimmed.to_owned())
    }
}

fn parse_json_value(raw: &str) -> Result<Value> {
    serde_json::from_str(raw.trim()).map_err(|e| Error::BadRequest(format!("Invalid JSON: {e}")))
}

fn parse_json_object(raw: &str, allowed: &[&str]) -> Result<serde_json::Map<String, Value>> {
    let val = parse_json_value(raw)?;
    let obj = val
        .as_object()
        .ok_or_else(|| Error::BadRequest("Expected a JSON object after \"with\"".into()))?;
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(Error::BadRequest(format!("Unknown option {key}")));
        }
    }
    Ok(obj.clone())
}

fn parse_number(s: &str) -> Result<f64> {
    let n: f64 = s
        .trim()
        .parse()
        .map_err(|_| Error::BadRequest(format!("Expected a number, got {s}")))?;
    if !n.is_finite() {
        return Err(Error::BadRequest(format!(
            "Expected a finite number, got {s}"
        )));
    }
    Ok(n)
}

fn parse_index(s: &str, max: u8) -> Result<u8> {
    let n: u8 = s
        .trim()
        .parse()
        .map_err(|_| Error::BadRequest(format!("Use an index from 1 to {max}")))?;
    if n < 1 || n > max {
        return Err(Error::BadRequest(format!("Use an index from 1 to {max}")));
    }
    Ok(n)
}

fn parse_order(rest: &str) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    for tok in rest.split_whitespace() {
        if tok == "0" {
            out.push(0);
        } else {
            out.push(parse_index(tok, 16)?);
        }
    }
    if out.is_empty() || out.len() > 16 {
        return Err(Error::BadRequest("Maximum order length is 16 bars".into()));
    }
    Ok(out)
}

fn parse_time(s: &str) -> Result<f64> {
    if let Some((num_s, den_s)) = s.split_once('/') {
        let num = parse_number(num_s)?;
        let den = parse_number(den_s)?;
        if num < 0.0 || den <= 0.0 {
            return Err(Error::BadRequest("Expected a nonnegative time".into()));
        }
        return Ok(num / den);
    }
    let v = parse_number(s)?;
    if v < 0.0 {
        return Err(Error::BadRequest("Expected a nonnegative time".into()));
    }
    Ok(v)
}

fn parse_pitch(s: &str) -> Result<f64> {
    if let Ok(n) = s.parse::<f64>()
        && n.is_finite()
        && n >= 0.0
    {
        return Ok(n);
    }
    let bytes = s.as_bytes();
    if bytes.len() < 2 {
        return Err(Error::BadRequest(
            "Use C4, F#3, Bb5, E4-50c or a MIDI note number".into(),
        ));
    }
    let base_semi: i32 = match bytes[0].to_ascii_uppercase() {
        b'C' => 0,
        b'D' => 2,
        b'E' => 4,
        b'F' => 5,
        b'G' => 7,
        b'A' => 9,
        b'B' => 11,
        _ => {
            return Err(Error::BadRequest(
                "Use C4, F#3, Bb5, E4-50c or a MIDI note number".into(),
            ));
        }
    };
    let mut rest = &s[1..];
    let acc: i32 = if let Some(r) = rest.strip_prefix('#').or_else(|| rest.strip_prefix('♯')) {
        rest = r;
        1
    } else if let Some(r) = rest.strip_prefix('b').or_else(|| rest.strip_prefix('♭')) {
        rest = r;
        -1
    } else {
        0
    };
    let (oct_str, cents) = split_cents(rest)?;
    let oct: i32 = oct_str
        .parse()
        .map_err(|_| Error::BadRequest("Use C4, F#3, Bb5, E4-50c or a MIDI note number".into()))?;
    Ok(f64::from((oct + 1) * 12 + base_semi + acc) + cents / 100.0)
}

fn split_cents(s: &str) -> Result<(&str, f64)> {
    if let Some(without_c) = strip_ci_suffix(s, "c")
        && let Some(pos) = without_c.rfind(['+', '-'])
        && pos > 0
    {
        let cents = parse_number(&without_c[pos..])?;
        return Ok((&without_c[..pos], cents));
    }
    Ok((s, 0.0))
}

fn validate_playback_mode(rest: &str) -> Result<()> {
    if !matches!(
        rest.trim().to_ascii_lowercase().as_str(),
        "clip" | "generator"
    ) {
        return Err(Error::BadRequest(
            "Playback must be clip or generator".into(),
        ));
    }
    Ok(())
}

pub(crate) fn parse_root_pc(raw: &str) -> Result<u8> {
    let trimmed = raw.trim();
    if !trimmed.is_empty() && trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return trimmed
            .parse::<u8>()
            .ok()
            .filter(|&n| n <= 11)
            .ok_or_else(|| Error::BadRequest(format!("Invalid key root {raw}")));
    }
    let normalized = trimmed
        .replace('♯', "#")
        .replace('♭', "b")
        .to_ascii_lowercase();
    match normalized.as_str() {
        "c" | "b#" => Ok(0),
        "c#" | "db" => Ok(1),
        "d" => Ok(2),
        "d#" | "eb" => Ok(3),
        "e" | "fb" => Ok(4),
        "f" | "e#" => Ok(5),
        "f#" | "gb" => Ok(6),
        "g" => Ok(7),
        "g#" | "ab" => Ok(8),
        "a" => Ok(9),
        "a#" | "bb" => Ok(10),
        "b" | "cb" => Ok(11),
        _ => Err(Error::BadRequest(format!("Invalid key root {raw}"))),
    }
}

fn parse_key_spec(raw: &str) -> Result<Value> {
    let trimmed = raw.trim();
    let (root_tok, scale_raw) = trimmed
        .split_once(char::is_whitespace)
        .ok_or_else(|| Error::BadRequest("Expected 'Key <Root> <Scale>'".into()))?;
    let root = parse_root_pc(root_tok)?;
    let scale = scale_raw.trim();
    if !agent_registry().scales.iter().any(|s| s == scale) {
        return Err(Error::BadRequest(format!("Unknown scale \"{scale}\"")));
    }
    Ok(serde_json::json!({ "root": root, "scale": scale }))
}

fn validate_meter(raw: &str) -> Result<()> {
    let (num_s, den_s) = raw
        .split_once('/')
        .ok_or_else(|| Error::BadRequest("Expected Meter <beats>/<unit>".into()))?;
    let num: u8 = parse_index(num_s, 16)?;
    let den: u8 = den_s
        .trim()
        .parse()
        .map_err(|_| Error::BadRequest("Meter unit must be 2, 4, 8, or 16".into()))?;
    if num == 0 || !matches!(den, 2 | 4 | 8 | 16) {
        return Err(Error::BadRequest(
            "Meter unit must be 2, 4, 8, or 16".into(),
        ));
    }
    Ok(())
}

fn validate_swing(rest: &str) -> Result<()> {
    let (feel_raw, amt_raw) = split_ci_once(rest, " at ")
        .ok_or_else(|| Error::BadRequest("Expected 'Swing \"<feel>\" at <amount>'".into()))?;
    let feel = parse_literal(feel_raw)?;
    if !agent_registry().swing_feels.iter().any(|f| f == &feel) {
        return Err(Error::BadRequest(format!("Unknown swing feel {feel}")));
    }
    let amt = parse_number(amt_raw.trim().trim_end_matches('%'))?;
    if !(0.0..=100.0).contains(&amt) {
        return Err(Error::BadRequest("Swing amount must be 0..100".into()));
    }
    Ok(())
}

fn validate_loop_bars(rest: &str) -> Result<()> {
    let (a, b) = split_ci_once(rest, " to ")
        .ok_or_else(|| Error::BadRequest("Expected 'Loop bars <a> to <b>'".into()))?;
    let start = parse_index(a.trim(), 16)?;
    let end = parse_index(b.trim(), 16)?;
    if start > end {
        return Err(Error::BadRequest(
            "Loop start cannot exceed loop end".into(),
        ));
    }
    Ok(())
}

fn validate_drum_time(tok: &str) -> Result<()> {
    let tick = parse_time(tok)? * 6.0;
    let rounded = tick.round();
    if rounded >= 12288.0 || (tick - rounded).abs() > 1e-6 {
        return Err(Error::BadRequest(
            "Drum positions use multiples of 1/6 of a sixteenth".into(),
        ));
    }
    Ok(())
}

fn validate_note_modifiers(raw: &str) -> Result<()> {
    if raw.trim().is_empty() {
        return Ok(());
    }
    let padded = format!(" {raw}");
    let (left, opts) = split_with_clause(&padded);
    if let Some(json_str) = opts {
        let mut allowed: Vec<&str> = NOTE_MARKS.to_vec();
        allowed.extend_from_slice(NOTE_EXPRESSION);
        allowed.extend_from_slice(&[
            "dynamic", "dynamics", "slides", "vibrato", "trill", "id", "to",
        ]);
        let _ = parse_json_object(json_str, &allowed)?;
    }
    let mut words = left.split_whitespace();
    while let Some(w) = words.next() {
        if NOTE_MARKS.contains(&w) {
            continue;
        }
        if w == "velocity" || NOTE_EXPRESSION.contains(&w) {
            let val_s = words.next().ok_or_else(|| {
                Error::BadRequest(format!("Unknown or incomplete note option {w}"))
            })?;
            let v = parse_number(val_s)?;
            if w == "velocity" && !(0.0..=1.0).contains(&v) {
                return Err(Error::BadRequest("Velocity must be 0..1".into()));
            }
            continue;
        }
        return Err(Error::BadRequest(format!(
            "Unknown or incomplete note option {w}"
        )));
    }
    Ok(())
}

fn validate_hit_modifiers(raw: &str) -> Result<()> {
    if raw.trim().is_empty() {
        return Ok(());
    }
    let padded = format!(" {raw}");
    let (left, opts) = split_with_clause(&padded);
    if let Some(json_str) = opts {
        let _ = parse_json_object(json_str, HIT_JSON_KEYS)?;
    }
    let mut words = left.split_whitespace();
    while let Some(w) = words.next() {
        if !HIT_KEYS.contains(&w) {
            return Err(Error::BadRequest(format!(
                "Unknown or incomplete hit option {w}"
            )));
        }
        let val_s = words
            .next()
            .ok_or_else(|| Error::BadRequest(format!("Unknown or incomplete hit option {w}")))?;
        match w {
            "sound" => {
                if !agent_registry()
                    .drum_sounds
                    .iter()
                    .any(|s| s.eq_ignore_ascii_case(val_s))
                {
                    return Err(Error::BadRequest(format!("Unknown drum sound {val_s}")));
                }
            }
            "pitch" => {
                let _ = parse_pitch(val_s)?;
            }
            "roll" => {
                if !ROLL_SHAPES.contains(&val_s) {
                    return Err(Error::BadRequest(format!("Unknown roll shape {val_s}")));
                }
            }
            "every" => {
                if !valid_every_spec(val_s) {
                    return Err(Error::BadRequest(format!(
                        "Invalid every condition {val_s}"
                    )));
                }
            }
            _ => {
                let _ = parse_number(val_s)?;
            }
        }
    }
    Ok(())
}

fn valid_every_spec(raw: &str) -> bool {
    let Some((a_s, b_s)) = raw.split_once(':') else {
        return false;
    };
    let (Ok(a), Ok(b)) = (a_s.parse::<u8>(), b_s.parse::<u8>()) else {
        return false;
    };
    (1..=16).contains(&a) && (2..=16).contains(&b) && a <= b
}

/// Validates an optional 1-bar audition phrase in Voltaflora's agent sequencer syntax:
/// `Play <pitch> at <time> for <length> [<modifiers>]` (plus optional `Tempo <bpm>`).
/// Times and lengths are in sixteenth-note steps within one 4/4 bar (`0 <= time < 16`,
/// `length > 0`, `time + length <= 16`). Returns normalized lines (or empty string if blank).
pub fn validate_audition_notes(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if trimmed.len() > 2048 {
        return Err(Error::BadRequest(
            "auditionNotes must be 2048 bytes or fewer".into(),
        ));
    }
    let mut out = Vec::new();
    let mut note_count = 0usize;
    let mut saw_tempo = false;
    for raw_line in trimmed.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(rest) = strip_ci_prefix(line, "Tempo ") {
            validate_audition_tempo(rest, &mut saw_tempo)?;
            out.push(line.to_owned());
            continue;
        }
        let Some(rest) = strip_ci_prefix(line, "Play ") else {
            return Err(Error::BadRequest(format!(
                "Invalid audition line '{line}'. Use 'Play <pitch> at <time> for <length>' (or optional 'Tempo <bpm>')."
            )));
        };
        validate_audition_play_line(rest)?;
        note_count += 1;
        if note_count > 64 {
            return Err(Error::BadRequest(
                "auditionNotes may contain at most 64 notes".into(),
            ));
        }
        out.push(line.to_owned());
    }
    if note_count == 0 {
        return Err(Error::BadRequest(
            "auditionNotes must contain at least one Play line (or leave empty for default C minor scale)".into(),
        ));
    }
    Ok(out.join("\n"))
}

fn validate_audition_tempo(rest: &str, saw_tempo: &mut bool) -> Result<()> {
    if *saw_tempo {
        return Err(Error::BadRequest(
            "auditionNotes may specify Tempo at most once".into(),
        ));
    }
    let bpm = parse_number(rest.trim())?;
    if !(20.0..=300.0).contains(&bpm) {
        return Err(Error::BadRequest(
            "auditionNotes Tempo must be between 20 and 300 BPM".into(),
        ));
    }
    *saw_tempo = true;
    Ok(())
}

fn validate_audition_play_line(rest: &str) -> Result<()> {
    let (pitch_str, after_at) = split_ci_once(rest, " at ").ok_or_else(|| {
        Error::BadRequest("Expected 'Play <pitch> at <time> for <length>'".into())
    })?;
    let (time_str, after_for) = split_ci_once(after_at, " for ").ok_or_else(|| {
        Error::BadRequest("Expected 'Play <pitch> at <time> for <length>'".into())
    })?;
    let (dur_str, mods_str) = match after_for.trim().split_once(' ') {
        Some((d, m)) => (d, m),
        None => (after_for.trim(), ""),
    };
    let p = parse_pitch(pitch_str.trim())?;
    let t = parse_time(time_str.trim())?;
    let d = parse_time(dur_str.trim())?;
    if !(0.0..=127.0).contains(&p) || d <= 0.0 || t < 0.0 || t >= 16.0 || t + d > 16.0 {
        return Err(Error::BadRequest(
            "Audition notes must fit within one 4/4 bar (0 <= time < 16, duration > 0, time + duration <= 16)".into(),
        ));
    }
    validate_note_modifiers(mods_str)
}

#[cfg(test)]
mod audition_tests {
    use super::{parse_and_validate_agent_text, validate_audition_notes, validate_hit_modifiers};

    #[test]
    fn accepts_empty_or_valid_one_bar_notes() {
        assert_eq!(validate_audition_notes("   ").unwrap(), "");
        let valid = "Tempo 116\nPlay C3 at 0 for 4 velocity 0.85 accent\nPlay G3 at 4 for 4\nPlay Eb4 at 8 for 8";
        assert_eq!(validate_audition_notes(valid).unwrap(), valid);
    }

    #[test]
    fn rejects_notes_past_one_bar_or_bad_syntax() {
        assert!(validate_audition_notes("Play C4 at 12 for 6").is_err());
        assert!(validate_audition_notes("Play C4 at 16 for 1").is_err());
        assert!(validate_audition_notes("Tempo 120").is_err());
        assert!(validate_audition_notes("Not a valid line").is_err());
    }

    #[test]
    fn validates_drum_step_flam_roll_every_and_humanize() {
        assert!(
            validate_hit_modifiers("velocity 0.9 flam 2 ratchets 4 roll rush every 4:4").is_ok()
        );
        assert!(validate_hit_modifiers("roll bogus").is_err());
        assert!(validate_hit_modifiers("every 5:4").is_err());
        assert!(validate_hit_modifiers("every 1:1").is_err());

        let drums = "\
Voltaflora drums 1 \"Escalation\"
Bars 1
Meter 4/4

Pad 1 plays kick on 1/16
Pad 2 plays snare on 1/16 with {\"human\":35}
Pad 3 plays hat on 1/16
Hit 2 at 4 velocity 0.9 flam 2
Hit 2 at 12 velocity 0.85 ratchets 4 roll rush every 4:4
";
        assert!(parse_and_validate_agent_text(drums).is_ok());

        let patch = "\
Voltaflora patch 1 \"Burst Crash\"
Voices 2
Unison 1
Add burst
Add crash
Connect note.Trigger to burst.Trigger
Connect burst.End to crash.Trigger
Connect crash.Out to instrument
";
        assert!(parse_and_validate_agent_text(patch).is_ok());

        let notes = "\
Voltaflora notes 1 \"Melodic Express\"
Bars 1
Meter 4/4

Playback clip
Play C4 at 0 for 8 velocity 0.85 accent strum 0.08 with {\"vibrato\":[1.2,6,0.1]}
Play E4 at 8 for 8 velocity 0.85 staccato with {\"trill\":[2,8,0]}
";
        assert!(parse_and_validate_agent_text(notes).is_ok());

        let creative = "\
Voltaflora patch 1 \"Creative Rack\"
Voices 2
Unison 1
Add dejavu
Add chordvoice
Add subharm
Add scratch
Add clouds
Add shimmer
Add freqshift
Add vocoder
Set scratch.Pattern to \"Tape Stop\"
Set chordvoice.Quality to Maj7
Connect dejavu.Pitch to chordvoice.Pitch
Connect dejavu.Pitch to subharm.Pitch
Connect chordvoice.Pair to scratch.In
Connect scratch.Out to clouds.In
Connect clouds.Out to shimmer.In
Connect shimmer.Out to freqshift.In
Connect freqshift.Out to vocoder.In
Connect subharm.Out to vocoder.Mod
Connect vocoder.Out to instrument
";
        assert!(parse_and_validate_agent_text(creative).is_ok());
    }

    #[test]
    fn parses_project_with_rig_sections_after_sketch_and_after_kit() {
        let project_with_kit_and_rig = "\
Voltaflora project 1 \"Dynamic Rig Song\"
Master volume 0.7
Active bank A

Patch \"Main\"
Voices 4
Add osc
Add env
Add vca
Connect note.Pitch to osc.Pitch
Connect note.Gate to env.Gate
Connect osc.Out to vca.In
Connect env.Env to vca.CV
Connect vca.Out to instrument

Sketch \"Main Seq\"
Tempo 120
Bars 2
Meter 4/4
Play C4 at 0 for 4

Kit \"Club\"
Pad 1 {\"name\":\"Kick\"}
Add osc
Connect osc.Out to instrument
Kit bus \"Glue\"
Voices 1
Add reverb
Clear connections
Connect kit.Pair to reverb.In
Connect reverb.Out to instrument

Bench patch \"lead_alt\"
Voices 4
Add osc
Connect osc.Out to instrument

Bench fx \"dub_a\"
Add reverb
Connect fxin.Stereo to reverb.In
Connect reverb.Out to fxout.In

Transition \"drop_in\" {\"quantize\":\"bar\",\"fade\":1.0,\"steps\":[{\"atBar\":0,\"apply\":[\"set\",\"fxA\"]}]}
State \"drop\" {\"transition\":\"drop_in\",\"tempo\":128,\"inst\":{\"1\":{\"patch\":\"lead_alt\"}},\"fx\":{\"A\":\"dub_a\"},\"set\":{\"osc.Tune\":0.5}}
Cue \"riser\" {\"fade\":0.5,\"set\":{\"osc.Tune\":0.8}}
Layer \"wash\" {\"fx\":{\"A\":\"dub_a\"}}
";
        let parsed =
            parse_and_validate_agent_text(project_with_kit_and_rig).expect("valid rig project");
        assert_eq!(parsed.kind, "project");
        assert!(parsed.sections.kit_bus.is_some());
        let rig = parsed.sections.rig.as_ref().expect("parsed rig");
        assert!(rig.states.contains_key("drop"));
        assert!(rig.transitions.contains_key("drop_in"));
        assert!(rig.cues.contains_key("riser"));
        assert!(rig.layers.contains_key("wash"));
        assert!(parsed.normalized_text.contains("Bench patch \"lead_alt\""));
        assert!(parsed.normalized_text.contains("Layer \"wash\""));

        let project_without_kit = "\
Voltaflora project 1 \"No Kit Rig\"
Patch \"Main\"
Add osc
Connect osc.Out to instrument
Sketch \"Seq\"
Tempo 118
Bars 1
Meter 4/4
Play C4 at 0 for 4
State \"calm\" {\"tempo\":110,\"loop\":[1,2]}
";
        let parsed_no_kit =
            parse_and_validate_agent_text(project_without_kit).expect("valid no-kit rig");
        assert!(parsed_no_kit.sections.rig.is_some());
        assert!(parsed_no_kit.normalized_text.contains("State \"calm\""));
    }

    #[test]
    fn rejects_rig_in_wrong_position_or_non_project_or_broken_bench() {
        let rig_in_patch = "\
Voltaflora patch 1 \"Not Project\"
Add osc
Connect osc.Out to instrument
State \"bad\" {\"tempo\":120}
";
        assert!(parse_and_validate_agent_text(rig_in_patch).is_err());

        let rig_before_sketch = "\
Voltaflora project 1 \"Too Early\"
Patch \"Main\"
Add osc
Connect osc.Out to instrument
State \"early\" {\"tempo\":120}
Sketch \"Seq\"
Play C4 at 0 for 4
";
        assert!(parse_and_validate_agent_text(rig_before_sketch).is_err());

        let incomplete_kit_before_rig = "\
Voltaflora project 1 \"Missing Bus\"
Patch \"Main\"
Add osc
Connect osc.Out to instrument
Sketch \"Seq\"
Play C4 at 0 for 4
Kit \"Broken\"
Pad 1 {\"name\":\"Kick\"}
Add osc
Connect osc.Out to instrument
State \"after\" {\"tempo\":120}
";
        assert!(
            parse_and_validate_agent_text(incomplete_kit_before_rig)
                .unwrap_err()
                .to_string()
                .contains("Kit bus")
        );

        let malformed_bench = "\
Voltaflora project 1 \"Bad Bench\"
Patch \"Main\"
Add osc
Connect osc.Out to instrument
Sketch \"Seq\"
Play C4 at 0 for 4
Bench patch \"broken\"
Add nonexistent_mod
";
        let err = parse_and_validate_agent_text(malformed_bench).unwrap_err();
        assert!(err.to_string().contains("Line 7"), "{err}");
        assert!(err.to_string().contains("nonexistent_mod"), "{err}");
    }

    #[test]
    fn parses_optional_key_lines_in_notes_and_sketch() {
        let notes = "\
Voltaflora notes 1 \"Harmonic Study\"
Bars 1
Meter 4/4
Key F# Harmonic minor
Playback clip
Play F#3 at 0 for 4
";
        let parsed = parse_and_validate_agent_text(notes).expect("valid notes with Key");
        assert_eq!(
            parsed.sections.key,
            Some(serde_json::json!({ "root": 6, "scale": "Harmonic minor" }))
        );

        let sketch = "\
Voltaflora sketch 1 \"Dual Key\"
Bars 1
Meter 4/4
Tempo 120
Key D Minor
Play D3 at 0 for 4
Instrument 2 notes
Key Bb Hijaz Kar
Play A#3 at 0 for 4
";
        let parsed_sketch = parse_and_validate_agent_text(sketch).expect("valid multi-track Key");
        assert_eq!(
            parsed_sketch.sections.key,
            Some(serde_json::json!({ "root": 2, "scale": "Minor" }))
        );
        assert_eq!(
            parsed_sketch.sections.track_keys.get(&1),
            Some(&serde_json::json!({ "root": 10, "scale": "Hijaz Kar" }))
        );
    }

    #[test]
    fn supports_unicode_numeric_roots_and_omits_absent_key() {
        let unicode_notes = "\
Voltaflora notes 1 \"Unicode\"
Bars 1
Meter 4/4
Key F♯ Bayati
Play F#4 at 0 for 4
";
        let parsed_uni = parse_and_validate_agent_text(unicode_notes).expect("valid unicode Key");
        assert_eq!(
            parsed_uni.sections.key,
            Some(serde_json::json!({ "root": 6, "scale": "Bayati" }))
        );

        let numeric_notes = "\
Voltaflora notes 1 \"Numeric\"
Bars 1
Meter 4/4
Key 7 Dorian
Play G4 at 0 for 4
";
        let parsed_num = parse_and_validate_agent_text(numeric_notes).expect("valid numeric Key");
        assert_eq!(
            parsed_num.sections.key,
            Some(serde_json::json!({ "root": 7, "scale": "Dorian" }))
        );

        let no_key = "\
Voltaflora notes 1 \"No Key\"
Bars 1
Meter 4/4
Play C4 at 0 for 4
";
        let parsed_none = parse_and_validate_agent_text(no_key).expect("valid without Key");
        assert!(parsed_none.sections.key.is_none());
        assert!(parsed_none.sections.track_keys.is_empty());
    }

    #[test]
    fn rejects_invalid_key_lines() {
        let cases = [
            "Key H Minor",
            "Key 12 Minor",
            "Key -1 Minor",
            "Key +7 Dorian",
            "Key D UnknownScale",
            "Key D minor",
            "Key D",
        ];
        for key_line in cases {
            let doc = format!(
                "Voltaflora notes 1 \"Bad\"\nBars 1\nMeter 4/4\n{key_line}\nPlay C4 at 0 for 4\n"
            );
            assert!(
                parse_and_validate_agent_text(&doc).is_err(),
                "expected error for {key_line}"
            );
        }
        let drums_with_key = "\
Voltaflora drums 1 \"Drums\"
Bars 1
Meter 4/4
Key D Minor
Pad 1 plays kick on 1/16
";
        assert!(parse_and_validate_agent_text(drums_with_key).is_err());

        let patch_with_key = "\
Voltaflora patch 1 \"Bad Patch\"
Key D Minor
Add osc
Connect osc.Out to instrument
";
        assert!(parse_and_validate_agent_text(patch_with_key).is_err());
    }
}
