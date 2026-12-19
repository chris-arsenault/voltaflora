use crate::codec_music::{
    read_drums_piece, read_note_list, read_notes_piece, read_standalone_lanes, read_stored_loops,
    read_time_header,
};
use crate::codec_node::{read_module_node, read_patch};
use crate::error::{Error, Result};
use crate::models::{ComponentBundle, ComponentRecord, ComponentRef};
use crate::registry::registry;
use crate::stream::{ByteReader, decode_base64url, inflate_raw_deflate};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap};

const SHARE_MAGIC: u8 = 0x56;
const SHARE_VERSION: u8 = 1;
const COMPOSITE_MAGIC: u8 = 0x43;
const COMPOSITE_VERSION: u8 = 1;
const HASH_MAGIC: [u8; 3] = [0x56, 0x43, 0x01];
const INLINE_PAD_OUTS: [&str; 4] = ["Out", "Stereo", "Pair", "Wet"];

#[derive(Debug, Clone)]
pub struct InspectedComponent {
    pub sha256_bytes: [u8; 32],
    pub sha256_hex: String,
    pub kind_code: i16,
    pub compressed_bytes: Vec<u8>,
    pub raw_size: i32,
    pub refs: Vec<ComponentRef>,
    pub module_codes: Vec<i16>,
    pub bank_codes: Vec<i16>,
    pub module_bits: String,
    pub bank_bits: String,
    pub feature_bits: i16,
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

#[derive(Debug, Default)]
struct RawCounts {
    base_flags: i16,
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

pub fn parse_sha256_hex(text: &str) -> Result<[u8; 32]> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(Error::BadRequest(format!("invalid SHA-256 digest: {text}")));
    }
    let normalized = text.to_ascii_lowercase();
    let vec = hex::decode(normalized)
        .map_err(|_| Error::BadRequest("malformed hex SHA-256 digest".into()))?;
    vec.try_into()
        .map_err(|_| Error::BadRequest("invalid SHA-256 length".into()))
}

#[derive(Debug, Clone)]
pub struct ResolvedRef {
    pub role_idx: u8,
    pub cref: ComponentRef,
    pub child_bytes: [u8; 32],
}

pub fn sort_refs(refs: &[ComponentRef]) -> Result<Vec<ResolvedRef>> {
    let reg = registry();
    let mut resolved = Vec::with_capacity(refs.len());
    for r in refs {
        let role_idx = reg
            .role_index(&r.role)
            .ok_or_else(|| Error::BadRequest(format!("unknown component role {}", r.role)))?;
        let child_bytes = parse_sha256_hex(&r.child_sha256)?;
        resolved.push(ResolvedRef {
            role_idx,
            cref: r.clone(),
            child_bytes,
        });
    }
    resolved.sort_by_key(|item| (item.role_idx, item.cref.slot));
    for pair in resolved.windows(2) {
        if pair[0].role_idx == pair[1].role_idx && pair[0].cref.slot == pair[1].cref.slot {
            return Err(Error::BadRequest(format!(
                "duplicate component ref ({}, {})",
                pair[0].cref.role, pair[0].cref.slot
            )));
        }
    }
    Ok(resolved)
}

pub fn compute_component_sha256(
    kind_code: u8,
    raw_own_bytes: &[u8],
    sorted_refs: &[ResolvedRef],
) -> Result<[u8; 32]> {
    let own_len = u32::try_from(raw_own_bytes.len())
        .map_err(|_| Error::PayloadTooLarge("component payload exceeds u32".into()))?;
    let ref_len = u16::try_from(sorted_refs.len())
        .map_err(|_| Error::BadRequest("too many component references".into()))?;

    let mut hasher = Sha256::new();
    hasher.update(HASH_MAGIC);
    hasher.update([kind_code]);
    hasher.update(own_len.to_le_bytes());
    hasher.update(raw_own_bytes);
    hasher.update(ref_len.to_le_bytes());
    for item in sorted_refs {
        hasher.update([item.role_idx, item.cref.slot]);
        hasher.update(item.child_bytes);
    }
    Ok(hasher.finalize().into())
}

fn to_bit_string(codes: &BTreeSet<usize>, width: usize) -> String {
    let mut chars = vec![b'0'; width];
    for &c in codes {
        if c < width {
            chars[c] = b'1';
        }
    }
    String::from_utf8(chars).expect("ASCII bit string")
}

fn compute_derived_features(
    kind_code: i16,
    base_flags: i16,
    modules: &BTreeSet<usize>,
    banks: &BTreeSet<usize>,
    counts: &RawCounts,
) -> i16 {
    let reg = registry();
    let mut flags = base_flags;
    for &code in modules {
        let fam = reg.raw.modules[code].family.as_str();
        if fam == "Sequencing" || fam == "Timing & gates" {
            flags |= 8;
        }
        if fam == "Effects" {
            flags |= 64;
        }
    }
    if counts.voice_count > 1 {
        flags |= 1;
    }
    if !banks.is_empty() {
        flags |= 4;
    }
    if counts.mod_count > 0 {
        flags |= 16;
    }
    if kind_code == 6 {
        flags |= 64;
    }
    if counts.instrument_count > 1 {
        flags |= 128;
    }
    flags
}

fn assert_expected_refs(
    actual: &[ResolvedRef],
    expected: &[(&str, u8, i16)],
    by_sha: &HashMap<[u8; 32], InspectedComponent>,
) -> Result<()> {
    let reg = registry();
    let mut exp_sorted: Vec<(u8, &str, u8, i16)> = expected
        .iter()
        .map(|(role, slot, child_kind)| {
            let idx = reg.role_index(role).expect("known role");
            (idx, *role, *slot, *child_kind)
        })
        .collect();
    exp_sorted.sort_by_key(|(idx, _, slot, _)| (*idx, *slot));

    if actual.len() != exp_sorted.len() {
        return Err(Error::BadRequest(format!(
            "component ref count mismatch: expected {}, got {}",
            exp_sorted.len(),
            actual.len()
        )));
    }
    for (act, (exp_idx, exp_role, exp_slot, exp_kind)) in actual.iter().zip(exp_sorted.iter()) {
        if act.role_idx != *exp_idx || act.cref.slot != *exp_slot {
            return Err(Error::BadRequest(format!(
                "unexpected component ref ({}, {}), expected ({exp_role}, {exp_slot})",
                act.cref.role, act.cref.slot
            )));
        }
        let child = by_sha
            .get(&act.child_bytes)
            .ok_or_else(|| Error::BadRequest("missing referenced child component".into()))?;
        if child.kind_code != *exp_kind {
            return Err(Error::BadRequest(format!(
                "ref ({exp_role}, {exp_slot}) points to kind {}, expected {exp_kind}",
                child.kind_code
            )));
        }
    }
    Ok(())
}

fn inspect_leaf(
    expected_kind: u8,
    raw_bytes: &[u8],
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<RawCounts> {
    let mut r = ByteReader::new(raw_bytes);
    if r.u8()? != SHARE_MAGIC || r.u8()? != SHARE_VERSION {
        return Err(Error::BadRequest("invalid leaf VF\\x01 header".into()));
    }
    let kind = r.u8()?;
    if kind != expected_kind {
        return Err(Error::BadRequest("leaf kind code mismatch".into()));
    }
    let _name = r.str(96)?;
    let mut out = RawCounts::default();
    match kind {
        1 | 6 => {
            let p = read_patch(&mut r, modules, banks)?;
            out.instrument_count = i16::from(kind == 1);
            out.voice_count = if kind == 1 { p.voices } else { 0 };
            out.module_count = p.creative_count;
            out.wire_count = p.wire_count;
            out.mod_count = p.mod_count;
            if p.unison > 1 {
                out.base_flags |= 2;
            }
            if p.has_lanes {
                out.base_flags |= 32;
            }
        }
        4 => {
            let (bars, meter_packed) = read_time_header(&mut r)?;
            out.bars = bars;
            out.meter_packed = meter_packed;
            out.note_count = read_notes_piece(&mut r)?;
        }
        5 => {
            let (bars, meter_packed) = read_time_header(&mut r)?;
            let (pads, hits) = read_drums_piece(&mut r, modules)?;
            out.bars = bars;
            out.meter_packed = meter_packed;
            out.pad_count = pads;
            out.note_count = hits;
        }
        _ => return Err(Error::BadRequest("invalid leaf document kind".into())),
    }
    r.ensure_done("leaf component")?;
    Ok(out)
}

fn read_composite_header(r: &mut ByteReader<'_>, expected_kind: u8) -> Result<()> {
    if r.u8()? != COMPOSITE_MAGIC || r.u8()? != COMPOSITE_VERSION {
        return Err(Error::BadRequest("invalid composite C\\x01 header".into()));
    }
    if r.u8()? != expected_kind {
        return Err(Error::BadRequest("composite kind code mismatch".into()));
    }
    Ok(())
}

fn inspect_sketch_composite(
    raw_bytes: &[u8],
    sorted_refs: &[ResolvedRef],
    by_sha: &HashMap<[u8; 32], InspectedComponent>,
) -> Result<RawCounts> {
    let mut r = ByteReader::new(raw_bytes);
    read_composite_header(&mut r, 3)?;
    let (bars, meter_packed) = read_time_header(&mut r)?;
    let bpm_x100 = i32::try_from(r.varint()?).unwrap_or(0);
    if !(100..=100_000).contains(&bpm_x100) {
        return Err(Error::BadRequest("sketch tempo out of range".into()));
    }
    let flags = r.u8()?;
    let track_count = r.u8()?;
    if !(1..=4).contains(&track_count) {
        return Err(Error::BadRequest("invalid sequence track count".into()));
    }
    for _ in 0..track_count {
        let _ = r.str(96)?;
    }
    read_sketch_optional_fields(&mut r, flags)?;
    let _scratch = read_note_list(&mut r)?;
    let mut out = RawCounts {
        bars,
        bpm_x100,
        meter_packed,
        instrument_count: i16::from(track_count),
        ..Default::default()
    };
    if (flags & 4) != 0 && read_stored_loops(&mut r)? {
        out.base_flags |= 32;
    }
    r.ensure_done("sketch composite")?;

    let mut expected: Vec<(&str, u8, i16)> = (0..track_count)
        .map(|slot| ("notes_track", slot, 4))
        .collect();
    expected.push(("drums_track", 0, 5));
    assert_expected_refs(sorted_refs, &expected, by_sha)?;

    for item in sorted_refs {
        let ch = &by_sha[&item.child_bytes];
        out.note_count += ch.note_count;
        if item.cref.role == "drums_track" {
            out.pad_count = ch.pad_count;
        }
    }
    Ok(out)
}

fn read_sketch_optional_fields(r: &mut ByteReader<'_>, flags: u8) -> Result<()> {
    if (flags & 8) != 0 {
        let _ = r.str(96)?;
    }
    if (flags & 1) != 0 {
        let _ = r.enum_or_str(&registry().raw.swing_feels)?;
        let _ = r.range16(0.0, 100.0)?;
    }
    if (flags & 2) != 0 {
        let _ = r.u8()?;
        let _ = r.u8()?;
    }
    Ok(())
}

fn inspect_kit_composite(
    raw_bytes: &[u8],
    sorted_refs: &[ResolvedRef],
    by_sha: &HashMap<[u8; 32], InspectedComponent>,
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<RawCounts> {
    let mut r = ByteReader::new(raw_bytes);
    read_composite_header(&mut r, 2)?;
    let pad_count = r.varint()?;
    if !(1..=32).contains(&pad_count) {
        return Err(Error::BadRequest("invalid kit pad count".into()));
    }
    let has_bus_fx = r.bool()?;
    let _bus_name = r.str(96)?;
    let mut out = RawCounts::default();
    let mut expected: Vec<(&str, u8, i16)> = Vec::new();
    for idx in 0..pad_count {
        let slot = u8::try_from(idx).expect("pad index <= 32");
        read_kit_pad(&mut r, slot, &mut out, &mut expected, modules, banks)?;
    }
    if has_bus_fx {
        expected.push(("kit_bus", 0, 6));
    }
    r.ensure_done("kit composite")?;
    assert_expected_refs(sorted_refs, &expected, by_sha)?;

    for item in sorted_refs {
        let ch = &by_sha[&item.child_bytes];
        out.module_count += ch.module_count;
        out.wire_count += ch.wire_count;
        out.mod_count += ch.mod_count;
    }
    Ok(out)
}

fn read_kit_pad(
    r: &mut ByteReader<'_>,
    slot: u8,
    out: &mut RawCounts,
    expected: &mut Vec<(&'static str, u8, i16)>,
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<()> {
    let _name = r.str(96)?;
    let _level = r.range16(0.0, 2.0)?;
    let _pan = r.signed16()?;
    let _gate = r.varint()?;
    let _choke = r.u8()?;
    match r.u8()? {
        0 => {}
        1 => {
            out.pad_count += 1;
            let _expr = r.u8()?;
            let _port = r.enum_or_str(&INLINE_PAD_OUTS)?;
            let node = read_module_node(r, modules, banks)?;
            if !node.builtin {
                out.module_count += 1;
            }
        }
        2 => {
            out.pad_count += 1;
            expected.push(("kit_pad", slot, 1));
        }
        _ => return Err(Error::BadRequest("unknown kit pad storage mode".into())),
    }
    Ok(())
}

fn read_project_slots_and_strips(
    r: &mut ByteReader<'_>,
    expected: &mut Vec<(&'static str, u8, i16)>,
) -> Result<(u8, u8)> {
    let slot_count = r.u8()?;
    if !(1..=4).contains(&slot_count) {
        return Err(Error::BadRequest("invalid project instrument count".into()));
    }
    for slot in 0..slot_count {
        expected.push(("inst_a", slot, 1));
        let flags = r.u8()?;
        let _name = r.str(96)?;
        if (flags & 16) != 0 {
            let _label = r.str(96)?;
        }
        if (flags & 2) != 0 {
            let _alt = r.str(96)?;
            expected.push(("inst_b", slot, 1));
        }
    }
    let top_flags = r.u8()?;
    let active_buses: Vec<u8> = (0u8..3).filter(|b| (top_flags & (1 << b)) != 0).collect();
    for _ in 0..=slot_count {
        let _vol = r.norm16()?;
        let _pan = r.norm16()?;
        for _ in &active_buses {
            let _send = r.norm16()?;
        }
    }
    for bus_slot in active_buses {
        let _vol = r.norm16()?;
        let _pan = r.norm16()?;
        if r.bool()? {
            expected.push(("send_fx", bus_slot, 6));
        }
    }
    Ok((slot_count, top_flags))
}

fn apply_project_ref_counts(
    out: &mut RawCounts,
    role: &str,
    ch: &InspectedComponent,
    kit_pads: &mut Option<i16>,
    sketch_pads: &mut i16,
) {
    if role == "inst_a" {
        out.voice_count += ch.voice_count;
    }
    if matches!(role, "inst_a" | "inst_b" | "send_fx" | "kit") {
        out.module_count += ch.module_count;
        out.wire_count += ch.wire_count;
        out.mod_count += ch.mod_count;
    }
    if role == "kit" {
        *kit_pads = Some(ch.pad_count);
    }
    if role == "sketch" {
        out.bars = ch.bars;
        out.bpm_x100 = ch.bpm_x100;
        out.meter_packed = ch.meter_packed;
        out.note_count = ch.note_count;
        *sketch_pads = ch.pad_count;
    }
}

fn inspect_project_composite(
    raw_bytes: &[u8],
    sorted_refs: &[ResolvedRef],
    by_sha: &HashMap<[u8; 32], InspectedComponent>,
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<RawCounts> {
    let mut r = ByteReader::new(raw_bytes);
    read_composite_header(&mut r, 0)?;
    let _volume = r.norm16()?;
    let mut expected: Vec<(&str, u8, i16)> = vec![("sketch", 0, 3)];
    let (slot_count, top_flags) = read_project_slots_and_strips(&mut r, &mut expected)?;
    let has_kit = (top_flags & 8) != 0;
    let has_custom = (top_flags & 16) != 0;
    let _sketch_name = r.str(96)?;
    if has_kit {
        let _kit_name = r.str(96)?;
        expected.push(("kit", 0, 2));
    }
    let lanes_a = read_standalone_lanes(&mut r)?;
    let lanes_b = read_standalone_lanes(&mut r)?;
    let mut out = RawCounts {
        instrument_count: i16::from(slot_count),
        ..Default::default()
    };
    if lanes_a + lanes_b > 0 {
        out.base_flags |= 32;
    }
    if has_custom {
        let cc = read_patch(&mut r, modules, banks)?;
        out.module_count += cc.creative_count;
        if cc.has_lanes {
            out.base_flags |= 32;
        }
    }
    r.ensure_done("project composite")?;
    assert_expected_refs(sorted_refs, &expected, by_sha)?;

    let mut kit_pads = None;
    let mut sketch_pads = 0;
    for item in sorted_refs {
        apply_project_ref_counts(
            &mut out,
            &item.cref.role,
            &by_sha[&item.child_bytes],
            &mut kit_pads,
            &mut sketch_pads,
        );
    }
    out.pad_count = kit_pads.unwrap_or(sketch_pads);
    Ok(out)
}

fn merge_child_sets(
    sorted_refs: &[ResolvedRef],
    by_sha: &HashMap<[u8; 32], InspectedComponent>,
    modules: &mut BTreeSet<usize>,
    banks: &mut BTreeSet<usize>,
) -> Result<i16> {
    let mut child_flags: i16 = 0;
    for item in sorted_refs {
        let child = by_sha
            .get(&item.child_bytes)
            .ok_or_else(|| Error::BadRequest("DAG cycle or missing child component".into()))?;
        for &m in &child.module_codes {
            modules.insert(usize::try_from(m).unwrap_or(0));
        }
        for &b in &child.bank_codes {
            banks.insert(usize::try_from(b).unwrap_or(0));
        }
        child_flags |= child.feature_bits & (1 | 2 | 32 | 64 | 256);
        if item.cref.role == "send_fx" || item.cref.role == "kit_bus" {
            child_flags |= 64;
        }
        if item.cref.role == "kit_pad" {
            child_flags |= 256;
        }
    }
    Ok(child_flags)
}

fn topological_order(records: &[ComponentRecord]) -> Result<Vec<usize>> {
    let mut idx_by_sha: BTreeMap<[u8; 32], usize> = BTreeMap::new();
    for (idx, rec) in records.iter().enumerate() {
        let sha = parse_sha256_hex(&rec.sha256)?;
        if idx_by_sha.insert(sha, idx).is_some() {
            return Err(Error::BadRequest(format!(
                "duplicate component {} in bundle",
                rec.sha256
            )));
        }
    }
    let mut state = vec![0u8; records.len()];
    let mut order = Vec::with_capacity(records.len());
    for start in 0..records.len() {
        if state[start] == 0 {
            dfs_visit(start, records, &idx_by_sha, &mut state, &mut order)?;
        }
    }
    Ok(order)
}

fn dfs_visit(
    idx: usize,
    records: &[ComponentRecord],
    idx_by_sha: &BTreeMap<[u8; 32], usize>,
    state: &mut [u8],
    order: &mut Vec<usize>,
) -> Result<()> {
    state[idx] = 1;
    for cref in &records[idx].refs {
        let child_sha = parse_sha256_hex(&cref.child_sha256)?;
        let &child_idx = idx_by_sha.get(&child_sha).ok_or_else(|| {
            Error::BadRequest(format!(
                "component {} references missing child {}",
                records[idx].sha256, cref.child_sha256
            ))
        })?;
        if state[child_idx] == 1 {
            return Err(Error::BadRequest("cycle detected in component DAG".into()));
        }
        if state[child_idx] == 0 {
            dfs_visit(child_idx, records, idx_by_sha, state, order)?;
        }
    }
    state[idx] = 2;
    order.push(idx);
    Ok(())
}

fn inspect_single_record(
    rec: &ComponentRecord,
    by_sha: &HashMap<[u8; 32], InspectedComponent>,
) -> Result<InspectedComponent> {
    let reg = registry();
    let kind_u8 = reg
        .kind_code(&rec.kind)
        .ok_or_else(|| Error::BadRequest(format!("unknown document kind {}", rec.kind)))?;
    let expected_sha = parse_sha256_hex(&rec.sha256)?;
    let compressed_bytes = decode_base64url(&rec.own_bytes_b64)?;
    let raw_bytes = inflate_raw_deflate(&compressed_bytes)?;
    if raw_bytes.len() != rec.raw_size {
        return Err(Error::BadRequest(format!(
            "component {} rawSize mismatch (declared {}, actual {})",
            rec.sha256,
            rec.raw_size,
            raw_bytes.len()
        )));
    }
    let sorted_refs = sort_refs(&rec.refs)?;
    let actual_sha = compute_component_sha256(kind_u8, &raw_bytes, &sorted_refs)?;
    if actual_sha != expected_sha {
        return Err(Error::BadRequest(format!(
            "component SHA-256 verification failed for {}",
            rec.sha256
        )));
    }

    let mut modules = BTreeSet::new();
    let mut banks = BTreeSet::new();
    let child_flags = merge_child_sets(&sorted_refs, by_sha, &mut modules, &mut banks)?;
    let counts = match kind_u8 {
        0 => inspect_project_composite(&raw_bytes, &sorted_refs, by_sha, &mut modules, &mut banks)?,
        2 => inspect_kit_composite(&raw_bytes, &sorted_refs, by_sha, &mut modules, &mut banks)?,
        3 => inspect_sketch_composite(&raw_bytes, &sorted_refs, by_sha)?,
        1 | 4..=6 => {
            if !sorted_refs.is_empty() {
                return Err(Error::BadRequest(
                    "leaf component must not have refs".into(),
                ));
            }
            inspect_leaf(kind_u8, &raw_bytes, &mut modules, &mut banks)?
        }
        _ => return Err(Error::BadRequest("unsupported kind code".into())),
    };

    let kind_code = i16::from(kind_u8);
    let feature_bits = compute_derived_features(
        kind_code,
        counts.base_flags | child_flags,
        &modules,
        &banks,
        &counts,
    );
    let module_codes: Vec<i16> = modules
        .iter()
        .map(|&c| i16::try_from(c).unwrap_or(0))
        .collect();
    let bank_codes: Vec<i16> = banks
        .iter()
        .map(|&c| i16::try_from(c).unwrap_or(0))
        .collect();
    let canonical_refs: Vec<ComponentRef> = sorted_refs
        .into_iter()
        .map(|mut item| {
            item.cref.child_sha256 = item.cref.child_sha256.to_ascii_lowercase();
            item.cref
        })
        .collect();

    Ok(InspectedComponent {
        sha256_bytes: expected_sha,
        sha256_hex: hex::encode(expected_sha),
        kind_code,
        compressed_bytes,
        raw_size: i32::try_from(raw_bytes.len()).unwrap_or(i32::MAX),
        refs: canonical_refs,
        module_codes,
        bank_codes,
        module_bits: to_bit_string(&modules, 128),
        bank_bits: to_bit_string(&banks, 64),
        feature_bits,
        instrument_count: counts.instrument_count,
        voice_count: counts.voice_count,
        module_count: counts.module_count,
        wire_count: counts.wire_count,
        mod_count: counts.mod_count,
        pad_count: counts.pad_count,
        bars: counts.bars,
        bpm_x100: counts.bpm_x100,
        meter_packed: counts.meter_packed,
        note_count: counts.note_count,
    })
}

pub fn inspect_and_validate_bundle(
    bundle: &ComponentBundle,
) -> Result<(Vec<InspectedComponent>, [u8; 32])> {
    if bundle.version != 1 {
        return Err(Error::BadRequest(format!(
            "unsupported component bundle version {}",
            bundle.version
        )));
    }
    if bundle.components.is_empty() || bundle.components.len() > 256 {
        return Err(Error::BadRequest(
            "bundle component count must be between 1 and 256".into(),
        ));
    }
    let root_sha = parse_sha256_hex(&bundle.root_sha256)?;
    let order = topological_order(&bundle.components)?;
    let mut by_sha: HashMap<[u8; 32], InspectedComponent> =
        HashMap::with_capacity(bundle.components.len());
    let mut ordered = Vec::with_capacity(bundle.components.len());
    for idx in order {
        let inspected = inspect_single_record(&bundle.components[idx], &by_sha)?;
        by_sha.insert(inspected.sha256_bytes, inspected.clone());
        ordered.push(inspected);
    }
    if !by_sha.contains_key(&root_sha) {
        return Err(Error::BadRequest(
            "bundle rootSha256 is not present in components".into(),
        ));
    }
    Ok((ordered, root_sha))
}
