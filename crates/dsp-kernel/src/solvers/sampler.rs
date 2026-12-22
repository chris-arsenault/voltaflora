//! Domain-agnostic cubic-interpolated PCM slab player with zone/layer lookup,
//! round-robin counter, velocity layer cross-blend, loop crossfade, and release tail slab.

use alloc::collections::BTreeMap;

use crate::kernel::SampleSlab;
use crate::math;
use crate::simd::F64x4;

pub const SAMPLER_STATE_STRIDE: usize = 20;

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

fn choose_zone(zones: &[f64], zone_count: usize, note: f64, layer: f64, take: usize) -> usize {
    let mut matches = 0_usize;
    let mut best = 0_usize;
    let mut distance = f64::INFINITY;
    for i in 0..zone_count {
        let z = &zones[i * 5..i * 5 + 5];
        let z_lo = z[1];
        let z_hi = z[2];
        let z_layer = z[3];
        let d = (z_lo - note).max(note - z_hi).max(0.0) + (layer - z_layer).abs() * 128.0;
        if d < distance {
            best = i;
            distance = d;
        }
        if d == 0.0 {
            matches += 1;
        }
    }
    if matches > 1 {
        let mut pick = take % matches;
        for i in 0..zone_count {
            let z = &zones[i * 5..i * 5 + 5];
            if (z[3] - layer).abs() < 0.5 && z[1] <= note && note <= z[2] {
                if pick == 0 {
                    return i;
                }
                pick -= 1;
            }
        }
    }
    best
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
}

fn trigger_sample_voice(
    st: &mut [f64],
    cfg: &[f64],
    rr_step: &mut f64,
    slabs: &BTreeMap<u32, SampleSlab>,
    is_primary_copy: bool,
    inp: &SamplePlayInputs,
) {
    let v = inp.vel.clamp(0.0, 1.0);
    let note = F64x4::splat(inp.pitch).round_js().lane(0).clamp(0.0, 127.0);
    let is_mapped_cfg = cfg[0] > 0.5;
    let lock_slab = math::round_js_s(inp.sample_lock_slab) as i64;
    let mapped = is_mapped_cfg && lock_slab < 0;

    st[13] = 0.0; // blend
    st[6] = -1.0; // zone
    st[17] = 0.0; // damper_slab_id

    let slab_id: u32;
    if !mapped {
        slab_id = if lock_slab >= 0 {
            lock_slab as u32
        } else {
            cfg[2] as u32
        };
        st[8] = (slab_id as f64) + 1.0; // +1 marker: unmapped
        st[9] = inp.p_root;
    } else {
        let zone_count = cfg[13] as usize;
        if zone_count == 0 || cfg.len() < 14 + zone_count * 5 {
            st[0] = 0.0;
            return;
        }
        let zones = &cfg[14..14 + zone_count * 5];
        let max_layer = (cfg[1] - 1.0).max(0.0);
        let u = v * max_layer;
        let layer = F64x4::splat(u).round_js().lane(0);
        if is_primary_copy {
            *rr_step += 1.0;
        }
        let take = (*rr_step as usize).saturating_sub(1);
        let select_mode = cfg[3] as u32;
        let idx = if select_mode == 1 {
            (F64x4::splat(inp.select_cv).floor().lane(0) as isize)
                .clamp(0, (zone_count - 1) as isize) as usize
        } else if select_mode == 2 {
            (F64x4::splat(inp.select_cv * (zone_count as f64))
                .floor()
                .lane(0) as isize)
                .clamp(0, (zone_count - 1) as isize) as usize
        } else {
            choose_zone(zones, zone_count, note, layer, take)
        };
        st[6] = idx as f64;
        let z = &zones[idx * 5..idx * 5 + 5];
        slab_id = z[0] as u32;
        st[8] = -(slab_id as f64) - 1.0; // negative marker: mapped
        st[9] = z[4];

        if select_mode == 0 && inp.p_blend > 0.0 && max_layer > 0.0 && (u - layer).abs() > 1e-9 {
            let dir = if u > layer { 1.0 } else { -1.0 };
            let j = choose_zone(zones, zone_count, note, layer + dir, take);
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
    }

    let Some(slab) = slabs.get(&slab_id) else {
        st[0] = 0.0;
        return;
    };
    if slab.frames == 0 {
        st[0] = 0.0;
        return;
    }
    let len = slab.frames;
    let len_f = len as f64;
    let start_norm = (inp.p_start + inp.start_cv).clamp(0.0, 1.0);
    let lo = (F64x4::splat(start_norm * len_f).floor().lane(0) as usize).min(len - 1);
    let hi_raw = -(F64x4::splat(-(inp.p_end * len_f)).floor().lane(0)) as usize;
    let hi = hi_raw.max(lo + 1).min(len);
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
    let env = if hold {
        (st[10] + 1000.0 / (sr * inp.p_attack).max(1.0)).min(1.0)
    } else {
        (st[10] - 1000.0 / (sr * inp.p_release).max(1.0)).max(0.0)
    };
    st[10] = env;

    let pre_gain = env * st[11];
    let rev = inp.p_reverse > 0.5;
    let dir = if rev { -1.0 } else { 1.0 };
    let speed = (dir * inp.rate_cv.max(0.001) / sr) * math::exp2_s(inp.p_fine / 1200.0);
    let root = if mapped { st[9] } else { inp.p_root };
    let delta =
        slab.sample_rate * speed * math::exp2_s(((inp.pitch - root) * inp.p_tracking) / 12.0);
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
            st[16] = alt_t
                + speed
                    * alt.sample_rate
                    * math::exp2_s(((inp.pitch - st[15]) * inp.p_tracking) / 12.0);
        }
    }
    l = soft_drive(l * pre_gain, inp.p_drive) * inp.p_gain;
    r = soft_drive(r * pre_gain, inp.p_drive) * inp.p_gain;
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
    rr_step: &mut f64,
    slabs: &BTreeMap<u32, SampleSlab>,
    sr: f64,
    is_primary_copy: bool,
    inp: &SamplePlayInputs,
) -> (f64, f64, f64, f64) {
    if st.len() < SAMPLER_STATE_STRIDE || cfg.len() < 14 {
        return (0.0, 0.0, 0.0, 0.0);
    }
    let has_trig = cfg[5] > 0.5;
    let high = inp.trig > 0.0 || (!has_trig && inp.gate > 0.0);
    let prev_high = st[7] > 0.5;
    if high && (!prev_high || inp.attack > 0.5) {
        trigger_sample_voice(st, cfg, rr_step, slabs, is_primary_copy, inp);
    }
    st[7] = if high { 1.0 } else { 0.0 };

    let mut l = 0.0;
    let mut r = 0.0;
    let mut end_trig = 0.0;
    let mut pos_out = st[19];

    if st[0] > 0.5 {
        let raw_marker = st[8];
        let mapped = raw_marker < 0.0;
        let slab_id = (if mapped {
            math::round_js_s(-raw_marker - 1.0)
        } else {
            math::round_js_s(raw_marker - 1.0)
        }) as u32;

        if let Some(slab) = slabs.get(&slab_id).filter(|s| s.frames > 0) {
            (l, r, pos_out, end_trig) =
                render_active_sample_voice(st, cfg, slab, slabs, sr, mapped, inp);
        } else {
            st[0] = 0.0;
        }
    }

    mix_damper_tail(st, slabs, sr, inp, &mut l, &mut r);

    let pan = inp.p_pan.clamp(-1.0, 1.0);
    l *= sqrt_s(1.0 - pan);
    r *= sqrt_s(1.0 + pan);
    (l, r, pos_out, end_trig)
}
