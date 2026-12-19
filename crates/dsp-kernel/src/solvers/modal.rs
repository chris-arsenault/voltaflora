//! Domain-agnostic complex modal resonator banks, sinusoidal partial banks,
//! coupled phasor networks, 256-sample Hann DFT analysis, and 32-bit shift/PRNG primitives.

use crate::math;
use crate::simd::F64x4;

#[inline(always)]
fn sqrt_s(x: f64) -> f64 {
    F64x4::splat(x.max(0.0)).sqrt().lane(0)
}

#[inline(always)]
fn load4(s: &[f64], off: usize) -> F64x4 {
    unsafe { F64x4::load_ptr(s.as_ptr().add(off)) }
}

#[inline(always)]
fn store4(s: &mut [f64], off: usize, v: F64x4) {
    unsafe { v.store_ptr(s.as_mut_ptr().add(off)) };
}

/// `st` layout per lane (length `6 * modes`):
/// `[re(0..M), im(0..M), a(0..M), b(0..M), in_gain(0..M), out_gain(0..M)]`.
/// Returns `(sum_im, sum_re)`.
pub fn step_modal_bank_lane(
    st: &mut [f64],
    modes: usize,
    drive: f64,
    power_limit: f64,
) -> (f64, f64) {
    if modes == 0 || st.len() < modes * 6 {
        return (0.0, 0.0);
    }
    let m2 = modes * 2;
    let m3 = modes * 3;
    let m4 = modes * 4;
    let m5 = modes * 5;
    let cap_rad = if power_limit > 0.0 {
        sqrt_s(power_limit)
    } else {
        0.0
    };
    let drive_v = F64x4::splat(drive);
    let lim_v = F64x4::splat(power_limit);
    let cap_v = F64x4::splat(cap_rad);
    let mut acc_im = F64x4::zero();
    let mut acc_re = F64x4::zero();

    let simd_end = modes & !3;
    let mut i = 0;
    while i < simd_end {
        let x = load4(st, i);
        let y = load4(st, modes + i);
        let a = load4(st, m2 + i);
        let b = load4(st, m3 + i);
        let in_g = load4(st, m4 + i);
        let out_g = load4(st, m5 + i);

        let mut u = in_g.fma(drive_v, a * x - b * y);
        let mut v = b.fma(x, a * y);
        if power_limit > 0.0 {
            let pwr = u.fma(u, v * v);
            if !pwr.le_mask(lim_v).all_true() {
                let over = pwr.gt_mask(lim_v);
                let safe_pwr = F64x4::select(over, pwr, F64x4::one());
                let scale = cap_v / safe_pwr.sqrt();
                u = F64x4::select(over, u * scale, u);
                v = F64x4::select(over, v * scale, v);
            }
        }
        store4(st, i, u);
        store4(st, modes + i, v);
        acc_im = out_g.fma(v, acc_im);
        acc_re = out_g.fma(u, acc_re);
        i += 4;
    }

    let im_arr = acc_im.to_array();
    let re_arr = acc_re.to_array();
    let mut wet_im = (im_arr[0] + im_arr[1]) + (im_arr[2] + im_arr[3]);
    let mut wet_re = (re_arr[0] + re_arr[1]) + (re_arr[2] + re_arr[3]);

    while i < modes {
        let x = st[i];
        let y = st[modes + i];
        let a = st[m2 + i];
        let b = st[m3 + i];
        let in_g = st[m4 + i];
        let out_g = st[m5 + i];

        let mut u = a * x - b * y + in_g * drive;
        let mut v = b * x + a * y;
        if power_limit > 0.0 {
            let pwr = u * u + v * v;
            if pwr > power_limit {
                let scale = cap_rad / sqrt_s(pwr);
                u *= scale;
                v *= scale;
            }
        }
        st[i] = u;
        st[modes + i] = v;
        wet_im += out_g * v;
        wet_re += out_g * u;
        i += 1;
    }
    (wet_im, wet_re)
}

/// `st` layout per lane (length `3 * max_partials + 1`):
/// `[phase(0..N), rate(0..N), gain(0..N), prev_sync]`.
pub fn step_harmonic_bank_lane(
    st: &mut [f64],
    max_partials: usize,
    count_f: f64,
    sync_in: f64,
) -> f64 {
    if max_partials == 0 || st.len() < max_partials * 3 + 1 {
        return 0.0;
    }
    let high = sync_in > 0.0;
    let prev_high = st[max_partials * 3] > 0.5;
    if high && !prev_high {
        st[..max_partials].fill(0.0);
    }
    st[max_partials * 3] = if high { 1.0 } else { 0.0 };

    let count = (math::round_js_s(count_f) as isize).clamp(0, max_partials as isize) as usize;
    let r_off = max_partials;
    let g_off = max_partials * 2;
    let mut total = 0.0;
    for i in 0..count {
        let rate = st[r_off + i];
        if rate >= 0.47 {
            break;
        }
        let ph = st[i];
        total += math::sin_turns_s(ph) * st[g_off + i];
        let next = ph + rate;
        st[i] = next - F64x4::splat(next).floor().lane(0);
    }
    total
}

#[inline(always)]
fn periodic_unit(x: f64) -> f64 {
    x - F64x4::splat(x).floor().lane(0)
}

fn read_region_mean(phases: &[f64], cfg: &[f64], cursor: &mut usize) -> f64 {
    if *cursor >= cfg.len() {
        return 0.0;
    }
    let count = cfg[*cursor] as usize;
    *cursor += 1;
    if count == 0 || *cursor + count > cfg.len() {
        return 0.0;
    }
    let mut sum = 0.0;
    for k in 0..count {
        let idx = (cfg[*cursor + k] as usize) & 31;
        sum += math::sin_turns_s(phases[idx]);
    }
    *cursor += count;
    sum / (count as f64)
}

fn skip_region(cfg: &[f64], cursor: &mut usize) {
    if *cursor < cfg.len() {
        let count = cfg[*cursor] as usize;
        *cursor = (*cursor + 1 + count).min(cfg.len());
    }
}

#[derive(Clone, Copy)]
pub struct CoupledNetInputs {
    pub base_hz: f64,
    pub scatter: f64,
    pub pull: f64,
    pub couple: f64,
    pub disturb: f64,
    pub inject: f64,
}

fn update_coupled_forces(
    st: &mut [f64],
    cfg: &[f64],
    edges_off: usize,
    sr: f64,
    frame: f64,
    inp: CoupledNetInputs,
) {
    let evolve = cfg[0];
    st[64..96].fill(0.0);
    if edges_off < cfg.len() {
        let edge_count = cfg[edges_off] as usize;
        let base = edges_off + 1;
        for j in 0..edge_count {
            let e = base + j * 3;
            if e + 2 >= cfg.len() {
                break;
            }
            let a = (cfg[e] as usize) & 31;
            let b = (cfg[e + 1] as usize) & 31;
            let w = cfg[e + 2];
            let mod_e = 1.0 + evolve * math::sin_turns_s((frame / sr) * 0.25 + (j as f64) * 0.31);
            let f = math::sin_turns_s(st[b] - st[a]) * w * mod_e;
            st[64 + a] += f;
            st[64 + b] -= f;
        }
    }
    let mut re = 0.0;
    let mut im = 0.0;
    for j in 0..32 {
        let ph = st[j];
        re += math::cos_turns_s(ph);
        im += math::sin_turns_s(ph);
        let spread = (periodic_unit((j as f64) * 0.618_033_99) - 0.5) * inp.scatter;
        let tune_st = cfg[4 + j];
        st[32 + j] = math::exp2_s(spread * (1.0 - inp.pull) + tune_st / 12.0);
        let deg = cfg[36 + j].max(1.0);
        st[64 + j] = (st[64 + j] * inp.couple) / deg;
    }
    st[97] = sqrt_s(re * re + im * im) / 32.0;
}

/// Coupled 32-oscillator network solver.
/// Returns `(sum_all, tap_mean, east_mean, west_mean, order)`.
pub fn step_coupled_net_lane(
    st: &mut [f64],
    cfg: &[f64],
    ex_pkt: Option<&[f64]>,
    lane_slot: usize,
    sr: f64,
    inp: CoupledNetInputs,
) -> (f64, f64, f64, f64, f64) {
    if st.len() < 98 || cfg.len() < 70 {
        return (0.0, 0.0, 0.0, 0.0, 0.0);
    }
    let mut regions_end = 68;
    for _ in 0..3 {
        skip_region(cfg, &mut regions_end);
    }
    let frame = st[96];
    st[96] = frame + 1.0;
    if ((frame as u64) & 15) == 0 {
        update_coupled_forces(st, cfg, regions_end, sr, frame, inp);
    }

    let pickup = (cfg[1] as usize) & 31;
    let east_center = (cfg[2] as usize) & 31;
    let distribute = cfg[3] > 0.5;
    let target = if distribute {
        (east_center + lane_slot) & 31
    } else {
        east_center
    };

    if let Some(pkt) = ex_pkt
        && !pkt.is_empty()
    {
        let count = (pkt[0] as usize).min(pkt.len().saturating_sub(1)).min(32);
        for k in 0..count {
            let idx = (k + east_center) & 31;
            st[idx] += (pkt[1 + k] * 260.0) / sr;
        }
    }

    let ext = inp.disturb * 260.0;
    let inj = inp.inject * 260.0;
    let mut sum = 0.0;
    for j in 0..32 {
        let extra = (if j == pickup { ext } else { 0.0 }) + (if j == target { inj } else { 0.0 });
        let next = st[j] + (inp.base_hz * st[32 + j] + st[64 + j] + extra) / sr;
        let wrapped = periodic_unit(next);
        st[j] = wrapped;
        sum += math::sin_turns_s(wrapped);
    }

    let mut cur = 68;
    let tap = read_region_mean(&st[0..32], cfg, &mut cur);
    let east = read_region_mean(&st[0..32], cfg, &mut cur);
    let west = read_region_mean(&st[0..32], cfg, &mut cur);
    (sum, tap, east, west, st[97])
}

pub fn step_frame_push_s1(buf_st: &mut [f64], x: f64) -> f64 {
    if buf_st.len() < 258 {
        return x;
    }
    let a = (buf_st[0] as usize) & 255;
    buf_st[1 + a] = x;
    let next_a = (a + 1) & 255;
    buf_st[0] = next_a as f64;
    buf_st[257] = if next_a == 0 { 1.0 } else { 0.0 };
    x
}

pub fn step_hann_dft32_s1(buf_st: &[f64], spec_st: &mut [f64]) -> f64 {
    if buf_st.len() < 258 || spec_st.len() < 33 {
        return 0.0;
    }
    let ready = buf_st[257] > 0.5;
    spec_st[32] = if ready { 1.0 } else { 0.0 };
    if !ready {
        return spec_st[0];
    }
    let frame = &buf_st[1..257];
    let mut windowed = [0.0_f64; 256];
    for (i, &sample) in frame.iter().enumerate() {
        let w = 1.0 - math::cos_turns_s((i as f64) / 256.0);
        windowed[i] = sample * w;
    }
    for (j, bin_out) in spec_st.iter_mut().enumerate().take(32) {
        let bin_step = ((j + 1) as f64) / 256.0;
        let mut re = 0.0;
        let mut im = 0.0;
        for (i, &v) in windowed.iter().enumerate() {
            let turns = bin_step * (i as f64);
            re += v * math::cos_turns_s(turns);
            im += v * math::sin_turns_s(turns);
        }
        *bin_out = sqrt_s(re * re + im * im) / 128.0;
    }
    spec_st[0]
}

#[inline(always)]
fn xorshift32_unit(rng: &mut u32) -> f64 {
    let mut x = if *rng == 0 { 1 } else { *rng };
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *rng = x;
    (x as f64) / 4_294_967_296.0
}

#[inline(always)]
fn hash_seed_u32(seed_val: f64) -> u32 {
    let s = (math::round_js_s(seed_val) as i64) as u32;
    let h = s.wrapping_mul(2_654_435_761);
    if h == 0 { 1 } else { h }
}

/// Generic seeded 16-bit shift register (`mode == 0`) & probabilistic coin router (`mode == 1`).
/// `st` layout per lane (8 `f64`s):
/// `[init_flag, last_seed, rng_u32, bits_or_choice, phase, prev_clk, prev_rst, pulse_or_prob]`.
#[allow(clippy::too_many_arguments)]
pub fn step_shift_lfsr_lane(
    st: &mut [f64],
    mode: u32,
    sr: f64,
    clk_in: f64,
    rst_in: f64,
    ext_clk_flag: bool,
    rate_or_toggle: f64,
    len_f: f64,
    change_or_prob: f64,
    seed_f: f64,
) -> (f64, f64, f64, f64) {
    if st.len() < 8 {
        return (0.0, 0.0, 0.0, 0.0);
    }
    if mode == 1 {
        return step_seeded_router(st, clk_in, rate_or_toggle, change_or_prob, seed_f);
    }
    let clear = rst_in > 0.0;
    let prev_clear = st[6] > 0.5;
    if st[0] == 0.0 || (st[1] - seed_f).abs() > 0.5 || (clear && !prev_clear) {
        st[0] = 1.0;
        st[1] = seed_f;
        let mut rng = hash_seed_u32(seed_f);
        let init_bits = ((xorshift32_unit(&mut rng) * 65_536.0) as u32) & 0xffff;
        st[2] = rng as f64;
        st[3] = (if init_bits == 0 { 1 } else { init_bits }) as f64;
        st[4] = 0.0;
        st[5] = 0.0;
    }
    st[6] = if clear { 1.0 } else { 0.0 };

    let next_ph = periodic_unit(st[4] + rate_or_toggle / sr);
    st[4] = next_ph;
    let clock = if ext_clk_flag {
        clk_in > 0.0
    } else {
        next_ph < 0.5
    };
    let len = (math::round_js_s(len_f) as usize).clamp(2, 16);
    let mask = (1_u32 << len) - 1;
    let mut bits = st[3] as u32;
    let mut pulse = st[7] as i64;
    if clock && st[5] < 0.5 {
        let mut rng = st[2] as u32;
        let old = (bits >> (len - 1)) & 1;
        let flip = u32::from(xorshift32_unit(&mut rng) < change_or_prob);
        st[2] = rng as f64;
        bits = ((bits << 1) | (old ^ flip)) & 0xffff;
        st[3] = bits as f64;
        pulse = (math::round_js_s(sr * 0.001) as i64).max(1);
    }
    st[5] = if clock { 1.0 } else { 0.0 };

    let n = len.min(8);
    let low_mask = (1_u32 << n) - 1;
    let norm_val = ((bits & low_mask) as f64) / (low_mask as f64);
    let gate = if clock && (bits & 1) != 0 { 1.0 } else { 0.0 };
    let step_trig = if pulse > 0 { 1.0 } else { 0.0 };
    st[7] = (pulse - 1).max(0) as f64;
    let word = (bits & mask & 31) as f64;
    (2.0 * norm_val - 1.0, gate, step_trig, word)
}

fn step_seeded_router(
    st: &mut [f64],
    in_sig: f64,
    toggle_f: f64,
    prob_raw: f64,
    seed_f: f64,
) -> (f64, f64, f64, f64) {
    if st[0] == 0.0 || (st[1] - seed_f).abs() > 0.5 {
        st[0] = 1.0;
        st[1] = seed_f;
        st[2] = hash_seed_u32(seed_f) as f64;
        st[3] = 0.0; // choice
        st[5] = 0.0; // prev_on
        st[7] = -1.0; // latched probability (< 0 means null)
    }
    let on = in_sig > 0.0;
    let chance = prob_raw.clamp(0.0, 1.0);
    st[4] = chance;
    let mut choice = st[3] > 0.5;
    if on && st[5] < 0.5 {
        st[7] = chance;
        let mut rng = st[2] as u32;
        let toss = xorshift32_unit(&mut rng) < chance;
        st[2] = rng as f64;
        choice = if toggle_f > 0.5 {
            if toss { !choice } else { choice }
        } else {
            toss
        };
        st[3] = if choice { 1.0 } else { 0.0 };
    }
    st[5] = if on { 1.0 } else { 0.0 };
    let out_a = if on && choice { 1.0 } else { 0.0 };
    let out_b = if on && !choice { 1.0 } else { 0.0 };
    (out_a, out_b, st[3], st[7])
}
