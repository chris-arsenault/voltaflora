use crate::codec_node::read_effect_chain;
use crate::error::{Error, Result};
use crate::registry::registry;
use crate::stream::ByteReader;
use std::collections::{BTreeMap, BTreeSet};

const METER_UNITS: [u8; 4] = [2, 4, 8, 16];

pub fn read_time_header(r: &mut ByteReader<'_>) -> Result<(i16, i16)> {
    let bars = r.u8()?;
    if bars == 0 || bars > 64 {
        return Err(Error::BadRequest("invalid bar count".into()));
    }
    let packed = r.u8()?;
    let beats = (packed >> 2) + 1;
    let unit = METER_UNITS[usize::from(packed & 3)];
    let meter_packed = (i16::from(beats) << 8) | i16::from(unit);
    Ok((i16::from(bars), meter_packed))
}

fn read_slides(r: &mut ByteReader<'_>) -> Result<()> {
    let len = r.varint()?;
    if !(1..=128).contains(&len) {
        return Err(Error::BadRequest("invalid slide pin count".into()));
    }
    for _ in 0..len {
        let _ = r.norm16()?;
        let _ = r.i16()?;
    }
    Ok(())
}

fn read_note_meta(r: &mut ByteReader<'_>) -> Result<()> {
    let flags = r.u8()?;
    if (flags & 16) != 0 {
        let cont_mask = r.u8()?;
        for _ in 0..cont_mask.count_ones() {
            let _ = r.signed16()?;
        }
    }
    if (flags & 32) != 0 {
        read_slides(r)?;
    }
    if (flags & 64) != 0 {
        let str_mask = r.u8()?;
        for bit in 0..3 {
            if (str_mask & (1 << bit)) != 0 {
                let _ = r.str(40)?;
            }
        }
    }
    Ok(())
}

pub fn read_note_list(r: &mut ByteReader<'_>) -> Result<usize> {
    let count = r.varint()?;
    if count > 8192 {
        return Err(Error::BadRequest("too many notes in pattern".into()));
    }
    for _ in 0..count {
        read_single_note(r)?;
    }
    Ok(count)
}

fn read_single_note(r: &mut ByteReader<'_>) -> Result<()> {
    let flags = r.u8()?;
    if (flags & 1) == 0 {
        let _ = r.zigzag()?;
        let _ = r.varint()?;
    } else {
        let _ = r.f64()?;
        let _ = r.f64()?;
    }
    if (flags & 2) != 0 {
        let _ = r.u16()?;
    } else {
        let _ = r.u8()?;
    }
    if (flags & 4) != 0 {
        let _ = r.norm16()?;
    }
    if (flags & 8) != 0 {
        read_note_meta(r)?;
    }
    Ok(())
}

fn read_notes_pattern_bank(r: &mut ByteReader<'_>) -> Result<i32> {
    let order_len = r.varint()?;
    if order_len > 16 {
        return Err(Error::BadRequest("pattern order exceeds 16 bars".into()));
    }
    let mut order = Vec::with_capacity(order_len);
    for _ in 0..order_len {
        order.push(r.u8()?);
    }
    let bank_count = r.varint()?;
    if bank_count > 16 {
        return Err(Error::BadRequest("pattern bank exceeds 16 entries".into()));
    }
    let mut bank = BTreeMap::new();
    for _ in 0..bank_count {
        let key = r.u8()?;
        let count = read_note_list(r)?;
        bank.insert(key, count);
    }
    let total: usize = order
        .iter()
        .map(|k| bank.get(k).copied().unwrap_or(0))
        .sum();
    Ok(i32::try_from(total).unwrap_or(i32::MAX))
}

pub fn read_notes_piece(r: &mut ByteReader<'_>) -> Result<i32> {
    let flags = r.u8()?;
    if (flags & 4) != 0 {
        let _ = r.str(96)?;
    }
    if (flags & 8) != 0 {
        let _ = r.value(0)?;
    }
    if (flags & 16) != 0 {
        let _ = r.varint()?;
    }
    if (flags & 32) != 0 {
        let _ = r.varint()?;
    }
    if (flags & 2) != 0 {
        read_notes_pattern_bank(r)
    } else {
        let count = read_note_list(r)?;
        Ok(i32::try_from(count).unwrap_or(i32::MAX))
    }
}

fn read_step_lock(r: &mut ByteReader<'_>) -> Result<()> {
    let mask = r.u8()?;
    if (mask & 1) != 0 {
        let _ = r.norm16()?;
    }
    if (mask & 2) != 0 {
        let _ = r.range16(0.0, 100.0)?;
    }
    if (mask & 4) != 0 {
        let _ = r.u8()?;
    }
    if (mask & 8) != 0 {
        let _ = r.i16()?;
    }
    if (mask & 16) != 0 {
        let _ = r.u8()?;
    }
    if (mask & 32) != 0 {
        let _ = r.u8()?;
    }
    Ok(())
}

fn read_drum_cell(r: &mut ByteReader<'_>) -> Result<usize> {
    let flags = r.u8()?;
    let hit_count = if (flags & 1) != 0 {
        let mask = r.u16()?;
        mask.count_ones() as usize
    } else {
        let count = r.varint()?;
        if count > 2048 {
            return Err(Error::BadRequest("too many drum hits".into()));
        }
        for _ in 0..count {
            let _ = r.varint()?;
        }
        count
    };
    if (flags & 2) != 0 {
        let s_count = r.varint()?;
        if s_count > 2048 {
            return Err(Error::BadRequest("too many drum step locks".into()));
        }
        for _ in 0..s_count {
            let _ = r.varint()?;
            read_step_lock(r)?;
        }
    }
    Ok(hit_count)
}

fn read_drum_row_scalars(r: &mut ByteReader<'_>, mask: u8) -> Result<()> {
    if (mask & 1) != 0 {
        let _ = r.norm16()?;
    }
    if (mask & 2) != 0 {
        let _ = r.norm16()?;
    }
    if (mask & 4) != 0 {
        let _ = r.u8()?;
    }
    if (mask & 8) != 0 {
        let _ = r.u8()?;
    }
    if (mask & 16) != 0 {
        let _ = r.bool()?;
    }
    if (mask & 32) != 0 {
        let _ = r.bool()?;
    }
    Ok(())
}

fn read_drum_row_meta(r: &mut ByteReader<'_>, modules: &mut BTreeSet<usize>) -> Result<usize> {
    let _sound = r.u8()?;
    let _div = r.enum_or_str(&registry().raw.drum_divisions)?;
    let hits = read_drum_cell(r)?;
    let mask = r.u8()?;
    read_drum_row_scalars(r, mask)?;
    if (mask & 64) != 0 {
        read_effect_chain(r, modules)?;
    }
    if (mask & 128) != 0 {
        let _ = r.value(0)?;
    }
    Ok(hits)
}

fn read_drum_patterns(r: &mut ByteReader<'_>, base_rows: &[usize]) -> Result<(i16, i32)> {
    let order_len = r.varint()?;
    if order_len > 16 {
        return Err(Error::BadRequest("drum order exceeds 16 bars".into()));
    }
    let mut order = Vec::with_capacity(order_len);
    for _ in 0..order_len {
        order.push(r.u8()?);
    }
    let bank_count = r.varint()?;
    if bank_count > 16 {
        return Err(Error::BadRequest(
            "drum pattern bank exceeds 16 beats".into(),
        ));
    }
    let mut bank: BTreeMap<u8, Vec<usize>> = BTreeMap::new();
    for _ in 0..bank_count {
        let key = r.u8()?;
        let cell_count = r.varint()?;
        if cell_count > 32 {
            return Err(Error::BadRequest("beat lane count exceeds 32".into()));
        }
        let mut cells = Vec::with_capacity(cell_count);
        for _ in 0..cell_count {
            cells.push(read_drum_cell(r)?);
        }
        bank.insert(key, cells);
    }
    Ok(tally_drum_patterns(&order, &bank, base_rows))
}

fn tally_drum_patterns(
    order: &[u8],
    bank: &BTreeMap<u8, Vec<usize>>,
    base_rows: &[usize],
) -> (i16, i32) {
    let mut active = BTreeSet::new();
    for (idx, &hits) in base_rows.iter().enumerate() {
        if hits > 0 {
            active.insert(idx);
        }
    }
    let mut total_hits: usize = 0;
    for bar_num in order {
        if let Some(cells) = bank.get(bar_num) {
            for (idx, &hits) in cells.iter().enumerate() {
                total_hits += hits;
                if hits > 0 {
                    active.insert(idx);
                }
            }
        }
    }
    (
        i16::try_from(active.len()).unwrap_or(i16::MAX),
        i32::try_from(total_hits).unwrap_or(i32::MAX),
    )
}

pub fn read_drums_piece(
    r: &mut ByteReader<'_>,
    modules: &mut BTreeSet<usize>,
) -> Result<(i16, i32)> {
    let flags = r.u8()?;
    if (flags & 1) != 0 {
        let _ = r.str(96)?;
    }
    let row_count = r.varint()?;
    if row_count > 32 {
        return Err(Error::BadRequest("too many drum lanes".into()));
    }
    let mut rows = Vec::with_capacity(row_count);
    for _ in 0..row_count {
        rows.push(read_drum_row_meta(r, modules)?);
    }
    if (flags & 2) != 0 {
        read_drum_patterns(r, &rows)
    } else {
        let pad_count = rows.iter().filter(|&&n| n > 0).count();
        let hit_count: usize = rows.iter().sum();
        Ok((
            i16::try_from(pad_count).unwrap_or(i16::MAX),
            i32::try_from(hit_count).unwrap_or(i32::MAX),
        ))
    }
}

pub fn read_standalone_lanes(r: &mut ByteReader<'_>) -> Result<usize> {
    let count = r.varint()?;
    if count > 128 {
        return Err(Error::BadRequest(
            "too many standalone automation lanes".into(),
        ));
    }
    for _ in 0..count {
        let _dest = r.str(128)?;
        let flags = r.u8()?;
        let _ = r.curve_points(8.0)?;
        if (flags & 8) != 0 {
            let _ = r.value(0)?;
        }
    }
    Ok(count)
}

pub fn read_stored_loops(r: &mut ByteReader<'_>) -> Result<bool> {
    let count = r.varint()?;
    if count > 64 {
        return Err(Error::BadRequest("too many stored scratchpad loops".into()));
    }
    let mut any_lanes = false;
    for _ in 0..count {
        let _ = read_note_list(r)?;
        if read_standalone_lanes(r)? > 0 {
            any_lanes = true;
        }
    }
    Ok(any_lanes)
}
