use crate::error::{Error, Result};
use crate::registry::{ModuleSchemaEntry, SeqFieldSchema, registry};
use crate::stream::{ByteReader, ESCAPE_CODE};
use serde_json::Value;
use std::collections::BTreeSet;

const CURVE_SIZES: [usize; 3] = [33, 129, 513];
const EXTRA_HELD_BASE: usize = 200;

#[derive(Debug, Clone)]
pub struct ParsedNode {
    pub id: String,
    pub module_code: usize,
    pub builtin: bool,
    pub channels: Vec<String>,
    pub sources: Option<Vec<String>>,
    pub bus_lanes: Option<Vec<usize>>,
    pub bank_code: Option<usize>,
}

#[derive(Debug, Default)]
pub struct PatchInspection {
    pub creative_count: i16,
    pub wire_count: i16,
    pub mod_count: i16,
    pub voices: i16,
    pub unison: i16,
    pub has_lanes: bool,
}

#[derive(Debug, Clone, Copy)]
pub enum SocketSide {
    Inputs,
    Outputs,
    Params,
}

fn is_source_channel(ch: &str) -> bool {
    matches!(ch, "Main" | "Drums" | "Inst2" | "Inst3" | "Inst4")
}

fn active_sources(node: &ParsedNode) -> Vec<String> {
    match &node.sources {
        Some(list) if !list.is_empty() => list.clone(),
        _ => vec!["Main".into(), "Drums".into()],
    }
}

fn strips_ports(node: &ParsedNode, side: SocketSide) -> Vec<String> {
    let sources = active_sources(node);
    match side {
        SocketSide::Inputs => sources,
        SocketSide::Outputs => {
            let mut out = Vec::new();
            for k in &sources {
                out.push(format!("{k}Dry"));
                for bus in &node.channels {
                    out.push(format!("{k}{bus}"));
                }
            }
            out
        }
        SocketSide::Params => {
            let mut params = Vec::new();
            for k in &sources {
                params.push(format!("{k}Vol"));
                params.push(format!("{k}Pan"));
                for bus in &node.channels {
                    params.push(format!("{k}Send{bus}"));
                }
            }
            params
        }
    }
}

fn summer_ports(node: &ParsedNode, side: SocketSide) -> Vec<String> {
    match side {
        SocketSide::Inputs => node.channels.clone(),
        SocketSide::Outputs => Vec::new(),
        SocketSide::Params => {
            let mut params = Vec::new();
            for k in &node.channels {
                if !is_source_channel(k) {
                    params.push(format!("{k}Vol"));
                    params.push(format!("{k}Pan"));
                }
            }
            params
        }
    }
}

fn bus_ports(node: &ParsedNode, side: SocketSide) -> Vec<String> {
    let counts = node.bus_lanes.as_deref().unwrap_or(&[2, 2]);
    let mut out = Vec::new();
    for (i, &ins) in counts.iter().enumerate() {
        let idx = i + 1;
        match side {
            SocketSide::Inputs => {
                for j in 1..=ins.clamp(1, 8) {
                    out.push(format!("L{idx}In{j}"));
                }
            }
            SocketSide::Outputs => {
                out.push(format!("L{idx}Out"));
                out.push(format!("L{idx}Pair"));
            }
            SocketSide::Params => {
                out.push(format!("L{idx}Level"));
            }
        }
    }
    out
}

pub fn node_port_table(node: &ParsedNode, side: SocketSide) -> Vec<String> {
    let entry = &registry().raw.modules[node.module_code];
    match entry.dynamic_signature.as_deref() {
        Some("strips") => strips_ports(node, side),
        Some("summer") => summer_ports(node, side),
        Some("bus") => bus_ports(node, side),
        Some("sendin") => match side {
            SocketSide::Inputs => active_sources(node),
            SocketSide::Outputs => entry.outputs.clone(),
            SocketSide::Params => entry.params.clone(),
        },
        _ => match side {
            SocketSide::Inputs => entry.inputs.clone(),
            SocketSide::Outputs => entry.outputs.clone(),
            SocketSide::Params => entry.params.clone(),
        },
    }
}

fn read_node_id(r: &mut ByteReader<'_>, slug: &str) -> Result<String> {
    match r.u8()? {
        0 => Ok(slug.to_owned()),
        1 => Ok(format!("{slug}_{:08x}", r.varint()?)),
        2 => Ok(format!("{slug}_{:08x}", r.u32()?)),
        3 => r.str(64),
        _ => Err(Error::BadRequest("invalid module ID encoding".into())),
    }
}

fn decode_channel_code(code: usize) -> Result<String> {
    const FIXED: [&str; 5] = ["Main", "Drums", "A", "B", "C"];
    if let Some(name) = FIXED.get(code) {
        return Ok((*name).to_owned());
    }
    if (61..=63).contains(&code) {
        return Ok(format!("Inst{}", code - 59));
    }
    if (5..=60).contains(&code) {
        return Ok(format!("In{}", code - 4));
    }
    Err(Error::BadRequest("invalid mixer channel code".into()))
}

fn read_channels(r: &mut ByteReader<'_>) -> Result<Vec<String>> {
    let count = r.varint()?;
    if count > 64 {
        return Err(Error::BadRequest("too many mixer channels".into()));
    }
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        out.push(decode_channel_code(r.varint()?)?);
    }
    Ok(out)
}

fn read_seq_field(r: &mut ByteReader<'_>, field: &SeqFieldSchema) -> Result<()> {
    match field.kind.as_str() {
        "int_array" | "norm_array" | "signed_array" => {
            let max_len = field.max_len.unwrap_or(64);
            let active = r.varint()?;
            if active > max_len {
                return Err(Error::BadRequest("sequencer lane exceeds capacity".into()));
            }
            read_seq_array_items(r, &field.kind, active)
        }
        "enum" => {
            let vals = field.enum_values.as_deref().unwrap_or(&[]);
            let _ = r.enum_or_str(vals)?;
            Ok(())
        }
        "bool" => r.bool().map(|_| ()),
        _ => r.varint().map(|_| ()),
    }
}

fn read_seq_array_items(r: &mut ByteReader<'_>, kind: &str, count: usize) -> Result<()> {
    for _ in 0..count {
        match kind {
            "int_array" => {
                let _ = r.zigzag()?;
            }
            "norm_array" => {
                let _ = r.norm16()?;
            }
            _ => {
                let _ = r.signed16()?;
            }
        }
    }
    Ok(())
}

fn read_seq(r: &mut ByteReader<'_>, entry: &ModuleSchemaEntry) -> Result<()> {
    let fields = entry
        .seq
        .as_ref()
        .ok_or_else(|| Error::BadRequest("module does not accept sequencer state".into()))?;
    let mask = r.varint()?;
    for (idx, field) in fields.iter().enumerate() {
        if (mask & (1usize << idx)) != 0 {
            read_seq_field(r, field)?;
        }
    }
    Ok(())
}

fn read_spectrum(r: &mut ByteReader<'_>) -> Result<()> {
    let lo = r.u32()?;
    let hi = r.u32()?;
    let active = (lo.count_ones() + hi.count_ones()) as usize;
    for _ in 0..active {
        let _ = r.norm16()?;
    }
    Ok(())
}

fn read_sample_option(r: &mut ByteReader<'_>) -> Result<Option<usize>> {
    let reg = registry();
    match r.u8()? {
        0 => {
            let _ = r.u8()?;
            Ok(None)
        }
        1 => {
            let bank = r.enum_or_str(&reg.bank_slugs)?;
            let code = reg
                .bank_by_slug
                .get(&bank)
                .copied()
                .ok_or_else(|| Error::BadRequest(format!("unknown sample bank {bank}")))?;
            let _version = r.varint()?;
            if r.bool()? {
                let _name = r.str(96)?;
            }
            Ok(Some(code))
        }
        _ => Err(Error::BadRequest("unsupported sample option tag".into())),
    }
}

fn parse_sources_value(val: &Value) -> Option<Vec<String>> {
    let arr = val.as_array()?;
    let list: Vec<String> = arr
        .iter()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect();
    (!list.is_empty()).then_some(list)
}

fn parse_bus_lanes_value(val: &Value) -> Option<Vec<usize>> {
    let arr = val.as_array()?;
    let mut out = Vec::with_capacity(arr.len().min(8));
    for item in arr.iter().take(8) {
        let ins = item
            .get("inputs")
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(2)
            .clamp(1, 8);
        out.push(ins);
    }
    (!out.is_empty()).then_some(out)
}

fn read_extra_option(r: &mut ByteReader<'_>, node: &mut ParsedNode) -> Result<bool> {
    match r.u8()? {
        0 => Ok(false),
        1 => read_spectrum(r).map(|()| true),
        2 => r.curve_points(5.0).map(|_| true),
        3 => {
            node.bank_code = read_sample_option(r)?;
            Ok(true)
        }
        4 | 5 => r.norm16().map(|_| true),
        6 => r.signed16().map(|_| true),
        7 => r.u32().map(|_| true),
        8 => {
            let key = r.enum_or_str(&registry().raw.node_option_keys)?;
            let val = r.value(0)?;
            if key == "sources" {
                node.sources = parse_sources_value(&val);
            } else if key == "lanes" {
                node.bus_lanes = parse_bus_lanes_value(&val);
            }
            Ok(true)
        }
        _ => Err(Error::BadRequest("unknown module option tag".into())),
    }
}

fn read_params(r: &mut ByteReader<'_>, node: &ParsedNode) -> Result<()> {
    let keys = node_port_table(node, SocketSide::Params);
    let count = r.varint()?;
    if count > keys.len() {
        return Err(Error::BadRequest("too many parameter entries".into()));
    }
    for _ in 0..count {
        let idx = r.varint()?;
        if idx >= keys.len() {
            return Err(Error::BadRequest("parameter index out of range".into()));
        }
        let _ = r.norm16()?;
    }
    Ok(())
}

fn read_custom_curve(r: &mut ByteReader<'_>) -> Result<()> {
    let size_idx = usize::from(r.u8()?);
    let len = *CURVE_SIZES
        .get(size_idx)
        .ok_or_else(|| Error::BadRequest("invalid LFO curve size code".into()))?;
    for _ in 0..len {
        let _ = r.signed16()?;
    }
    Ok(())
}

pub fn read_module_node(
    r: &mut ByteReader<'_>,
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<ParsedNode> {
    let reg = registry();
    let slug = r.enum_or_str(&reg.module_slugs)?;
    let code = *reg
        .module_by_slug
        .get(&slug)
        .ok_or_else(|| Error::BadRequest(format!("unknown module type {slug}")))?;
    let entry = &reg.raw.modules[code];
    let id = read_node_id(r, &slug)?;
    let flags = r.u8()?;
    let channels = if (flags & 16) != 0 {
        read_channels(r)?
    } else {
        Vec::new()
    };
    if (flags & 32) != 0 {
        read_seq(r, entry)?;
    }
    let mut node = ParsedNode {
        id,
        module_code: code,
        builtin: entry.builtin,
        channels,
        sources: None,
        bus_lanes: None,
        bank_code: None,
    };
    if (flags & 128) != 0 {
        while read_extra_option(r, &mut node)? {}
    }
    read_params(r, &node)?;
    if (flags & 64) != 0 {
        read_custom_curve(r)?;
    }
    if !node.builtin {
        modules.insert(node.module_code);
    }
    if let Some(b) = node.bank_code {
        banks.insert(b);
    }
    Ok(node)
}

pub fn read_socket(r: &mut ByteReader<'_>, nodes: &[ParsedNode], side: SocketSide) -> Result<()> {
    let owner_idx = r.varint()?;
    if owner_idx == 0x3fff {
        let _ = r.str(128)?;
        return Ok(());
    }
    let reg = registry();
    if owner_idx == 0 {
        let _ = r.enum_or_str(&reg.raw.expression_ports)?;
    } else if owner_idx == 1 || (EXTRA_HELD_BASE..=EXTRA_HELD_BASE + 2).contains(&owner_idx) {
        let _ = r.enum_or_str(&reg.raw.main_held_ports)?;
    } else if (2..=33).contains(&owner_idx) {
        let _ = r.enum_or_str(&reg.raw.pad_ports)?;
    } else {
        let node = nodes
            .get(owner_idx - 34)
            .ok_or_else(|| Error::BadRequest("socket owner index out of range".into()))?;
        let ports = node_port_table(node, side);
        let _ = r.enum_or_str(&ports)?;
    }
    Ok(())
}

pub fn read_wires(r: &mut ByteReader<'_>, nodes: &[ParsedNode]) -> Result<usize> {
    let count = r.varint()?;
    if count > 2048 {
        return Err(Error::BadRequest("too many patch cables".into()));
    }
    for _ in 0..count {
        read_socket(r, nodes, SocketSide::Outputs)?;
        read_socket(r, nodes, SocketSide::Inputs)?;
    }
    Ok(count)
}

fn read_mod_range(r: &mut ByteReader<'_>) -> Result<()> {
    let mask = r.u8()?;
    if (mask & 1) != 0 {
        let _ = r.range16(0.0, 127.0)?;
    }
    if (mask & 2) != 0 {
        let _ = r.range16(1.0, 127.0)?;
    }
    if (mask & 4) != 0 {
        let _ = r.norm16()?;
    }
    if (mask & 8) != 0 {
        let _ = r.norm16()?;
    }
    Ok(())
}

pub fn read_mods(r: &mut ByteReader<'_>, nodes: &[ParsedNode]) -> Result<usize> {
    let count = r.varint()?;
    if count > 1024 {
        return Err(Error::BadRequest("too many modulation routes".into()));
    }
    for _ in 0..count {
        read_socket(r, nodes, SocketSide::Outputs)?;
        read_socket(r, nodes, SocketSide::Params)?;
        let _ = r.signed16()?;
        let flags = r.u8()?;
        read_single_mod_extras(r, nodes, flags)?;
    }
    Ok(count)
}

fn read_single_mod_extras(r: &mut ByteReader<'_>, nodes: &[ParsedNode], flags: u8) -> Result<()> {
    if (flags & 16) != 0 {
        read_socket(r, nodes, SocketSide::Outputs)?;
    }
    if (flags & 32) != 0 {
        let _ = r.varint()?;
    }
    if (flags & 64) != 0 {
        for _ in 0..33 {
            let _ = r.norm16()?;
        }
    }
    if (flags & 128) != 0 {
        read_mod_range(r)?;
    }
    Ok(())
}

fn read_span_number(r: &mut ByteReader<'_>) -> Result<()> {
    if r.bool()? {
        let _ = r.varint()?;
    } else {
        let _ = r.f64()?;
    }
    Ok(())
}

pub fn read_motion(r: &mut ByteReader<'_>) -> Result<()> {
    read_span_number(r)?;
    let flags = r.u8()?;
    if (flags & 1) != 0 {
        let _ = r.norm16()?;
        let _ = r.norm16()?;
    }
    if (flags & 2) != 0 {
        read_span_number(r)?;
        read_span_number(r)?;
        let _ = r.curve_points(8.0)?;
        let v_count = r.varint()?;
        if v_count > 256 {
            return Err(Error::BadRequest("too many automation variants".into()));
        }
        for _ in 0..v_count {
            let _ = r.varint()?;
            let _ = r.curve_points(8.0)?;
        }
    }
    Ok(())
}

pub fn read_lane_list(r: &mut ByteReader<'_>, nodes: &[ParsedNode]) -> Result<usize> {
    let count = r.varint()?;
    if count > 256 {
        return Err(Error::BadRequest("too many automation lanes".into()));
    }
    for _ in 0..count {
        read_socket(r, nodes, SocketSide::Params)?;
        let flags = r.u8()?;
        let _ = r.curve_points(8.0)?;
        if (flags & 8) != 0 {
            read_motion(r)?;
        }
    }
    Ok(count)
}

pub fn read_effect_chain(r: &mut ByteReader<'_>, modules: &mut BTreeSet<usize>) -> Result<()> {
    let reg = registry();
    let len = r.varint()?;
    if len > 12 {
        return Err(Error::BadRequest(
            "insert effect chain exceeds limit".into(),
        ));
    }
    for _ in 0..len {
        let slug = r.enum_or_str(&reg.insert_slugs)?;
        let param_count = *reg
            .insert_params
            .get(&slug)
            .ok_or_else(|| Error::BadRequest(format!("unknown insert effect {slug}")))?;
        if let Some(&code) = reg.module_by_slug.get(&slug)
            && !reg.raw.modules[code].builtin
        {
            modules.insert(code);
        }
        if r.bool()? {
            let _ = r.u32()?;
        }
        for _ in 0..param_count {
            let _ = r.norm16()?;
        }
    }
    Ok(())
}

fn read_settings(r: &mut ByteReader<'_>) -> Result<(i16, i16)> {
    let mask = r.varint()?;
    let mut voices: i16 = 4;
    let mut unison: i16 = 1;
    if (mask & 1) != 0 {
        voices = i16::from(r.u8()?);
    }
    if (mask & 2) != 0 {
        unison = i16::from(r.u8()?);
    }
    read_settings_tail(r, mask)?;
    Ok((voices, unison))
}

fn read_settings_tail(r: &mut ByteReader<'_>, mask: usize) -> Result<()> {
    if (mask & 4) != 0 {
        let _ = r.range16(0.0, 60.0)?;
    }
    if (mask & 8) != 0 {
        let _ = r.norm16()?;
    }
    if (mask & 16) != 0 {
        let _ = r.norm16()?;
    }
    if (mask & 32) != 0 {
        let _ = r.range16(0.0, 500.0)?;
    }
    if (mask & 64) != 0 {
        let _ = r.bool()?;
    }
    if (mask & 128) != 0 {
        let _ = r.enum_or_str(&registry().raw.steals)?;
    }
    if (mask & 256) != 0 {
        let _ = r.bool()?;
    }
    Ok(())
}

fn read_generator_map(r: &mut ByteReader<'_>, nodes: &[ParsedNode]) -> Result<()> {
    let count = r.varint()?;
    if count > 32 {
        return Err(Error::BadRequest("too many generator bindings".into()));
    }
    for _ in 0..count {
        let _ = r.str(32)?;
        read_socket(r, nodes, SocketSide::Outputs)?;
    }
    Ok(())
}

fn read_groups(
    r: &mut ByteReader<'_>,
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<()> {
    let count = r.varint()?;
    if count > 64 {
        return Err(Error::BadRequest("too many module groups".into()));
    }
    for _ in 0..count {
        let _name = r.str(96)?;
        let n_count = r.varint()?;
        if n_count > 128 {
            return Err(Error::BadRequest("group exceeds module limit".into()));
        }
        let mut nodes = Vec::with_capacity(n_count);
        for _ in 0..n_count {
            nodes.push(read_module_node(r, modules, banks)?);
        }
        let _ = read_wires(r, &nodes)?;
        let _ = read_mods(r, &nodes)?;
    }
    Ok(())
}

fn read_locks(r: &mut ByteReader<'_>, nodes: &[ParsedNode]) -> Result<()> {
    match r.u8()? {
        0 | 1 => Ok(()),
        2 => {
            let _init = r.u8()?;
            let count = r.varint()?;
            if count > 2048 {
                return Err(Error::BadRequest("too many parameter locks".into()));
            }
            for _ in 0..count {
                read_socket(r, nodes, SocketSide::Params)?;
            }
            Ok(())
        }
        _ => Err(Error::BadRequest("invalid lock encoding".into())),
    }
}

fn read_variation_node(r: &mut ByteReader<'_>, nodes: &[ParsedNode]) -> Result<()> {
    let code = r.u8()?;
    if code == ESCAPE_CODE {
        let _ = r.str(64)?;
        let _ = r.value(0)?;
        return Ok(());
    }
    let node = nodes
        .get(usize::from(code))
        .ok_or_else(|| Error::BadRequest("variation references missing module".into()))?;
    let p_keys = node_port_table(node, SocketSide::Params);
    let p_count = r.varint()?;
    if p_count > 512 {
        return Err(Error::BadRequest("too many variation parameters".into()));
    }
    for _ in 0..p_count {
        let _ = r.enum_or_str(&p_keys)?;
        let _ = r.norm16()?;
    }
    Ok(())
}

fn read_variations(r: &mut ByteReader<'_>, nodes: &[ParsedNode]) -> Result<()> {
    let count = r.varint()?;
    if count > 12 {
        return Err(Error::BadRequest("too many variations".into()));
    }
    for _ in 0..count {
        let n_count = r.varint()?;
        if n_count > 128 {
            return Err(Error::BadRequest("variation exceeds module limit".into()));
        }
        for _ in 0..n_count {
            read_variation_node(r, nodes)?;
        }
    }
    Ok(())
}

fn read_patch_num_extra(r: &mut ByteReader<'_>, signed: bool) -> Result<()> {
    match r.u8()? {
        0 | 1 => Ok(()),
        2 => {
            if signed {
                let _ = r.signed16()?;
            } else {
                let _ = r.norm16()?;
            }
            Ok(())
        }
        _ => Err(Error::BadRequest("invalid numeric extra mode".into())),
    }
}

fn read_patch_extras(
    r: &mut ByteReader<'_>,
    nodes: &[ParsedNode],
    modules: &mut BTreeSet<usize>,
) -> Result<()> {
    for signed in [false, false, true, false, false] {
        read_patch_num_extra(r, signed)?;
    }
    for _ in 0..3 {
        if r.bool()? {
            read_effect_chain(r, modules)?;
        }
    }
    if r.bool()? {
        read_variations(r, nodes)?;
    }
    if r.bool()? {
        let _ = r.value(0)?;
    }
    Ok(())
}

fn read_optional_mode_str(r: &mut ByteReader<'_>, mode: u8, max_len: usize) -> Result<()> {
    if mode == 2 {
        let _ = r.str(max_len)?;
    } else if mode > 2 {
        return Err(Error::BadRequest("invalid string mode flag".into()));
    }
    Ok(())
}

pub fn read_patch(
    r: &mut ByteReader<'_>,
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<PatchInspection> {
    let _name = r.str(96)?;
    let flags = r.u8()?;
    read_optional_mode_str(r, flags & 3, 96)?;
    read_optional_mode_str(r, (flags >> 2) & 3, 64)?;
    let (voices, unison) = read_settings(r)?;
    let node_count = r.varint()?;
    if node_count > 128 {
        return Err(Error::BadRequest("rack exceeds 128 modules".into()));
    }
    let mut nodes = Vec::with_capacity(node_count);
    let mut creative_count: i16 = 0;
    for _ in 0..node_count {
        let n = read_module_node(r, modules, banks)?;
        if !n.builtin {
            creative_count += 1;
        }
        nodes.push(n);
    }
    let wire_count = i16::try_from(read_wires(r, &nodes)?).unwrap_or(i16::MAX);
    let mod_count = i16::try_from(read_mods(r, &nodes)?).unwrap_or(i16::MAX);
    let lanes_a = read_lane_list(r, &nodes)?;
    let lanes_b = read_lane_list(r, &nodes)?;
    if (flags & 16) != 0 {
        read_generator_map(r, &nodes)?;
    }
    if (flags & 32) != 0 {
        read_groups(r, modules, banks)?;
    }
    read_locks(r, &nodes)?;
    read_patch_extras(r, &nodes, modules)?;

    Ok(PatchInspection {
        creative_count,
        wire_count,
        mod_count,
        voices,
        unison,
        has_lanes: lanes_a + lanes_b > 0,
    })
}
