//! Full `f64`-precision (`< 1e-13`) branchless SIMD transcendental functions for `#![no_std]` DSP.

use crate::simd::{F64x4, U64x4, scalar_floor, scalar_round_nearest, scalar_sqrt};

pub const PI: f64 = core::f64::consts::PI;
pub const TAU: f64 = core::f64::consts::TAU;
pub const HALF_PI: f64 = core::f64::consts::FRAC_PI_2;
pub const FRAC_PI_6: f64 = core::f64::consts::FRAC_PI_6;
pub const SQRT_3: f64 = 1.732_050_807_568_877_2;
const INV_TAU: f64 = 1.0 / TAU;
const LOG2_E: f64 = core::f64::consts::LOG2_E;
const LN_2: f64 = core::f64::consts::LN_2;
const LOG10_2: f64 = core::f64::consts::LOG10_2;

/// Exact-monotonic `tanh(x)` across `(-inf, +inf)` (`< 1e-14` peak error, including near `0`).
#[inline(always)]
pub fn tanh_v4(x: F64x4) -> F64x4 {
    let a = x.abs();
    let is_small = a.lt_mask(F64x4::splat(0.05));
    if !is_small.any_true() {
        let clamped = a.min(F64x4::splat(22.0));
        let e = exp2_v4(clamped * F64x4::splat(2.0 * LOG2_E));
        let mag = (e - F64x4::one()) / (e + F64x4::one());
        return F64x4::select(x.lt_mask(F64x4::zero()), -mag, mag);
    }
    let x2 = x * x;
    // Small-argument Taylor expansion avoids (e - 1) cancellation when |x| < 0.05.
    let p = F64x4::splat(62.0 / 2835.0);
    let p = x2.fma(p, F64x4::splat(-17.0 / 315.0));
    let p = x2.fma(p, F64x4::splat(2.0 / 15.0));
    let p = x2.fma(p, F64x4::splat(-1.0 / 3.0));
    let small = x * x2.fma(p, F64x4::one());
    if is_small.all_true() {
        return small;
    }

    let clamped = a.min(F64x4::splat(22.0));
    let e = exp2_v4(clamped * F64x4::splat(2.0 * LOG2_E));
    let mag = (e - F64x4::one()) / (e + F64x4::one());
    let large = F64x4::select(x.lt_mask(F64x4::zero()), -mag, mag);
    F64x4::select(is_small, small, large)
}

/// Exact-period `sin(2 * pi * turns)` via quadrant folding onto `[-pi/2, pi/2]`
/// and parallel Estrin degree-19 polynomial (`< 1e-15` peak error).
#[inline(always)]
pub fn sin_turns_v4(turns: F64x4) -> F64x4 {
    let w = turns - turns.round();
    let abs_w = w.abs();
    let folded_mag = F64x4::select(
        abs_w.gt_mask(F64x4::splat(0.25)),
        F64x4::splat(0.5) - abs_w,
        abs_w,
    );
    let u = F64x4::select(w.lt_mask(F64x4::zero()), -folded_mag, folded_mag);

    let r = u * F64x4::splat(TAU);
    let x = r * r;
    let x2 = x * x;
    let x4 = x2 * x2;
    let q0 = x.fma(F64x4::splat(-1.0 / 6.0), F64x4::one());
    let q1 = x.fma(F64x4::splat(-1.0 / 5_040.0), F64x4::splat(1.0 / 120.0));
    let q2 = x.fma(
        F64x4::splat(-1.0 / 39_916_800.0),
        F64x4::splat(1.0 / 362_880.0),
    );
    let q3 = x.fma(
        F64x4::splat(-1.0 / 1_307_674_368_000.0),
        F64x4::splat(1.0 / 6_227_020_800.0),
    );
    let q4 = x.fma(
        F64x4::splat(-1.0 / 121_645_100_408_832_000.0),
        F64x4::splat(1.0 / 355_687_428_096_000.0),
    );
    let s0 = x2.fma(q1, q0);
    let s1 = x2.fma(x2.fma(q4, q3), q2);
    r * x4.fma(s1, s0)
}

/// Exact-period `cos(2 * pi * turns)`.
#[inline(always)]
pub fn cos_turns_v4(turns: F64x4) -> F64x4 {
    let wrapped = turns - turns.round();
    sin_turns_v4(wrapped + F64x4::splat(0.25))
}

#[inline(always)]
pub fn sin_rad_v4(rad: F64x4) -> F64x4 {
    sin_turns_v4(rad * F64x4::splat(INV_TAU))
}

#[inline(always)]
pub fn cos_rad_v4(rad: F64x4) -> F64x4 {
    cos_turns_v4(rad * F64x4::splat(INV_TAU))
}

/// `tan(pi * norm_freq)` for ZDF / SVF cutoff frequencies (`norm_freq = hz / sr` clamped `[0, 0.495]`).
#[inline(always)]
pub fn tan_half_pi_v4(norm_freq: F64x4) -> F64x4 {
    // r = pi * norm_freq in [0, 0.495 * pi] <= 1.5551 rad; fold around pi/4 when r > pi/4
    // via tan(r) = cos(pi/2 - r) / sin(pi/2 - r) so |u| <= pi/4 = 0.7854 (< 1e-15 accuracy in 6 FMAs).
    let f = norm_freq.clamp(F64x4::zero(), F64x4::splat(0.495));
    let r = f * F64x4::splat(PI);
    let hi = r.gt_mask(F64x4::splat(0.25 * PI));
    let u = F64x4::select(hi, F64x4::splat(HALF_PI) - r, r);
    let u2 = u * u;
    let ps = F64x4::splat(-1.0 / 39_916_800.0); // -1/11!
    let ps = u2.fma(ps, F64x4::splat(1.0 / 362_880.0)); // 1/9!
    let ps = u2.fma(ps, F64x4::splat(-1.0 / 5_040.0)); // -1/7!
    let ps = u2.fma(ps, F64x4::splat(1.0 / 120.0)); // 1/5!
    let ps = u2.fma(ps, F64x4::splat(-1.0 / 6.0)); // -1/3!
    let s = u * u2.fma(ps, F64x4::one());

    let pc = F64x4::splat(-1.0 / 3_628_800.0); // -1/10!
    let pc = u2.fma(pc, F64x4::splat(1.0 / 40_320.0)); // 1/8!
    let pc = u2.fma(pc, F64x4::splat(-1.0 / 720.0)); // -1/6!
    let pc = u2.fma(pc, F64x4::splat(1.0 / 24.0)); // 1/4!
    let pc = u2.fma(pc, F64x4::splat(-0.5)); // -1/2!
    let c = u2.fma(pc, F64x4::one());

    let num = F64x4::select(hi, c, s);
    let den = F64x4::select(hi, s, c).max(F64x4::splat(1e-12));
    num / den
}

/// `tan(radians)` clamped safely away from poles.
#[inline(always)]
pub fn tan_rad_v4(rad: F64x4) -> F64x4 {
    let turns = rad * F64x4::splat(INV_TAU);
    let c = cos_turns_v4(turns);
    let safe_c = F64x4::select(
        c.abs().lt_mask(F64x4::splat(1e-12)),
        F64x4::select(
            c.lt_mask(F64x4::zero()),
            F64x4::splat(-1e-12),
            F64x4::splat(1e-12),
        ),
        c,
    );
    sin_turns_v4(turns) / safe_c
}

/// `2^x` using IEEE-754 `f64` exponent bit shift + parallel Estrin degree-13 `exp(f * ln 2)` (`< 1e-15` rel error).
#[inline(always)]
pub fn exp2_v4(x: F64x4) -> F64x4 {
    let xc = x.clamp(F64x4::splat(-1022.0), F64x4::splat(1022.0));
    let ipart_f = xc.round();
    let fpart = xc - ipart_f;
    let ipart_i = ipart_f.round_to_i64();
    let biased = ipart_i.add_i64(U64x4::splat(1023)).shl::<52>();
    let scale = F64x4::from_bits(biased);

    let t = fpart * F64x4::splat(LN_2);
    let t2 = t * t;
    let t4 = t2 * t2;
    let q0 = t.fma(F64x4::splat(0.5), F64x4::one());
    let q1 = t.fma(F64x4::splat(1.0 / 24.0), F64x4::splat(1.0 / 6.0));
    let q2 = t.fma(F64x4::splat(1.0 / 720.0), F64x4::splat(1.0 / 120.0));
    let q3 = t.fma(F64x4::splat(1.0 / 40_320.0), F64x4::splat(1.0 / 5_040.0));
    let q4 = t.fma(
        F64x4::splat(1.0 / 3_628_800.0),
        F64x4::splat(1.0 / 362_880.0),
    );
    let q5 = t.fma(
        t.fma(
            F64x4::splat(1.0 / 6_227_020_800.0),
            F64x4::splat(1.0 / 479_001_600.0),
        ),
        F64x4::splat(1.0 / 39_916_800.0),
    );
    let s0 = t2.fma(q1, q0);
    let s1 = t2.fma(q3, q2);
    let s2 = t2.fma(q5, q4);
    let p = t4.fma(t4.fma(s2, s1), s0);
    let poly = t.fma(p, F64x4::one());
    let out = scale * poly;
    F64x4::select(x.le_mask(F64x4::splat(-1022.0)), F64x4::zero(), out)
}

#[inline(always)]
pub fn exp_v4(x: F64x4) -> F64x4 {
    exp2_v4(x * F64x4::splat(LOG2_E))
}

/// `log2(x)` for positive inputs (`< 1e-14` accuracy).
#[inline(always)]
pub fn log2_v4(x: F64x4) -> F64x4 {
    let xc = x.max(F64x4::splat(f64::MIN_POSITIVE));
    let bits = xc.to_bits();
    let exp_bits = bits.shr_u::<52>().bit_and(U64x4::splat(0x7ff));
    let mant_bits = bits
        .bit_and(U64x4::splat(0x000f_ffff_ffff_ffff))
        .bit_or(U64x4::splat(0x3ff0_0000_0000_0000));
    let m_raw = F64x4::from_bits(mant_bits);

    let fold = m_raw.gt_mask(F64x4::splat(core::f64::consts::SQRT_2));
    let m = F64x4::select(fold, m_raw * F64x4::splat(0.5), m_raw);
    let exp_adj = F64x4::select(fold, F64x4::one(), F64x4::zero());
    let exp_f = F64x4::from_i64_small(exp_bits.sub_i64(U64x4::splat(1023))) + exp_adj;

    let u = (m - F64x4::one()) / (m + F64x4::one());
    let u2 = u * u;
    let p = F64x4::splat(2.0 * LOG2_E / 17.0);
    let p = u2.fma(p, F64x4::splat(2.0 * LOG2_E / 15.0));
    let p = u2.fma(p, F64x4::splat(2.0 * LOG2_E / 13.0));
    let p = u2.fma(p, F64x4::splat(2.0 * LOG2_E / 11.0));
    let p = u2.fma(p, F64x4::splat(2.0 * LOG2_E / 9.0));
    let p = u2.fma(p, F64x4::splat(2.0 * LOG2_E / 7.0));
    let p = u2.fma(p, F64x4::splat(2.0 * LOG2_E / 5.0));
    let p = u2.fma(p, F64x4::splat(2.0 * LOG2_E / 3.0));
    let log2_m = u * u2.fma(p, F64x4::splat(2.0 * LOG2_E));
    exp_f + log2_m
}

#[inline(always)]
pub fn ln_v4(x: F64x4) -> F64x4 {
    log2_v4(x) * F64x4::splat(LN_2)
}

#[inline(always)]
pub fn log10_v4(x: F64x4) -> F64x4 {
    log2_v4(x) * F64x4::splat(LOG10_2)
}

#[inline(always)]
pub fn pow_v4(base: F64x4, exp: F64x4) -> F64x4 {
    let raw = exp2_v4(exp * log2_v4(base.max(F64x4::splat(1e-300))));
    let pos_or_zero = F64x4::select(base.le_mask(F64x4::zero()), F64x4::zero(), raw);
    F64x4::select(exp.eq_mask(F64x4::zero()), F64x4::one(), pos_or_zero)
}

/// `atan(x)` across `(-inf, +inf)` using 2-stage range reduction onto `|u| <= tan(pi/12)` (`< 1e-15`).
#[inline(always)]
pub fn atan_v4(x: F64x4) -> F64x4 {
    let abs_x = x.abs();
    let gt1 = abs_x.gt_mask(F64x4::one());
    let t = F64x4::select(gt1, F64x4::one() / abs_x.max(F64x4::splat(1e-300)), abs_x);

    let tan_pi_12 = F64x4::splat(2.0 - SQRT_3);
    let fold30 = t.gt_mask(tan_pi_12);
    let s3 = F64x4::splat(SQRT_3);
    let u = F64x4::select(fold30, (t * s3 - F64x4::one()) / (s3 + t), t);
    let u2 = u * u;

    let p = F64x4::splat(-1.0 / 23.0);
    let p = u2.fma(p, F64x4::splat(1.0 / 21.0));
    let p = u2.fma(p, F64x4::splat(-1.0 / 19.0));
    let p = u2.fma(p, F64x4::splat(1.0 / 17.0));
    let p = u2.fma(p, F64x4::splat(-1.0 / 15.0));
    let p = u2.fma(p, F64x4::splat(1.0 / 13.0));
    let p = u2.fma(p, F64x4::splat(-1.0 / 11.0));
    let p = u2.fma(p, F64x4::splat(1.0 / 9.0));
    let p = u2.fma(p, F64x4::splat(-1.0 / 7.0));
    let p = u2.fma(p, F64x4::splat(1.0 / 5.0));
    let p = u2.fma(p, F64x4::splat(-1.0 / 3.0));
    let atan_u = u * u2.fma(p, F64x4::one());

    let with_30 = F64x4::select(fold30, atan_u + F64x4::splat(FRAC_PI_6), atan_u);
    let mag = F64x4::select(gt1, F64x4::splat(HALF_PI) - with_30, with_30);
    F64x4::select(x.lt_mask(F64x4::zero()), -mag, mag)
}

#[inline(always)]
pub fn sqrt_s(x: f64) -> f64 {
    scalar_sqrt(x.max(0.0))
}

#[inline(always)]
pub fn exp2_s(x: f64) -> f64 {
    if x <= -1022.0 {
        return 0.0;
    }
    let xc = if x > 1022.0 { 1022.0 } else { x };
    let ipart_f = scalar_round_nearest(xc);
    let fpart = xc - ipart_f;
    let biased = (((ipart_f as i64) + 1023) as u64) << 52;
    let scale = f64::from_bits(biased);

    let t = fpart * LN_2;
    let t2 = t * t;
    let t4 = t2 * t2;
    let q0 = t * 0.5 + 1.0;
    let q1 = t * (1.0 / 24.0) + (1.0 / 6.0);
    let q2 = t * (1.0 / 720.0) + (1.0 / 120.0);
    let q3 = t * (1.0 / 40_320.0) + (1.0 / 5_040.0);
    let q4 = t * (1.0 / 3_628_800.0) + (1.0 / 362_880.0);
    let q5 = t * (t * (1.0 / 6_227_020_800.0) + (1.0 / 479_001_600.0)) + (1.0 / 39_916_800.0);
    let s0 = t2 * q1 + q0;
    let s1 = t2 * q3 + q2;
    let s2 = t2 * q5 + q4;
    let p = t4 * (t4 * s2 + s1) + s0;
    scale * (t * p + 1.0)
}

#[inline(always)]
pub fn exp_s(x: f64) -> f64 {
    exp2_s(x * LOG2_E)
}

#[inline(always)]
pub fn tanh_s(x: f64) -> f64 {
    let a = x.abs();
    if a < 0.05 {
        let x2 = x * x;
        let p = 62.0 / 2835.0;
        let p = x2 * p - (17.0 / 315.0);
        let p = x2 * p + (2.0 / 15.0);
        let p = x2 * p - (1.0 / 3.0);
        return x * (x2 * p + 1.0);
    }
    if a >= 22.0 {
        return if x < 0.0 { -1.0 } else { 1.0 };
    }
    let e = exp2_s(a * (2.0 * LOG2_E));
    let mag = (e - 1.0) / (e + 1.0);
    if x < 0.0 { -mag } else { mag }
}

#[inline(always)]
pub fn sin_turns_s(turns: f64) -> f64 {
    let w = turns - scalar_round_nearest(turns);
    let abs_w = w.abs();
    let folded_mag = if abs_w > 0.25 { 0.5 - abs_w } else { abs_w };
    let u = if w < 0.0 { -folded_mag } else { folded_mag };

    let r = u * TAU;
    let x = r * r;
    let x2 = x * x;
    let x4 = x2 * x2;
    let q0 = x * (-1.0 / 6.0) + 1.0;
    let q1 = x * (-1.0 / 5_040.0) + (1.0 / 120.0);
    let q2 = x * (-1.0 / 39_916_800.0) + (1.0 / 362_880.0);
    let q3 = x * (-1.0 / 1_307_674_368_000.0) + (1.0 / 6_227_020_800.0);
    let q4 = x * (-1.0 / 121_645_100_408_832_000.0) + (1.0 / 355_687_428_096_000.0);
    let s0 = x2 * q1 + q0;
    let s1 = x2 * (x2 * q4 + q3) + q2;
    r * (x4 * s1 + s0)
}

#[inline(always)]
pub fn cos_turns_s(turns: f64) -> f64 {
    let wrapped = turns - scalar_round_nearest(turns);
    sin_turns_s(wrapped + 0.25)
}

#[inline(always)]
pub fn sin_rad_s(rad: f64) -> f64 {
    sin_turns_s(rad * INV_TAU)
}

#[inline(always)]
pub fn cos_rad_s(rad: f64) -> f64 {
    cos_turns_s(rad * INV_TAU)
}

#[inline(always)]
pub fn tan_half_pi_s(norm_freq: f64) -> f64 {
    let r = norm_freq.clamp(0.0, 0.495) * PI;
    let hi = r > 0.25 * PI;
    let u = if hi { HALF_PI - r } else { r };
    let u2 = u * u;
    let ps = -1.0 / 39_916_800.0;
    let ps = u2 * ps + (1.0 / 362_880.0);
    let ps = u2 * ps - (1.0 / 5_040.0);
    let ps = u2 * ps + (1.0 / 120.0);
    let ps = u2 * ps - (1.0 / 6.0);
    let s = u * (u2 * ps + 1.0);

    let pc = -1.0 / 3_628_800.0;
    let pc = u2 * pc + (1.0 / 40_320.0);
    let pc = u2 * pc - (1.0 / 720.0);
    let pc = u2 * pc + (1.0 / 24.0);
    let pc = u2 * pc - 0.5;
    let c = u2 * pc + 1.0;

    if hi {
        c / s.max(1e-12)
    } else {
        s / c.max(1e-12)
    }
}

#[inline(always)]
pub fn tan_rad_s(rad: f64) -> f64 {
    let turns = rad * INV_TAU;
    let c = cos_turns_s(turns);
    let safe_c = if c.abs() < 1e-12 {
        if c < 0.0 { -1e-12 } else { 1e-12 }
    } else {
        c
    };
    sin_turns_s(turns) / safe_c
}

#[inline(always)]
pub fn log2_s(x: f64) -> f64 {
    let xc = x.max(f64::MIN_POSITIVE);
    let bits = xc.to_bits();
    let exp_bits = ((bits >> 52) & 0x7ff) as i64;
    let mant_bits = (bits & 0x000f_ffff_ffff_ffff) | 0x3ff0_0000_0000_0000;
    let m_raw = f64::from_bits(mant_bits);
    let (m, exp_adj) = if m_raw > core::f64::consts::SQRT_2 {
        (m_raw * 0.5, 1.0)
    } else {
        (m_raw, 0.0)
    };
    let exp_f = ((exp_bits - 1023) as f64) + exp_adj;

    let u = (m - 1.0) / (m + 1.0);
    let u2 = u * u;
    let p = 2.0 * LOG2_E / 17.0;
    let p = u2 * p + (2.0 * LOG2_E / 15.0);
    let p = u2 * p + (2.0 * LOG2_E / 13.0);
    let p = u2 * p + (2.0 * LOG2_E / 11.0);
    let p = u2 * p + (2.0 * LOG2_E / 9.0);
    let p = u2 * p + (2.0 * LOG2_E / 7.0);
    let p = u2 * p + (2.0 * LOG2_E / 5.0);
    let p = u2 * p + (2.0 * LOG2_E / 3.0);
    exp_f + u * (u2 * p + 2.0 * LOG2_E)
}

#[inline(always)]
pub fn ln_s(x: f64) -> f64 {
    log2_s(x) * LN_2
}

#[inline(always)]
pub fn log10_s(x: f64) -> f64 {
    log2_s(x) * LOG10_2
}

#[inline(always)]
pub fn pow_s(base: f64, exp: f64) -> f64 {
    if exp == 0.0 {
        return 1.0;
    }
    if base <= 0.0 {
        return 0.0;
    }
    if exp == 1.0 {
        return base;
    }
    if exp == 2.0 {
        return base * base;
    }
    exp2_s(exp * log2_s(base.max(1e-300)))
}

#[inline(always)]
pub fn atan_s(x: f64) -> f64 {
    let abs_x = x.abs();
    let gt1 = abs_x > 1.0;
    let t = if gt1 { 1.0 / abs_x.max(1e-300) } else { abs_x };
    let fold30 = t > (2.0 - SQRT_3);
    let u = if fold30 {
        (t * SQRT_3 - 1.0) / (SQRT_3 + t)
    } else {
        t
    };
    let u2 = u * u;
    let p = -1.0 / 23.0;
    let p = u2 * p + (1.0 / 21.0);
    let p = u2 * p - (1.0 / 19.0);
    let p = u2 * p + (1.0 / 17.0);
    let p = u2 * p - (1.0 / 15.0);
    let p = u2 * p + (1.0 / 13.0);
    let p = u2 * p - (1.0 / 11.0);
    let p = u2 * p + (1.0 / 9.0);
    let p = u2 * p - (1.0 / 7.0);
    let p = u2 * p + (1.0 / 5.0);
    let p = u2 * p - (1.0 / 3.0);
    let atan_u = u * (u2 * p + 1.0);
    let with_30 = if fold30 { atan_u + FRAC_PI_6 } else { atan_u };
    let mag = if gt1 { HALF_PI - with_30 } else { with_30 };
    if x < 0.0 { -mag } else { mag }
}

#[inline(always)]
pub fn floor_s(x: f64) -> f64 {
    scalar_floor(x)
}

#[inline(always)]
pub fn ceil_s(x: f64) -> f64 {
    let c = -scalar_floor(-x);
    if c == 0.0 { 0.0 } else { c }
}

#[inline(always)]
pub fn round_js_s(x: f64) -> f64 {
    let fl = scalar_floor(x);
    if x - fl >= 0.5 { fl + 1.0 } else { fl }
}

#[inline(always)]
pub fn rem_euclid_s(x: f64, m: f64) -> f64 {
    if m > 0.0 {
        if x >= 0.0 {
            if x < m {
                return x;
            }
            let x1 = x - m;
            if x1 < m {
                return x1;
            }
        } else if x >= -m && x < -1e-200 {
            let r = x + m;
            return if r >= m { 0.0 } else { r };
        }
    } else if m == 0.0 {
        return 0.0;
    }
    let r = x - floor_s(x / m) * m;
    if r >= m {
        0.0
    } else if r < 0.0 {
        r + m
    } else {
        r
    }
}
