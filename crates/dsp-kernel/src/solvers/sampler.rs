//! Domain-agnostic cubic-interpolated PCM slab player with zone/layer lookup,
//! round-robin counter, velocity layer cross-blend, loop crossfade, release tail slab,
//! tail handoff on retrigger, and hit-density excitation response.

use alloc::collections::BTreeMap;

use crate::kernel::SampleSlab;
use crate::math;
use crate::simd::F64x4;

pub const SAMPLER_STATE_STRIDE: usize = 34;
pub const SAMPLER_RR_STRIDE: usize = 4;
pub const SAMPLER_CFG_HEADER: usize = 15;

#[inline(always)]
fn sqrt_s(x: f64) -> f64 {
    F64x4::splat(x.max(0.0)).sqrt().lane(0)
}

#[inline(always)]
fn soft_drive(x: f64, drive: f64) -> f64 {
    if drive <= 1.0001 {
        return x;
    }
    (drive * x) / sqrt_s(1.0 + (drive * drive - 1.0) * x * x)
}

#[inline(always)]
fn soft_glue(x: f64) -> f64 {
    let ax = x.abs();
    if ax <= 0.85 {
        return x;
    }
    let y = 0.85 + 0.15 * math::tanh_s((ax - 0.85) / 0.15);
    if x < 0.0 { -y } else { y }
}

#[inline(always)]
fn next_noise(seed_cell: &mut f64) -> f64 {
    let mut s = (*seed_cell as u32)
        .wrapping_mul(1_664_525)
        .wrapping_add(1_013_904_223);
    if s == 0 {
        s = 0x1357_9bdf;
    }
    *seed_cell = s as f64;
    ((s >> 8) as f64) * (2.0 / 16_777_216.0) - 1.0
}

#[inline(always)]
fn decode_slab_marker(raw_marker: f64) -> (bool, u32) {
    let mapped = raw_marker < 0.0;
    let id = (if mapped {
        math::round_js_s(-raw_marker - 1.0)
    } else {
        math::round_js_s(raw_marker - 1.0)
    }) as u32;
    (mapped, id)
}

#[inline(always)]
fn cubic_slab_sample(slab: &SampleSlab, ch: usize, t: f64, lo: usize, hi: usize) -> f64 {
    if slab.frames == 0 || hi == 0 {
        return 0.0;
    }
    let stride = (slab.channels as usize).max(1);
    let c_off = ch.min(stride - 1);
    let max_idx = hi.saturating_sub(1).min(slab.frames - 1);
    let min_idx = lo.min(max_idx);
    let i_raw = F64x4::splat(t).floor().lane(0) as isize;
    let i = i_raw.clamp(min_idx as isize, max_idx as isize) as usize;
    let f = t - (i as f64);
    let im1 = i.saturating_sub(1).max(min_idx);
    let ip1 = (i + 1).min(max_idx);
    let ip2 = (i + 2).min(max_idx);

    let x = slab.data[im1 * stride + c_off] as f64;
    let b = slab.data[i * stride + c_off] as f64;
    let c = slab.data[ip1 * stride + c_off] as f64;
    let y = slab.data[ip2 * stride + c_off] as f64;
    b + 0.5 * f * (c - x + f * (2.0 * x - 5.0 * b + 4.0 * c - y + f * (3.0 * (b - c) + y - x)))
}

fn choose_zone(
    zones: &[f64],
    zone_count: usize,
    note: f64,
    layer: f64,
    take: usize,
    avoid_idx: Option<usize>,
) -> usize {
    let mut matches = 0_usize;
    let mut best = 0_usize;
    let mut distance = f64::INFINITY;
    for i in 0..zone_count {
        let z = &zones[i * 5..i * 5 + 5];
        let d = (z[1] - note).max(note - z[2]).max(0.0) + (layer - z[3]).abs() * 128.0;
        if d < distance {
            best = i;
            distance = d;
        }
        if d == 0.0 {
            matches += 1;
        }
    }
    if matches <= 1 {
        return best;
    }
    let mut chosen = pick_matching_zone(zones, zone_count, note, layer, take % matches, best);
    if avoid_idx == Some(chosen) {
        chosen = pick_matching_zone(zones, zone_count, note, layer, (take + 1) % matches, best);
    }
    chosen
}

fn pick_matching_zone(
    zones: &[f64],
    zone_count: usize,
    note: f64,
    layer: f64,
    mut pick: usize,
    fallback: usize,
) -> usize {
    for i in 0..zone_count {
        let z = &zones[i * 5..i * 5 + 5];
        if (z[3] - layer).abs() < 0.5 && z[1] <= note && note <= z[2] {
            if pick == 0 {
                return i;
            }
            pick -= 1;
        }
    }
    fallback
}

#[derive(Clone, Copy)]
pub struct SamplePlayInputs {
    pub trig: f64,
    pub gate: f64,
    pub attack: f64,
    pub pitch: f64,
    pub vel: f64,
    pub start_cv: f64,
    pub rate_cv: f64,
    pub select_cv: f64,
    pub sample_lock_slab: f64,
    pub p_start: f64,
    pub p_end: f64,
    pub p_root: f64,
    pub p_fine: f64,
    pub p_attack: f64,
    pub p_release: f64,
    pub p_gain: f64,
    pub p_pan: f64,
    pub p_mode: f64,
    pub p_reverse: f64,
    pub p_tracking: f64,
    pub p_dynamics: f64,
    pub p_blend: f64,
    pub p_crossfade: f64,
    pub p_damper: f64,
    pub p_drive: f64,
    pub p_roll: f64,
}

/// Decays the cross-voice hit-density envelope once per audio sample.
pub fn decay_shared_retrig_state(rr: &mut [f64], cfg: &[f64], sr: f64) {
    if rr.len() < SAMPLER_RR_STRIDE || cfg.len() < SAMPLER_CFG_HEADER {
        return;
    }
    if rr[1] > 1e-6 {
        let profile = math::round_js_s(cfg[13]) as i32;
        let tau = if profile == 2 { 0.32 } else { 0.16 };
        let keep = (1.0 - 1.0 / (sr * tau).max(1.0)).max(0.0);
        rr[1] *= keep;
        if rr[1] < 1e-6 {
            rr[1] = 0.0;
        }
    }
}

fn handoff_active_to_tail(st: &mut [f64], p_roll: f64) {
    if st[0] <= 0.5 || st[10] <= 0.005 || p_roll <= 0.001 {
        return;
    }
    st[20] = 1.0;
    st[21] = st[1];
    st[22] = st[8];
    st[23] = st[3];
    st[24] = st[4];
    st[25] = if st[27].abs() > 1e-6 { st[27] } else { 1.0 };
    st[26] = (st[10] * st[11]).min(1.25);
}

fn configure_roll_strike(
    st: &mut [f64],
    rr: &mut [f64],
    profile: i32,
    v: f64,
    p_roll: f64,
    is_primary_copy: bool,
) -> f64 {
    let prior = rr[1].clamp(0.0, 1.0);
    let roll_amt = if profile > 0 {
        (prior * p_roll).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let next_hand = if rr[2] >= 0.0 { -1.0 } else { 1.0 };
    if is_primary_copy {
        rr[1] = (rr[1] + 0.38 * (0.4 + 0.6 * v)).min(1.35);
        rr[2] = next_hand;
    }
    let hand = if is_primary_copy { next_hand } else { rr[2] };
    st[28] = roll_amt;
    st[29] = hand;
    st[30] = match profile {
        1 => hand * 0.11 * roll_amt + 0.45 * roll_amt,
        2 => hand * 0.16 * roll_amt,
        3 => hand * 0.09 * roll_amt + 0.35 * roll_amt,
        _ => 0.0,
    };
    st[31] = match profile {
        1 => 2.2 * roll_amt,
        2 => 8.0 * roll_amt,
        3 => 2.5 * roll_amt,
        _ => 0.0,
    };
    roll_amt
}

struct StrikeCtx {
    is_primary_copy: bool,
    note: f64,
    v: f64,
    roll_amt: f64,
}

fn resolve_mapped_zone(
    st: &mut [f64],
    cfg: &[f64],
    rr: &mut [f64],
    slabs: &BTreeMap<u32, SampleSlab>,
    strike: StrikeCtx,
    inp: &SamplePlayInputs,
) -> Option<u32> {
    let zone_count = cfg[14] as usize;
    if zone_count == 0 || cfg.len() < SAMPLER_CFG_HEADER + zone_count * 5 {
        return None;
    }
    let zones = &cfg[SAMPLER_CFG_HEADER..SAMPLER_CFG_HEADER + zone_count * 5];
    let max_layer = (cfg[1] - 1.0).max(0.0);
    let u = strike.v * max_layer;
    let layer = F64x4::splat(u).round_js().lane(0);
    if strike.is_primary_copy {
        rr[0] += 1.0;
    }
    let take = (rr[0] as usize).saturating_sub(1);
    let select_mode = cfg[3] as u32;
    let avoid = if strike.roll_amt > 0.05 && rr[3] > 0.5 {
        Some((rr[3] as usize).saturating_sub(1))
    } else {
        None
    };
    let idx = if select_mode == 1 {
        (F64x4::splat(inp.select_cv).floor().lane(0) as isize).clamp(0, (zone_count - 1) as isize)
            as usize
    } else if select_mode == 2 {
        (F64x4::splat(inp.select_cv * (zone_count as f64))
            .floor()
            .lane(0) as isize)
            .clamp(0, (zone_count - 1) as isize) as usize
    } else {
        choose_zone(zones, zone_count, strike.note, layer, take, avoid)
    };
    if strike.is_primary_copy && select_mode == 0 {
        rr[3] = (idx + 1) as f64;
    }
    st[6] = idx as f64;
    let z = &zones[idx * 5..idx * 5 + 5];
    let slab_id = z[0] as u32;
    st[8] = -(slab_id as f64) - 1.0;
    st[9] = z[4];

    if select_mode == 0 && inp.p_blend > 0.0 && max_layer > 0.0 && (u - layer).abs() > 1e-9 {
        let dir = if u > layer { 1.0 } else { -1.0 };
        let j = choose_zone(zones, zone_count, strike.note, layer + dir, take, None);
        let z_alt = &zones[j * 5..j * 5 + 5];
        let alt_id = z_alt[0] as u32;
        if let Some(alt_slab) = slabs.get(&alt_id)
            && alt_slab.frames > 0
        {
            st[14] = alt_id as f64;
            st[15] = z_alt[4];
            st[13] = (0.5 - (0.5 - (u - layer).abs()) / inp.p_blend).clamp(0.0, 0.5);
            let alt_len = alt_slab.frames as f64;
            st[16] = if inp.p_reverse > 0.5 {
                alt_len * inp.p_end - 1.0
            } else {
                alt_len * inp.p_start
            };
        }
    }
    Some(slab_id)
}

fn trigger_sample_voice(
    st: &mut [f64],
    cfg: &[f64],
    rr: &mut [f64],
    slabs: &BTreeMap<u32, SampleSlab>,
    is_primary_copy: bool,
    inp: &SamplePlayInputs,
) {
    let v = inp.vel.clamp(0.0, 1.0);
    let note = F64x4::splat(inp.pitch).round_js().lane(0).clamp(0.0, 127.0);
    let profile = math::round_js_s(cfg[13]) as i32;

    handoff_active_to_tail(st, inp.p_roll);
    let roll_amt = configure_roll_strike(st, rr, profile, v, inp.p_roll, is_primary_copy);

    let is_mapped_cfg = cfg[0] > 0.5;
    let lock_slab = math::round_js_s(inp.sample_lock_slab) as i64;
    let mapped = is_mapped_cfg && lock_slab < 0;

    st[13] = 0.0; // blend
    st[6] = -1.0; // zone
    st[17] = 0.0; // damper_slab_id

    let slab_id = if !mapped {
        let id = if lock_slab >= 0 {
            lock_slab as u32
        } else {
            cfg[2] as u32
        };
        st[8] = (id as f64) + 1.0;
        st[9] = inp.p_root;
        id
    } else if let Some(id) = resolve_mapped_zone(
        st,
        cfg,
        rr,
        slabs,
        StrikeCtx {
            is_primary_copy,
            note,
            v,
            roll_amt,
        },
        inp,
    ) {
        id
    } else {
        st[0] = 0.0;
        return;
    };

    let Some(slab) = slabs.get(&slab_id).filter(|s| s.frames > 0) else {
        st[0] = 0.0;
        return;
    };
    let len = slab.frames;
    let len_f = len as f64;
    let start_norm = (inp.p_start + inp.start_cv).clamp(0.0, 1.0);
    let mut lo = (F64x4::splat(start_norm * len_f).floor().lane(0) as usize).min(len - 1);
    let hi_raw = -(F64x4::splat(-(inp.p_end * len_f)).floor().lane(0)) as usize;
    let hi = hi_raw.max(lo + 1).min(len);

    // On dense rolls with untouched Start, nudge past the raw dead-air stick click.
    if roll_amt > 0.05 && inp.p_start <= 0.0001 && inp.p_reverse <= 0.5 {
        let nudge_ms = match profile {
            1 => 1.4 * roll_amt,
            2 => 9.0 * roll_amt,
            3 => 1.2 * roll_amt,
            _ => 0.0,
        };
        let nudge_frames = (slab.sample_rate * nudge_ms * 0.001) as usize;
        let max_nudge = (hi - lo) / 8;
        lo = (lo + nudge_frames.min(max_nudge)).min(hi - 1);
    }

    st[2] = len_f;
    st[3] = lo as f64;
    st[4] = hi as f64;
    st[1] = if inp.p_reverse > 0.5 {
        (hi - 1) as f64
    } else {
        lo as f64
    };
    st[0] = 1.0; // playing
    st[10] = 0.0; // env
    st[11] = 1.0 - inp.p_dynamics * (1.0 - v);
    st[5] = note;
    st[12] = 0.0; // released
}

fn render_active_sample_voice(
    st: &mut [f64],
    cfg: &[f64],
    slab: &SampleSlab,
    slabs: &BTreeMap<u32, SampleSlab>,
    sr: f64,
    mapped: bool,
    inp: &SamplePlayInputs,
) -> (f64, f64, f64, f64) {
    let len_f = slab.frames as f64;
    let lo = (st[3] as usize).min(slab.frames - 1);
    let hi = (st[4] as usize).max(lo + 1).min(slab.frames);
    let mode = math::round_js_s(inp.p_mode) as i32;
    let has_gate = cfg[4] > 0.5;
    let hold = mode == 0 || inp.gate > 0.0 || !has_gate;
    if !hold && st[12] < 0.5 {
        st[12] = 1.0;
        if cfg[6] > 0.5 {
            let rel_idx = (F64x4::splat((st[5] - 26.0) / 15.0).round_js().lane(0) as isize)
                .clamp(0, 5) as usize;
            st[17] = cfg[7 + rel_idx];
            st[18] = 0.0;
        }
    }
    let eff_attack = inp.p_attack + st[31];
    let env = if hold {
        (st[10] + 1000.0 / (sr * eff_attack).max(1.0)).min(1.0)
    } else {
        (st[10] - 1000.0 / (sr * inp.p_release).max(1.0)).max(0.0)
    };
    st[10] = env;

    let pre_gain = env * st[11];
    let rev = inp.p_reverse > 0.5;
    let dir = if rev { -1.0 } else { 1.0 };
    let speed = (dir * inp.rate_cv.max(0.001) / sr) * math::exp2_s(inp.p_fine / 1200.0);
    let root = if mapped { st[9] } else { inp.p_root };
    let pitch_shift = (inp.pitch - root) * inp.p_tracking + st[30];
    let delta = slab.sample_rate * speed * math::exp2_s(pitch_shift / 12.0);
    st[27] = delta;

    let fade = if mode == 2 && hold {
        (((hi - lo) as f64) * 0.45).min(slab.sample_rate * inp.p_crossfade * 0.001)
    } else {
        0.0
    };
    let cursor = st[1];
    let distance = if rev {
        cursor - (lo as f64)
    } else {
        (hi as f64) - cursor
    };
    let mut l = cubic_slab_sample(slab, 0, cursor, lo, hi);
    let mut r = cubic_slab_sample(slab, 1, cursor, lo, hi);
    if fade > 0.0 && distance < fade {
        let x = 1.0 - distance / fade;
        let t = (if rev {
            ((hi - 1) as f64) - x * fade
        } else {
            (lo as f64) + x * fade
        })
        .clamp(lo as f64, (hi - 1) as f64);
        l += (cubic_slab_sample(slab, 0, t, lo, hi) - l) * x;
        r += (cubic_slab_sample(slab, 1, t, lo, hi) - r) * x;
    }
    if st[13] > 0.0
        && let Some(alt) = slabs.get(&(st[14] as u32))
        && alt.frames > 0
    {
        let alt_t = st[16];
        if alt_t >= 0.0 && alt_t < (alt.frames as f64) {
            let bl = st[13];
            l += (cubic_slab_sample(alt, 0, alt_t, 0, alt.frames) - l) * bl;
            r += (cubic_slab_sample(alt, 1, alt_t, 0, alt.frames) - r) * bl;
            let alt_shift = (inp.pitch - st[15]) * inp.p_tracking + st[30];
            st[16] = alt_t + speed * alt.sample_rate * math::exp2_s(alt_shift / 12.0);
        }
    }
    l *= pre_gain;
    r *= pre_gain;

    let pos_out = cursor / len_f;
    st[19] = pos_out;
    let next_cur = cursor + delta;
    st[1] = next_cur;
    let mut end_trig = 0.0;
    if next_cur >= (hi as f64) || next_cur < (lo as f64) || env <= 0.0 {
        if mode == 2 && hold && env > 0.0 {
            let wrapped = (if rev {
                ((hi - 1) as f64) - fade
            } else {
                (lo as f64) + fade
            })
            .clamp(lo as f64, (hi - 1) as f64);
            st[1] = wrapped;
            if st[13] > 0.0
                && let Some(alt) = slabs.get(&(st[14] as u32))
            {
                st[16] = (wrapped / len_f) * (alt.frames as f64);
            }
        } else {
            st[0] = 0.0;
            end_trig = 1.0;
        }
    }
    (l, r, pos_out, end_trig)
}

fn mix_handoff_tail(
    st: &mut [f64],
    slabs: &BTreeMap<u32, SampleSlab>,
    sr: f64,
    profile: i32,
    p_roll: f64,
    l: &mut f64,
    r: &mut f64,
) {
    if st[20] <= 0.5 {
        return;
    }
    let (_, slab_id) = decode_slab_marker(st[22]);
    let Some(slab) = slabs.get(&slab_id).filter(|s| s.frames > 0) else {
        st[20] = 0.0;
        return;
    };
    let lo = (st[23] as usize).min(slab.frames - 1);
    let hi = (st[24] as usize).max(lo + 1).min(slab.frames);
    let cur = st[21];
    let g = st[26];
    *l += cubic_slab_sample(slab, 0, cur, lo, hi) * g;
    *r += cubic_slab_sample(slab, 1, cur, lo, hi) * g;

    let tau = match profile {
        2 => 0.18 + 0.52 * p_roll,
        1 => 0.06 + 0.14 * p_roll,
        3 => 0.035 + 0.085 * p_roll,
        _ => 0.008,
    };
    let next_g = g * (1.0 - 1.0 / (sr * tau).max(1.0)).max(0.0);
    let next_cur = cur + st[25];
    st[21] = next_cur;
    st[26] = next_g;
    if next_g < 1e-4 || next_cur >= (hi as f64) || next_cur < (lo as f64) {
        st[20] = 0.0;
        st[26] = 0.0;
    }
}

fn mix_retrig_bed(
    st: &mut [f64],
    rr_energy: f64,
    profile: i32,
    p_roll: f64,
    l: &mut f64,
    r: &mut f64,
) {
    if (profile != 1 && profile != 2) || p_roll <= 0.001 {
        return;
    }
    let roll_env = (rr_energy * p_roll).clamp(0.0, 1.0);
    if roll_env <= 0.03 {
        return;
    }
    let active_body = (if st[0] > 0.5 { st[10] * st[11] } else { 0.0 } + st[26]).min(1.2);
    if active_body <= 1e-4 {
        return;
    }
    let n1 = next_noise(&mut st[32]);
    let n2 = next_noise(&mut st[32]);
    let lp_coeff = if profile == 1 { 0.25 } else { 0.38 };
    let lp = st[33] + lp_coeff * (n1 - st[33]);
    st[33] = lp;
    let hp_l = n1 - lp;
    let hp_r = n2 - lp * 0.5;
    if profile == 1 {
        let dyn_mod = 0.55 + 0.45 * (l.abs() + r.abs()).min(1.0);
        let amt = 0.30 * roll_env * roll_env * active_body * dyn_mod;
        *l += hp_l * amt;
        *r += (hp_l * 0.55 + hp_r * 0.83) * amt;
    } else {
        let amt = 0.22 * roll_env * roll_env * active_body;
        *l += hp_l * amt;
        *r += (hp_l * 0.45 + hp_r * 0.89) * amt;
    }
}

fn mix_damper_tail(
    st: &mut [f64],
    slabs: &BTreeMap<u32, SampleSlab>,
    sr: f64,
    inp: &SamplePlayInputs,
    l: &mut f64,
    r: &mut f64,
) {
    if st[17] <= 0.5 {
        return;
    }
    let damp_id = st[17] as u32;
    let Some(damp) = slabs.get(&damp_id).filter(|d| d.frames > 0) else {
        st[17] = 0.0;
        return;
    };
    let tail = st[18];
    let i = tail as usize;
    if i >= damp.frames {
        st[17] = 0.0;
        return;
    }
    let stride = (damp.channels as usize).max(1);
    let g = inp.p_damper * inp.p_gain * st[11] * 0.13;
    *l += (damp.data[i * stride] as f64) * g;
    *r += (damp.data[i * stride + (stride - 1)] as f64) * g;
    let next_tail = tail + damp.sample_rate / sr;
    st[18] = next_tail;
    if (next_tail as usize) >= damp.frames {
        st[17] = 0.0;
    }
}

/// Returns `(stereo_l, stereo_r, position_cv, end_trig)`.
pub fn step_sample_play_lane(
    st: &mut [f64],
    cfg: &[f64],
    rr: &mut [f64],
    slabs: &BTreeMap<u32, SampleSlab>,
    sr: f64,
    is_primary_copy: bool,
    inp: &SamplePlayInputs,
) -> (f64, f64, f64, f64) {
    if st.len() < SAMPLER_STATE_STRIDE
        || cfg.len() < SAMPLER_CFG_HEADER
        || rr.len() < SAMPLER_RR_STRIDE
    {
        return (0.0, 0.0, 0.0, 0.0);
    }
    let profile = math::round_js_s(cfg[13]) as i32;
    let has_trig = cfg[5] > 0.5;
    let high = inp.trig > 0.0 || (!has_trig && inp.gate > 0.0);
    let prev_high = st[7] > 0.5;
    if high && (!prev_high || inp.attack > 0.5) {
        trigger_sample_voice(st, cfg, rr, slabs, is_primary_copy, inp);
    }
    st[7] = if high { 1.0 } else { 0.0 };

    let mut l = 0.0;
    let mut r = 0.0;
    let mut end_trig = 0.0;
    let mut pos_out = st[19];

    if st[0] > 0.5 {
        let (mapped, slab_id) = decode_slab_marker(st[8]);
        if let Some(slab) = slabs.get(&slab_id).filter(|s| s.frames > 0) {
            (l, r, pos_out, end_trig) =
                render_active_sample_voice(st, cfg, slab, slabs, sr, mapped, inp);
        } else {
            st[0] = 0.0;
        }
    }

    let overlapping = st[20] > 0.5;
    mix_handoff_tail(st, slabs, sr, profile, inp.p_roll, &mut l, &mut r);
    mix_retrig_bed(st, rr[1], profile, inp.p_roll, &mut l, &mut r);

    if overlapping || st[28] > 0.05 {
        l = soft_glue(l);
        r = soft_glue(r);
    }
    l = soft_drive(l, inp.p_drive) * inp.p_gain;
    r = soft_drive(r, inp.p_drive) * inp.p_gain;

    mix_damper_tail(st, slabs, sr, inp, &mut l, &mut r);

    let hand_pan = match profile {
        1 => st[29] * 0.10 * st[28],
        2 => st[29] * 0.14 * st[28],
        3 => st[29] * 0.08 * st[28],
        _ => 0.0,
    };
    let pan = (inp.p_pan + hand_pan).clamp(-1.0, 1.0);
    l *= sqrt_s(1.0 - pan);
    r *= sqrt_s(1.0 + pan);
    (l, r, pos_out, end_trig)
}
