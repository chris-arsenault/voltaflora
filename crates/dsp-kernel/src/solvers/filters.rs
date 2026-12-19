//! Domain-agnostic IIR biquad, allpass cascade, and 2x-oversampled ZDF filter solvers.

use crate::math;
use crate::simd::F64x4;

pub const SVF_ZDF_STRIDE: usize = 12;

#[inline(always)]
pub fn biquad_s1(z: &mut [f64], x: f64, b0: f64, b1: f64, b2: f64, a1: f64, a2: f64) -> f64 {
    let y = b0 * x + z[0];
    z[0] = b1 * x - a1 * y + z[1];
    z[1] = b2 * x - a2 * y;
    y
}

#[inline(always)]
pub fn biquad_v4(
    z: &mut [f64],
    x: F64x4,
    b0: F64x4,
    b1: F64x4,
    b2: F64x4,
    a1: F64x4,
    a2: F64x4,
) -> F64x4 {
    let z1 = F64x4::new(z[0], z[1], z[2], z[3]);
    let z2 = F64x4::new(z[4], z[5], z[6], z[7]);
    let y = b0.fma(x, z1);
    let next_z1 = b1 * x - a1 * y + z2;
    let next_z2 = b2 * x - a2 * y;
    z[0..4].copy_from_slice(&next_z1.to_array());
    z[4..8].copy_from_slice(&next_z2.to_array());
    y
}

#[inline(always)]
pub fn allpass1_chain_s1(st: &mut [f64], stages: usize, mut x: f64, k: f64) -> f64 {
    for s in st.iter_mut().take(stages) {
        let y = k * x + *s;
        *s = x - k * y;
        x = y;
    }
    x
}

#[inline(always)]
pub fn allpass1_chain_v4(st: &mut [f64], stages: usize, mut x: F64x4, k: F64x4) -> F64x4 {
    for stage in 0..stages {
        let off = stage * 4;
        let mem = F64x4::new(st[off], st[off + 1], st[off + 2], st[off + 3]);
        let y = k.fma(x, mem);
        let next = x - k * y;
        st[off..off + 4].copy_from_slice(&next.to_array());
        x = y;
    }
    x
}

#[inline(always)]
pub fn allpass2_chain_s1(st: &mut [f64], mut x: f64, coeffs: &[f64; 4]) -> f64 {
    // st layout: 4 stages * 4 f64s [x0, x1, y0, y1] = 16 f64s
    for (i, &a) in coeffs.iter().enumerate() {
        let b = i * 4;
        let y = a * (x + st[b + 3]) - st[b + 1];
        st[b + 1] = st[b];
        st[b] = x;
        st[b + 3] = st[b + 2];
        st[b + 2] = y;
        x = y;
    }
    x
}

#[inline(always)]
pub fn allpass2_chain_v4(st: &mut [f64], mut x: F64x4, coeffs: &[f64; 4]) -> F64x4 {
    // st layout: 4 stages * 16 f64s [x0(4), x1(4), y0(4), y1(4)] = 64 f64s
    for (i, &a_s) in coeffs.iter().enumerate() {
        let b = i * 16;
        let a = F64x4::splat(a_s);
        let x0 = F64x4::new(st[b], st[b + 1], st[b + 2], st[b + 3]);
        let x1 = F64x4::new(st[b + 4], st[b + 5], st[b + 6], st[b + 7]);
        let y0 = F64x4::new(st[b + 8], st[b + 9], st[b + 10], st[b + 11]);
        let y1 = F64x4::new(st[b + 12], st[b + 13], st[b + 14], st[b + 15]);
        let y = a * (x + y1) - x1;
        st[b + 4..b + 8].copy_from_slice(&x0.to_array());
        st[b..b + 4].copy_from_slice(&x.to_array());
        st[b + 12..b + 16].copy_from_slice(&y0.to_array());
        st[b + 8..b + 12].copy_from_slice(&y.to_array());
        x = y;
    }
    x
}

#[inline(always)]
fn fast_pade_tanh(x: f64) -> f64 {
    if x > 4.5 {
        return 1.0;
    }
    if x < -4.5 {
        return -1.0;
    }
    let x2 = x * x;
    (x * (135_135.0 + x2 * (17_325.0 + x2 * (378.0 + x2))))
        / (135_135.0 + x2 * (62_370.0 + x2 * (3_150.0 + x2 * 28.0)))
}

#[inline(always)]
fn diode_clip(x: f64) -> f64 {
    if x >= 0.0 {
        fast_pade_tanh(x * 1.35) * 0.82
    } else {
        fast_pade_tanh(x * 0.95) * 1.08
    }
}

fn clean_ladder_half_step(stages: &mut [f64], input: f64, big_g: f64, g4: f64, res: f64) -> f64 {
    let tail =
        (1.0 - big_g) * (((stages[0] * big_g + stages[1]) * big_g + stages[2]) * big_g + stages[3]);
    let mut v = fast_pade_tanh((input - res * tail) / (1.0 + res * g4));
    for (i, st) in stages.iter_mut().take(4).enumerate() {
        let delta = big_g * (v - *st);
        v = *st + delta;
        *st = v + delta;
        if i < 3 {
            v = fast_pade_tanh(v);
        }
    }
    v
}

fn eval_clean_ladder_out(st: &mut [f64], x: f64, k: f64, res: f64) -> f64 {
    let big_g = k / (1.0 + k);
    let g2 = big_g * big_g;
    let g4 = g2 * g2;
    let r_lad = 3.98 * res;
    let prev = st[7];
    let mid = clean_ladder_half_step(&mut st[2..6], (x + prev) * 0.5, big_g, g4, r_lad);
    let end = clean_ladder_half_step(&mut st[2..6], x, big_g, g4, r_lad);
    (mid + end) * (0.5 + 0.31 * r_lad)
}

fn eval_clean_svf_lane(
    st: &mut [f64],
    sr: f64,
    x: f64,
    cut_hz: f64,
    res: f64,
    mode: usize,
    need_aux: bool,
) -> (f64, f64, f64, f64) {
    let g = if mode == 5 {
        let key = cut_hz + 1_000_000.0;
        if (st[9] - key).abs() > 1e-6 {
            let k = math::tan_half_pi_s((0.5 * cut_hz / sr).clamp(0.0, 0.49));
            st[9] = key;
            st[10] = (2.0 * k) / (1.0 - k * k);
            st[11] = k;
        }
        st[10]
    } else {
        if (st[9] - cut_hz).abs() > 1e-6 {
            st[9] = cut_hz;
            st[10] = math::tan_half_pi_s((cut_hz / sr).clamp(0.0, 0.49));
        }
        st[10]
    };
    let q = 2.0 - 1.94 * res;
    let a = (st[0] + g * (x - st[1])) / (1.0 + g * (g + q));
    let b = st[1] + g * a;
    st[0] = 2.0 * a - st[0];
    st[1] = 2.0 * b - st[1];
    let hi = x - q * a - b;
    let (out, high, band, notch) = if need_aux {
        let high = fast_pade_tanh(hi);
        let band = fast_pade_tanh(a);
        let notch = fast_pade_tanh(hi + b);
        let out = match mode {
            1 => band,
            2 => high,
            3 => notch,
            4 => fast_pade_tanh(b - hi),
            5 => eval_clean_ladder_out(st, x, st[11], res),
            _ => fast_pade_tanh(b),
        };
        (out, high, band, notch)
    } else {
        let mut high = 0.0;
        let mut band = 0.0;
        let mut notch = 0.0;
        let out = match mode {
            1 => {
                band = fast_pade_tanh(a);
                band
            }
            2 => {
                high = fast_pade_tanh(hi);
                high
            }
            3 => {
                notch = fast_pade_tanh(hi + b);
                notch
            }
            4 => fast_pade_tanh(b - hi),
            5 => eval_clean_ladder_out(st, x, st[11], res),
            _ => fast_pade_tanh(b),
        };
        (out, high, band, notch)
    };
    st[7] = x;
    (out, high, band, notch)
}

fn step_ota_cascade(
    s: &mut [f64],
    x: f64,
    big_g: f64,
    res: f64,
    warmth: f64,
) -> (f64, f64, f64, f64) {
    let g2 = big_g * big_g;
    let g4 = g2 * g2;
    let k = 3.92 * res;
    let tail = (1.0 - big_g) * (s[0] * big_g * g2 + s[1] * g2 + s[2] * big_g + s[3]);
    let fb = fast_pade_tanh(tail * (1.0 + 0.4 * warmth));
    let comp = 1.0 + k * (0.34 + 0.25 * warmth);
    let mut v = (x * comp - k * fb) / (1.0 + k * g4);
    let mut p1 = 0.0;
    let mut p2 = 0.0;
    let stage_drive = 1.0 + 0.85 * warmth;
    let inv_stage_drive = 1.0 / stage_drive;
    for (i, st) in s.iter_mut().take(4).enumerate() {
        let diff = fast_pade_tanh((v - *st) * stage_drive) * inv_stage_drive;
        let delta = big_g * diff;
        v = *st + delta;
        *st = v + delta;
        if i == 0 {
            p1 = v;
        } else if i == 1 {
            p2 = v;
        }
    }
    let band = 2.0 * (p1 - p2);
    let high = x - 2.0 * p1 + p2;
    (v, high, band, high + p2)
}

fn step_transistor_ladder(
    s: &mut [f64],
    x: f64,
    big_g: f64,
    res: f64,
    warmth: f64,
) -> (f64, f64, f64, f64) {
    let g2 = big_g * big_g;
    let g3 = g2 * big_g;
    let g4 = g2 * g2;
    let k = 4.05 * res;
    let tail = (1.0 - big_g) * (s[0] * g3 + s[1] * g2 + s[2] * big_g + s[3]);
    let bass_comp = 1.0 + k * (0.28 + 0.32 * warmth);
    let drive = 1.0 + 1.45 * warmth;
    let u = fast_pade_tanh(((x * bass_comp - k * fast_pade_tanh(tail)) / (1.0 + k * g4)) * drive)
        / drive;
    let mut v = u;
    let mut poles = [u, 0.0, 0.0, 0.0, 0.0];
    let stage_sat = 1.0 + 0.55 * warmth;
    for i in 0..4 {
        let delta = big_g * (v - s[i]);
        let y = s[i] + delta;
        s[i] = y + delta;
        v = if i < 3 {
            fast_pade_tanh(y * stage_sat)
        } else {
            y
        };
        poles[i + 1] = v;
    }
    let lp2 = poles[2];
    let bp2 = 2.0 * (poles[1] - lp2);
    let hp2 = poles[0] - 2.0 * poles[1] + lp2;
    (poles[4], hp2, bp2, hp2 + lp2)
}

fn step_ms20_sallen_key(
    s: &mut [f64],
    x: f64,
    big_g: f64,
    res: f64,
    warmth: f64,
) -> (f64, f64, f64, f64) {
    let k = 2.04 * res;
    let drive = 1.0 + 1.8 * warmth;
    let fb_clip = diode_clip(k * s[4] * drive) / drive;
    let denom = (1.0 - k * big_g * (1.0 - big_g) * 0.85).max(0.18);
    let u = (fast_pade_tanh(x * (1.0 + 0.7 * warmth)) + fb_clip * (1.0 - big_g)) / denom;
    let d1 = big_g * (u - s[0]);
    let y1 = s[0] + d1;
    s[0] = y1 + d1;
    let y1_sat = fast_pade_tanh(y1 * (1.0 + 0.6 * warmth));
    let d2 = big_g * (y1_sat + fb_clip - s[1]);
    let y2 = s[1] + d2;
    s[1] = y2 + d2;
    let bp = y1_sat - y2;
    s[4] = bp;
    let hp = u - y1_sat - bp;
    (y2, hp, bp, hp + y2)
}

fn step_sem_svf(s: &mut [f64], x: f64, g: f64, res: f64, warmth: f64) -> (f64, f64, f64, f64) {
    let damp = 2.0 - 1.95 * res;
    let drive = 1.0 + 1.35 * warmth;
    let hp = (fast_pade_tanh(x * (1.0 + 0.45 * warmth)) - (damp + g) * s[2] - s[3])
        / (1.0 + g * (damp + g));
    let v1 = g * hp;
    let bp = fast_pade_tanh((v1 + s[2]) * drive) / drive;
    s[2] = bp + v1;
    let v2 = g * bp;
    let lp = fast_pade_tanh((v2 + s[3]) * (1.0 + 0.35 * warmth));
    s[3] = lp + v2;
    let high = fast_pade_tanh(hp);
    (lp, high, bp, high + lp)
}

fn run_zdf_substep(
    s: &mut [f64],
    x: f64,
    g: f64,
    big_g: f64,
    res: f64,
    warmth: f64,
    circuit: usize,
) -> (f64, f64, f64, f64) {
    match circuit {
        1 => step_transistor_ladder(s, x, big_g, res, warmth),
        2 => step_ms20_sallen_key(s, x, big_g, res, warmth),
        3 => step_sem_svf(s, x, g, res, warmth),
        _ => step_ota_cascade(s, x, big_g, res, warmth),
    }
}

#[derive(Clone, Copy)]
pub struct SvfZdfInputs {
    pub x: f64,
    pub cut_hz: f64,
    pub res_raw: f64,
    pub mode_f: f64,
    pub circuit_f: f64,
    pub warmth_f: f64,
}

pub fn eval_svf_zdf_lane(
    st: &mut [f64],
    sr: f64,
    inp: SvfZdfInputs,
    need_aux: bool,
) -> (f64, f64, f64, f64) {
    let mode = (math::round_js_s(inp.mode_f) as isize).clamp(0, 5) as usize;
    let res = inp.res_raw.clamp(0.0, 1.0);
    if inp.circuit_f < -0.5 {
        let safe_cut = inp.cut_hz.clamp(20.0, sr * 0.44);
        return eval_clean_svf_lane(st, sr, inp.x, safe_cut, res, mode, need_aux);
    }
    let circuit = (math::round_js_s(inp.circuit_f) as isize).clamp(0, 3) as usize;
    let warmth = inp.warmth_f.clamp(0.0, 1.0);
    let safe_cut = inp.cut_hz.clamp(20.0, sr * 0.45);
    let key = -safe_cut;
    if (st[9] - key).abs() > 1e-6 {
        st[9] = key;
        let g_new = math::tan_half_pi_s((safe_cut / (sr * 2.0)).clamp(0.0, 0.49));
        st[10] = g_new;
        st[11] = g_new / (1.0 + g_new);
    }
    let g = st[10];
    let big_g = st[11];
    let mid = (st[8] + inp.x) * 0.5;
    st[8] = inp.x;
    let (m_lp, m_hp, m_bp, m_nt) =
        run_zdf_substep(&mut st[2..7], mid, g, big_g, res, warmth, circuit);
    let (e_lp, e_hp, e_bp, e_nt) =
        run_zdf_substep(&mut st[2..7], inp.x, g, big_g, res, warmth, circuit);
    let lp = (m_lp + e_lp) * 0.5;
    let high = (m_hp + e_hp) * 0.5;
    let band = (m_bp + e_bp) * 0.5;
    let notch = (m_nt + e_nt) * 0.5;
    let out = match mode {
        1 => band,
        2 => high,
        3 => notch,
        4 => lp - high,
        _ => lp,
    };
    st[7] = inp.x;
    (out, high, band, notch)
}

#[inline(always)]
fn pick_zdf_mode(mode: usize, lp: f64, high: f64, band: f64, notch: f64) -> f64 {
    match mode {
        1 => band,
        2 => high,
        3 => notch,
        4 => lp - high,
        _ => lp,
    }
}

#[allow(clippy::too_many_arguments)]
fn run_ota_block16_uniform(
    st: &mut [f64],
    xs: &[f64; crate::opt::BLK],
    big_g: f64,
    res: f64,
    warmth: f64,
    mode: usize,
    write_aux: bool,
    o_out: &mut [f64; crate::opt::BLK],
    o_hi: &mut [f64; crate::opt::BLK],
    o_bp: &mut [f64; crate::opt::BLK],
    o_nt: &mut [f64; crate::opt::BLK],
) {
    let g2 = big_g * big_g;
    let g4 = g2 * g2;
    let omg = 1.0 - big_g;
    let k = 3.92 * res;
    let fb_drive = 1.0 + 0.4 * warmth;
    let comp = 1.0 + k * (0.34 + 0.25 * warmth);
    let denom = 1.0 + k * g4;
    let stage_drive = 1.0 + 0.85 * warmth;
    let inv_stage_drive = 1.0 / stage_drive;
    let (mut s0, mut s1, mut s2, mut s3) = (st[2], st[3], st[4], st[5]);
    let mut prev_x = st[8];

    let mut step = |x: f64| -> (f64, f64, f64, f64) {
        let tail = omg * (s0 * big_g * g2 + s1 * g2 + s2 * big_g + s3);
        let fb = fast_pade_tanh(tail * fb_drive);
        let v0 = (x * comp - k * fb) / denom;
        let d0 = big_g * (fast_pade_tanh((v0 - s0) * stage_drive) * inv_stage_drive);
        let p1 = s0 + d0;
        s0 = p1 + d0;
        let d1 = big_g * (fast_pade_tanh((p1 - s1) * stage_drive) * inv_stage_drive);
        let p2 = s1 + d1;
        s1 = p2 + d1;
        let d2 = big_g * (fast_pade_tanh((p2 - s2) * stage_drive) * inv_stage_drive);
        let p3 = s2 + d2;
        s2 = p3 + d2;
        let d3 = big_g * (fast_pade_tanh((p3 - s3) * stage_drive) * inv_stage_drive);
        let p4 = s3 + d3;
        s3 = p4 + d3;
        let band = 2.0 * (p1 - p2);
        let high = x - 2.0 * p1 + p2;
        (p4, high, band, high + p2)
    };

    for f in 0..crate::opt::BLK {
        let x = xs[f];
        let mid = (prev_x + x) * 0.5;
        prev_x = x;
        let (m_lp, m_hp, m_bp, m_nt) = step(mid);
        let (e_lp, e_hp, e_bp, e_nt) = step(x);
        let lp = (m_lp + e_lp) * 0.5;
        let high = (m_hp + e_hp) * 0.5;
        let band = (m_bp + e_bp) * 0.5;
        let notch = (m_nt + e_nt) * 0.5;
        o_out[f] = pick_zdf_mode(mode, lp, high, band, notch);
        if write_aux {
            o_hi[f] = high;
            o_bp[f] = band;
            o_nt[f] = notch;
        }
    }
    st[2] = s0;
    st[3] = s1;
    st[4] = s2;
    st[5] = s3;
    st[7] = prev_x;
    st[8] = prev_x;
}

#[allow(clippy::too_many_arguments)]
pub fn eval_clean_svf_block16(
    st: &mut [f64],
    sr: f64,
    xs: &[f64; crate::opt::BLK],
    x_zero: bool,
    cs: &[f64; crate::opt::BLK],
    cut_uni: bool,
    res_raw: f64,
    mode_f: f64,
    always_aux: bool,
    touches_end: bool,
    o_out: &mut [f64; crate::opt::BLK],
    o_hi: &mut [f64; crate::opt::BLK],
    o_bp: &mut [f64; crate::opt::BLK],
    o_nt: &mut [f64; crate::opt::BLK],
) {
    let mode = (math::round_js_s(mode_f) as isize).clamp(0, 5) as usize;
    let res = res_raw.clamp(0.0, 1.0);
    let max_cut = sr * 0.44;
    if mode == 5 {
        for f in 0..crate::opt::BLK {
            let safe_cut = cs[if cut_uni { 0 } else { f }].clamp(20.0, max_cut);
            let need_aux = always_aux || (touches_end && f + 1 == crate::opt::BLK);
            let (out, hi, bp, nt) = eval_clean_svf_lane(st, sr, xs[f], safe_cut, res, 5, need_aux);
            o_out[f] = out;
            if need_aux {
                o_hi[f] = hi;
                o_bp[f] = bp;
                o_nt[f] = nt;
            }
        }
        return;
    }

    let mut key_c = st[9];
    let mut g = st[10];
    if cut_uni {
        let safe_cut = cs[0].clamp(20.0, max_cut);
        if (key_c - safe_cut).abs() > 1e-6 {
            key_c = safe_cut;
            g = math::tan_half_pi_s((safe_cut / sr).clamp(0.0, 0.49));
            st[9] = key_c;
            st[10] = g;
        }
        if x_zero && st[0] == 0.0 && st[1] == 0.0 && st[7] == 0.0 {
            return;
        }
    }

    let q = 2.0 - 1.94 * res;
    let mut denom = 1.0 + g * (g + q);
    let mut z0 = st[0];
    let mut z1 = st[1];

    if !always_aux && !touches_end && mode <= 2 {
        for f in 0..crate::opt::BLK {
            if !cut_uni {
                let safe_cut = cs[f].clamp(20.0, max_cut);
                if (key_c - safe_cut).abs() > 1e-6 {
                    key_c = safe_cut;
                    g = math::tan_half_pi_s((safe_cut / sr).clamp(0.0, 0.49));
                    denom = 1.0 + g * (g + q);
                }
            }
            let x = xs[f];
            let a = (z0 + g * (x - z1)) / denom;
            let b = z1 + g * a;
            z0 = 2.0 * a - z0;
            z1 = 2.0 * b - z1;
            o_out[f] = match mode {
                1 => fast_pade_tanh(a),
                2 => fast_pade_tanh(x - q * a - b),
                _ => fast_pade_tanh(b),
            };
        }
    } else {
        for f in 0..crate::opt::BLK {
            if !cut_uni {
                let safe_cut = cs[f].clamp(20.0, max_cut);
                if (key_c - safe_cut).abs() > 1e-6 {
                    key_c = safe_cut;
                    g = math::tan_half_pi_s((safe_cut / sr).clamp(0.0, 0.49));
                    denom = 1.0 + g * (g + q);
                }
            }
            let x = xs[f];
            let a = (z0 + g * (x - z1)) / denom;
            let b = z1 + g * a;
            z0 = 2.0 * a - z0;
            z1 = 2.0 * b - z1;
            let hi = x - q * a - b;
            let need_aux = always_aux || (touches_end && f + 1 == crate::opt::BLK);
            if need_aux {
                let high = fast_pade_tanh(hi);
                let band = fast_pade_tanh(a);
                let notch = fast_pade_tanh(hi + b);
                o_out[f] = match mode {
                    1 => band,
                    2 => high,
                    3 => notch,
                    4 => fast_pade_tanh(b - hi),
                    _ => fast_pade_tanh(b),
                };
                o_hi[f] = high;
                o_bp[f] = band;
                o_nt[f] = notch;
            } else {
                o_out[f] = match mode {
                    1 => fast_pade_tanh(a),
                    2 => fast_pade_tanh(hi),
                    3 => fast_pade_tanh(hi + b),
                    4 => fast_pade_tanh(b - hi),
                    _ => fast_pade_tanh(b),
                };
            }
        }
    }
    st[0] = z0;
    st[1] = z1;
    st[7] = xs[crate::opt::BLK - 1];
    st[9] = key_c;
    st[10] = g;
}

/// Evaluates 16 frames of `SvfZdf` when filter parameters (`cut_hz`, `res_raw`, `mode_f`,
/// `circuit_f`, `warmth_f`) are constant across the block.
#[allow(clippy::too_many_arguments)]
pub fn eval_svf_zdf_block16_uniform(
    st: &mut [f64],
    sr: f64,
    xs: &[f64; crate::opt::BLK],
    x_zero: bool,
    cut_hz: f64,
    res_raw: f64,
    mode_f: f64,
    circuit_f: f64,
    warmth_f: f64,
    always_aux: bool,
    touches_end: bool,
    o_out: &mut [f64; crate::opt::BLK],
    o_hi: &mut [f64; crate::opt::BLK],
    o_bp: &mut [f64; crate::opt::BLK],
    o_nt: &mut [f64; crate::opt::BLK],
) {
    if circuit_f < -0.5 {
        let mut cs = [0.0; crate::opt::BLK];
        cs[0] = cut_hz;
        eval_clean_svf_block16(
            st,
            sr,
            xs,
            x_zero,
            &cs,
            true,
            res_raw,
            mode_f,
            always_aux,
            touches_end,
            o_out,
            o_hi,
            o_bp,
            o_nt,
        );
        return;
    }
    let mode = (math::round_js_s(mode_f) as isize).clamp(0, 5) as usize;
    let res = res_raw.clamp(0.0, 1.0);

    let circuit = (math::round_js_s(circuit_f) as isize).clamp(0, 3) as usize;
    let warmth = warmth_f.clamp(0.0, 1.0);
    let safe_cut = cut_hz.clamp(20.0, sr * 0.45);
    let key = -safe_cut;
    if (st[9] - key).abs() > 1e-6 {
        st[9] = key;
        let g_new = math::tan_half_pi_s((safe_cut / (sr * 2.0)).clamp(0.0, 0.49));
        st[10] = g_new;
        st[11] = g_new / (1.0 + g_new);
    }
    if x_zero && st[2..9].iter().all(|&v| v == 0.0) {
        return;
    }
    let g = st[10];
    let big_g = st[11];
    if circuit == 0 {
        run_ota_block16_uniform(
            st,
            xs,
            big_g,
            res,
            warmth,
            mode,
            always_aux || touches_end,
            o_out,
            o_hi,
            o_bp,
            o_nt,
        );
        return;
    }
    for f in 0..crate::opt::BLK {
        let mid = (st[8] + xs[f]) * 0.5;
        st[8] = xs[f];
        let (m_lp, m_hp, m_bp, m_nt) =
            run_zdf_substep(&mut st[2..7], mid, g, big_g, res, warmth, circuit);
        let (e_lp, e_hp, e_bp, e_nt) =
            run_zdf_substep(&mut st[2..7], xs[f], g, big_g, res, warmth, circuit);
        let lp = (m_lp + e_lp) * 0.5;
        let high = (m_hp + e_hp) * 0.5;
        let band = (m_bp + e_bp) * 0.5;
        let notch = (m_nt + e_nt) * 0.5;
        o_out[f] = pick_zdf_mode(mode, lp, high, band, notch);
        if always_aux || (touches_end && f + 1 == crate::opt::BLK) {
            o_hi[f] = high;
            o_bp[f] = band;
            o_nt[f] = notch;
        }
        st[7] = xs[f];
    }
}
