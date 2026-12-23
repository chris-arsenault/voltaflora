//! Domain-agnostic cubic-interpolated PCM slab player with zone/layer lookup,
//! round-robin counter, velocity layer cross-blend, loop crossfade, release tail slab,
//! and a stroke model for rolls: overlapping tails, contact damping across voices,
//! an articulated attack over a ringing body, and hand-to-hand variation.

use alloc::collections::BTreeMap;

use crate::kernel::SampleSlab;
use crate::math;
use crate::simd::F64x4;

pub const SAMPLER_STATE_STRIDE: usize = 72;
pub const SAMPLER_RR_STRIDE: usize = 10;
pub const SAMPLER_CFG_HEADER: usize = 17;
/// `[slab, lo, hi, layer, root, onset_frames, rise_ms, attack_share]`
pub const SAMPLER_ZONE_STRIDE: usize = 8;

// Voice state cells after the playback cells (0..20).
const ST_AGE: usize = 20;
const ST_DIP: usize = 21;
const ST_LIFT: usize = 22;
const ST_CONTACT: usize = 23;
const ST_CONTACT_TARGET: usize = 24;
const ST_SEEN: usize = 25;
const ST_ALIVE: usize = 26;
const ST_DELTA: usize = 27;
const ST_AMOUNT: usize = 28;
const ST_HAND: usize = 29;
const ST_DETUNE: usize = 30;
const ST_FADE_IN: usize = 31;
const ST_SEED: usize = 32;
const ST_NOISE_LP: usize = 33;
const ST_TILT: usize = 34;
const ST_TILT_LP: usize = 35; // and 36
const ST_BLOOM_LP: usize = 37; // and 38
const ST_WIRES: usize = 39;
const ST_STROKE_GAIN: usize = 40;
const ST_TAILS: usize = 41;

const TAIL_COUNT: usize = 4;
/// `[slab_marker, cursor, lo, hi, delta, gain, target_gain]`; a zero marker is a free slot.
const TAIL_STRIDE: usize = 7;

// Cells shared by every voice of the module.
const RR_TAKE: usize = 0;
const RR_DENSITY: usize = 1;
const RR_HAND: usize = 2;
const RR_LAST_ZONE: usize = 3;
const RR_SERIAL: usize = 4;
const RR_CONTACT: usize = 5;
const RR_NOTE: usize = 6;
const RR_BED: usize = 7;
const RR_AMOUNT: usize = 8;
const RR_MASKED: usize = 9;

/// How one family of instruments answers a stroke that lands while it still rings.
struct StrokeProfile {
    /// Share of the ringing sound the stick absorbs on contact.
    damping: f64,
    /// How far the new stroke's body settles below its attack.
    dip: f64,
    /// Extra attack level over a loud bed.
    lift: f64,
    attack_tau: f64,
    /// Seconds the body takes to come back after the stroke.
    recovery: f64,
    tail_tau: f64,
    /// Semitones of head tension added by dense strokes.
    tension: f64,
    /// Semitones between hands.
    hand_detune: f64,
}

const SNARE: StrokeProfile = StrokeProfile {
    damping: 0.6,
    dip: 0.6,
    lift: 0.5,
    attack_tau: 0.014,
    recovery: 0.12,
    tail_tau: 0.25,
    tension: 0.25,
    hand_detune: 0.14,
};
const CYMBAL: StrokeProfile = StrokeProfile {
    damping: 0.5,
    dip: 0.87,
    lift: 0.95,
    attack_tau: 0.014,
    recovery: 0.25,
    tail_tau: 1.5,
    tension: 0.0,
    hand_detune: 0.12,
};
const DRUM: StrokeProfile = StrokeProfile {
    damping: 0.85,
    dip: 0.65,
    lift: 0.6,
    attack_tau: 0.018,
    recovery: 0.12,
    tail_tau: 0.3,
    tension: 0.2,
    hand_detune: 0.1,
};

/// A drum whose recording is a bare tone, with no stick contact of its own.
const TONE_DRUM: i32 = 4;

fn stroke_profile(id: i32) -> Option<&'static StrokeProfile> {
    match id {
        1 => Some(&SNARE),
        2 => Some(&CYMBAL),
        3 | TONE_DRUM => Some(&DRUM),
        _ => None,
    }
}

const DENSITY_TAU: f64 = 0.18;
const BED_TAU: f64 = 0.010;
/// Slow enough that damping a loud tail is a mute, not a click.
const CONTACT_TAU: f64 = 0.004;
/// The attack emphasis swells in behind the natural onset rather than stepping up.
const EMPHASIS_RISE: f64 = 0.0025;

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

/// Transparent up to full scale, so overlapping strokes keep their attacks.
#[inline(always)]
fn soft_glue(x: f64) -> f64 {
    let ax = x.abs();
    if ax <= 1.0 {
        return x;
    }
    let y = 1.0 + 0.6 * math::tanh_s((ax - 1.0) / 0.6);
    if x < 0.0 { -y } else { y }
}

/// Per-sample keep factor of a one-pole decay.
#[inline(always)]
fn keep(sr: f64, tau: f64) -> f64 {
    (1.0 - 1.0 / (sr * tau).max(1.0)).max(0.0)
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

/// The zones that answer one note and layer, optionally limited to those that speak quickly.
struct ZoneQuery {
    note: f64,
    layer: f64,
    max_rise: f64,
}

impl ZoneQuery {
    fn covers(&self, z: &[f64; SAMPLER_ZONE_STRIDE]) -> bool {
        (z[3] - self.layer).abs() < 0.5
            && z[1] <= self.note
            && self.note <= z[2]
            && z[6] <= self.max_rise
    }
}

/// During a roll a swell that takes longer than the stroke never sounds, so allow
/// only takes within a short window of the quickest one.
fn roll_rise_limit(zones: &[f64], note: f64, layer: f64) -> f64 {
    let any = ZoneQuery {
        note,
        layer,
        max_rise: f64::INFINITY,
    };
    zones
        .as_chunks::<SAMPLER_ZONE_STRIDE>()
        .0
        .iter()
        .filter(|z| any.covers(z))
        .fold(f64::INFINITY, |best, z| best.min(z[6]))
        + 30.0
}

fn choose_zone(zones: &[f64], query: &ZoneQuery, take: usize, avoid_idx: Option<usize>) -> usize {
    let mut matches = 0_usize;
    let mut best = 0_usize;
    let mut distance = f64::INFINITY;
    for (i, z) in zones
        .as_chunks::<SAMPLER_ZONE_STRIDE>()
        .0
        .iter()
        .enumerate()
    {
        let d = (z[1] - query.note).max(query.note - z[2]).max(0.0)
            + (query.layer - z[3]).abs() * 128.0;
        if d < distance {
            best = i;
            distance = d;
        }
        if query.covers(z) {
            matches += 1;
        }
    }
    if matches == 0 {
        return best;
    }
    let chosen = pick_matching_zone(zones, query, take % matches, best);
    if matches > 1 && avoid_idx == Some(chosen) {
        return pick_matching_zone(zones, query, (take + 1) % matches, best);
    }
    chosen
}

fn pick_matching_zone(zones: &[f64], query: &ZoneQuery, pick: usize, fallback: usize) -> usize {
    zones
        .as_chunks::<SAMPLER_ZONE_STRIDE>()
        .0
        .iter()
        .enumerate()
        .filter(|(_, z)| query.covers(z))
        .nth(pick)
        .map_or(fallback, |(i, _)| i)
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

/// Decays the cross-voice stroke density and loudness followers once per audio sample.
pub fn decay_shared_retrig_state(rr: &mut [f64], sr: f64) {
    if rr.len() < SAMPLER_RR_STRIDE {
        return;
    }
    for (cell, tau) in [(RR_DENSITY, DENSITY_TAU), (RR_BED, BED_TAU)] {
        rr[cell] *= keep(sr, tau);
        if rr[cell] < 1e-6 {
            rr[cell] = 0.0;
        }
    }
}

/// Moves the ringing recording to a tail slot, replacing the quietest when all are busy.
fn handoff_active_to_tail(st: &mut [f64], profile: Option<&StrokeProfile>, p_roll: f64) {
    let level = st[10]
        * st[11]
        * st[ST_STROKE_GAIN]
        * st[ST_CONTACT]
        * profile.map_or(1.0, |p| stroke_shape(st, p));
    if st[0] <= 0.5 || level <= 0.0005 || p_roll <= 0.001 {
        return;
    }
    let mut slot = ST_TAILS;
    let mut quietest = f64::INFINITY;
    for i in 0..TAIL_COUNT {
        let at = ST_TAILS + i * TAIL_STRIDE;
        let gain = if st[at] == 0.0 { -1.0 } else { st[at + 5] };
        if gain < quietest {
            quietest = gain;
            slot = at;
        }
    }
    let tail = [st[8], st[1], st[3], st[4], st[ST_DELTA], level, level];
    st[slot..slot + TAIL_STRIDE].copy_from_slice(&tail);
}

/// A stick landing on the instrument absorbs part of whatever is still ringing.
fn absorb_contact(st: &mut [f64], damping: f64) {
    let kept = 1.0 - damping;
    st[ST_CONTACT_TARGET] *= kept;
    for i in 0..TAIL_COUNT {
        st[ST_TAILS + i * TAIL_STRIDE + 6] *= kept;
    }
}

/// Gain of the current stroke. It starts at 1, so the onset is exactly the recorded one,
/// then emphasis swells behind it before the body sits back and recovers.
fn stroke_shape(st: &[f64], profile: &StrokeProfile) -> f64 {
    let (dip, lift) = (st[ST_DIP], st[ST_LIFT]);
    if dip <= 0.0 && lift <= 0.0 {
        return 1.0;
    }
    let age = st[ST_AGE];
    let settle = math::exp_s(-age / profile.attack_tau);
    1.0 - dip * math::exp_s(-age / profile.recovery) * (1.0 - settle)
        + lift * (settle - math::exp_s(-age / EMPHASIS_RISE))
}

/// Sets how this stroke differs from a stroke on a resting instrument.
/// Returns the roll amount: 0 for an isolated hit, approaching `p_roll` in a dense roll.
fn configure_stroke(
    st: &mut [f64],
    rr: &mut [f64],
    profile: Option<&StrokeProfile>,
    note: f64,
    is_primary_copy: bool,
    inp: &SamplePlayInputs,
) -> f64 {
    let v = inp.vel.clamp(0.0, 1.0);
    let v_gain = 1.0 - inp.p_dynamics * (1.0 - v);
    if is_primary_copy {
        let density = rr[RR_DENSITY];
        let same_note = (rr[RR_NOTE] - note).abs() < 0.5;
        let amount = if same_note && profile.is_some() {
            inp.p_roll.clamp(0.0, 1.0) * density / (density + 0.12)
        } else {
            0.0
        };
        let bed = rr[RR_BED];
        rr[RR_AMOUNT] = amount;
        rr[RR_MASKED] = (1.7 * amount * bed / (bed + 0.45 * v_gain + 1e-9)).min(1.0);
        rr[RR_CONTACT] = profile.map_or(0.0, |p| p.damping * amount);
        rr[RR_DENSITY] = (density + 0.38 * (0.4 + 0.6 * v)).min(1.35);
        rr[RR_HAND] = if rr[RR_HAND] >= 0.0 { -1.0 } else { 1.0 };
        rr[RR_NOTE] = note;
        rr[RR_SERIAL] += 1.0;
    }
    absorb_contact(st, rr[RR_CONTACT]);
    st[ST_SEEN] = rr[RR_SERIAL];

    let amount = rr[RR_AMOUNT];
    let masked = rr[RR_MASKED];
    let hand = rr[RR_HAND];
    // Seeded from the stroke number, so a pattern renders the same way each time.
    st[ST_SEED] = rr[RR_SERIAL] * 7919.0 + 17.0;
    next_noise(&mut st[ST_SEED]);
    let level_jitter = next_noise(&mut st[ST_SEED]);
    let tone_jitter = next_noise(&mut st[ST_SEED]);
    let pitch_jitter = next_noise(&mut st[ST_SEED]);

    st[ST_AGE] = 0.0;
    st[ST_CONTACT] = 1.0;
    st[ST_CONTACT_TARGET] = 1.0;
    st[ST_AMOUNT] = amount;
    st[ST_HAND] = hand;
    st[ST_STROKE_GAIN] = 1.0 + amount * (0.09 * hand + 0.08 * level_jitter);
    st[ST_TILT] = amount * (0.25 * hand + 0.15 * tone_jitter);
    st[ST_TILT_LP] = 0.0;
    st[ST_TILT_LP + 1] = 0.0;
    st[ST_FADE_IN] = 0.0;
    let (dip, lift, detune) = profile.map_or((0.0, 0.0, 0.0), |p| {
        (
            p.dip * masked,
            p.lift * masked,
            amount * (p.tension + p.hand_detune * (hand + 0.5 * pitch_jitter)),
        )
    });
    st[ST_DIP] = dip;
    st[ST_LIFT] = lift;
    st[ST_DETUNE] = detune;
    st[ST_WIRES] = amount * v_gain;
    amount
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
) -> Option<(u32, f64, f64)> {
    let zone_count = cfg[14] as usize;
    if zone_count == 0 || cfg.len() < SAMPLER_CFG_HEADER + zone_count * SAMPLER_ZONE_STRIDE {
        return None;
    }
    let zones = &cfg[SAMPLER_CFG_HEADER..SAMPLER_CFG_HEADER + zone_count * SAMPLER_ZONE_STRIDE];
    let max_layer = (cfg[1] - 1.0).max(0.0);
    let u = strike.v * max_layer;
    let layer = F64x4::splat(u).round_js().lane(0);
    if strike.is_primary_copy {
        rr[RR_TAKE] += 1.0;
    }
    let take = (rr[RR_TAKE] as usize).saturating_sub(1);
    let select_mode = cfg[3] as u32;
    let rolling = strike.roll_amt > 0.05;
    let max_rise = if rolling {
        roll_rise_limit(zones, strike.note, layer)
    } else {
        f64::INFINITY
    };
    let query = |layer: f64| ZoneQuery {
        note: strike.note,
        layer,
        max_rise,
    };
    let avoid = if rolling && rr[RR_LAST_ZONE] > 0.5 {
        Some((rr[RR_LAST_ZONE] as usize).saturating_sub(1))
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
        choose_zone(zones, &query(layer), take, avoid)
    };
    if strike.is_primary_copy && select_mode == 0 {
        rr[RR_LAST_ZONE] = (idx + 1) as f64;
    }
    st[6] = idx as f64;
    let z = &zones[idx * SAMPLER_ZONE_STRIDE..(idx + 1) * SAMPLER_ZONE_STRIDE];
    let slab_id = z[0] as u32;
    st[8] = -(slab_id as f64) - 1.0;
    st[9] = z[4];

    if select_mode == 0 && inp.p_blend > 0.0 && max_layer > 0.0 && (u - layer).abs() > 1e-9 {
        let dir = if u > layer { 1.0 } else { -1.0 };
        let j = choose_zone(zones, &query(layer + dir), take, None);
        let z_alt = &zones[j * SAMPLER_ZONE_STRIDE..(j + 1) * SAMPLER_ZONE_STRIDE];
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
    Some((slab_id, z[5], z[7]))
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
    let profile = stroke_profile(math::round_js_s(cfg[13]) as i32);

    handoff_active_to_tail(st, profile, inp.p_roll);
    let roll_amt = configure_stroke(st, rr, profile, note, is_primary_copy, inp);

    let is_mapped_cfg = cfg[0] > 0.5;
    let lock_slab = math::round_js_s(inp.sample_lock_slab) as i64;
    let mapped = is_mapped_cfg && lock_slab < 0;

    st[13] = 0.0; // blend
    st[6] = -1.0; // zone
    st[17] = 0.0; // damper_slab_id

    let (slab_id, onset, attack_share) = if !mapped {
        let id = if lock_slab >= 0 {
            lock_slab as u32
        } else {
            cfg[2] as u32
        };
        st[8] = (id as f64) + 1.0;
        st[9] = inp.p_root;
        if lock_slab >= 0 {
            (id, 0.0, 1.0)
        } else {
            (id, cfg[15], cfg[16])
        }
    } else if let Some(zone) = resolve_mapped_zone(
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
        zone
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

    // A recording that swells past its contact would never speak in a fast roll,
    // so bring its attack up to the level a sharp recording has.
    let shortfall = 1.5 * (1.0 / attack_share.clamp(0.25, 1.0) - 1.0);
    st[ST_LIFT] += rr[RR_MASKED] * shortfall * (1.0 + st[ST_LIFT]);

    // Rolled strokes start at the recorded contact, so they land on the beat.
    if roll_amt > 0.05 && onset >= 1.0 && inp.p_start <= 0.0001 && inp.p_reverse <= 0.5 {
        lo = (lo + onset as usize).min(hi - 1);
        st[ST_FADE_IN] = 2.0;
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
    st[ST_ALIVE] = 1.0;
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
    let eff_attack = inp.p_attack + st[ST_FADE_IN];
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
    let pitch_shift = (inp.pitch - root) * inp.p_tracking + st[ST_DETUNE];
    let delta = slab.sample_rate * speed * math::exp2_s(pitch_shift / 12.0);
    st[ST_DELTA] = delta;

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
            let alt_shift = (inp.pitch - st[15]) * inp.p_tracking + st[ST_DETUNE];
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
            st[ST_ALIVE] = 0.0;
            end_trig = 1.0;
        }
    }
    (l, r, pos_out, end_trig)
}

/// Applies the stroke's attack, contact damping, and hand tone to the active voice.
fn articulate_stroke(st: &mut [f64], sr: f64, profile: &StrokeProfile, l: &mut f64, r: &mut f64) {
    let k = 1.0 - keep(sr, CONTACT_TAU);
    st[ST_CONTACT] += (st[ST_CONTACT_TARGET] - st[ST_CONTACT]) * k;
    let g = stroke_shape(st, profile) * st[ST_STROKE_GAIN] * st[ST_CONTACT];
    st[ST_AGE] += 1.0 / sr;
    let tilt = st[ST_TILT];
    let split = (core::f64::consts::TAU * 2800.0 / sr).min(0.9);
    for (ch, x) in [l, r].into_iter().enumerate() {
        let lp = st[ST_TILT_LP + ch] + split * (*x - st[ST_TILT_LP + ch]);
        st[ST_TILT_LP + ch] = lp;
        *x = (*x + tilt * (*x - lp)) * g;
    }
}

fn step_tail(
    st: &mut [f64],
    at: usize,
    slabs: &BTreeMap<u32, SampleSlab>,
    glide: f64,
) -> (f64, f64) {
    let (_, slab_id) = decode_slab_marker(st[at]);
    let Some(slab) = slabs.get(&slab_id).filter(|s| s.frames > 0) else {
        st[at] = 0.0;
        return (0.0, 0.0);
    };
    let lo = (st[at + 2] as usize).min(slab.frames - 1);
    let hi = (st[at + 3] as usize).max(lo + 1).min(slab.frames);
    let cur = st[at + 1];
    let g = st[at + 5];
    let out = (
        cubic_slab_sample(slab, 0, cur, lo, hi) * g,
        cubic_slab_sample(slab, 1, cur, lo, hi) * g,
    );
    let next = cur + st[at + 4];
    st[at + 1] = next;
    st[at + 5] = g + (st[at + 6] - g) * glide;
    if st[at + 5] < 1e-4 || next >= (hi as f64) || next < (lo as f64) {
        st[at] = 0.0;
    }
    out
}

/// Sums the strokes still ringing in this voice. Dense rolls drive the highs of a cymbal harder.
fn mix_tails(
    st: &mut [f64],
    slabs: &BTreeMap<u32, SampleSlab>,
    sr: f64,
    profile_id: i32,
    bloom: f64,
    l: &mut f64,
    r: &mut f64,
) {
    let choked = st[ST_ALIVE] > 0.5 && st[0] <= 0.5;
    let tau = if choked {
        0.004
    } else {
        stroke_profile(profile_id).map_or(0.008, |p| p.tail_tau)
    };
    let decay = keep(sr, tau);
    let glide = 1.0 - keep(sr, CONTACT_TAU);
    let mut ring = [0.0, 0.0];
    let mut ringing = false;
    for i in 0..TAIL_COUNT {
        let at = ST_TAILS + i * TAIL_STRIDE;
        if st[at] == 0.0 {
            continue;
        }
        ringing = true;
        st[at + 6] *= decay;
        let (tl, tr) = step_tail(st, at, slabs, glide);
        ring[0] += tl;
        ring[1] += tr;
    }
    if !ringing {
        st[ST_BLOOM_LP] = 0.0;
        st[ST_BLOOM_LP + 1] = 0.0;
        return;
    }
    if profile_id == 2 {
        let split = (core::f64::consts::TAU * 4500.0 / sr).min(0.9);
        for (ch, x) in ring.iter_mut().enumerate() {
            let lp = st[ST_BLOOM_LP + ch] + split * (*x - st[ST_BLOOM_LP + ch]);
            st[ST_BLOOM_LP + ch] = lp;
            *x += 0.6 * bloom * (*x - lp);
        }
    }
    *l += ring[0];
    *r += ring[1];
}

/// Snare wires slap the head just after each rolled stroke, then settle before the next.
fn mix_snare_wires(st: &mut [f64], sr: f64, l: &mut f64, r: &mut f64) {
    let level = st[ST_WIRES];
    if level < 1e-4 {
        return;
    }
    let age = st[ST_AGE];
    let env = (1.0 - math::exp_s(-age / 0.003)) * math::exp_s(-age / 0.016);
    if age > 0.15 {
        st[ST_WIRES] = 0.0;
        return;
    }
    let n1 = next_noise(&mut st[ST_SEED]);
    let n2 = next_noise(&mut st[ST_SEED]);
    let lp = st[ST_NOISE_LP] + (12_000.0 / sr).min(0.9) * (n1 - st[ST_NOISE_LP]);
    st[ST_NOISE_LP] = lp;
    let amt = 0.12 * level * env;
    *l += (n1 - lp) * amt;
    *r += (0.7 * n1 + 0.7 * n2 - lp) * amt;
}

/// The stick's slap on the skin, for drums whose recording lacks one.
fn mix_skin_slap(st: &mut [f64], sr: f64, l: &mut f64, r: &mut f64) {
    let age = st[ST_AGE];
    let level = st[ST_WIRES];
    if level < 1e-4 || age > 0.05 {
        return;
    }
    let noise = next_noise(&mut st[ST_SEED]);
    st[ST_NOISE_LP] += (9_000.0 / sr).min(0.9) * (noise - st[ST_NOISE_LP]);
    let env = (1.0 - math::exp_s(-age / 0.0015)) * math::exp_s(-age / 0.007);
    let slap = 0.7 * level * st[ST_NOISE_LP] * env;
    *l += slap;
    *r += slap;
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
    let profile_id = math::round_js_s(cfg[13]) as i32;
    let profile = stroke_profile(profile_id);
    if st[ST_SEEN] != rr[RR_SERIAL] {
        st[ST_SEEN] = rr[RR_SERIAL];
        absorb_contact(st, rr[RR_CONTACT]);
    }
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
            if let Some(p) = profile.filter(|_| inp.p_roll > 0.001) {
                articulate_stroke(st, sr, p, &mut l, &mut r);
                match profile_id {
                    1 => mix_snare_wires(st, sr, &mut l, &mut r),
                    TONE_DRUM => mix_skin_slap(st, sr, &mut l, &mut r),
                    _ => {}
                }
            }
        } else {
            st[0] = 0.0;
        }
    }

    let bloom = (rr[RR_DENSITY] * inp.p_roll).clamp(0.0, 1.0);
    mix_tails(st, slabs, sr, profile_id, bloom, &mut l, &mut r);
    rr[RR_BED] = rr[RR_BED].max(l.abs()).max(r.abs());
    if inp.p_roll > 0.001 {
        l = soft_glue(l);
        r = soft_glue(r);
    }
    l = soft_drive(l, inp.p_drive) * inp.p_gain;
    r = soft_drive(r, inp.p_drive) * inp.p_gain;

    mix_damper_tail(st, slabs, sr, inp, &mut l, &mut r);

    let hand_pan = 0.12 * st[ST_HAND] * st[ST_AMOUNT];
    let pan = (inp.p_pan + hand_pan).clamp(-1.0, 1.0);
    l *= sqrt_s(1.0 - pan);
    r *= sqrt_s(1.0 + pan);
    (l, r, pos_out, end_trig)
}
