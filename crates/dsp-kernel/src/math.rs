//! `f64` transcendental and audio-math helpers built on `std`.

use crate::simd::F64x4;

pub const PI: f64 = core::f64::consts::PI;
pub const TAU: f64 = core::f64::consts::TAU;
pub const HALF_PI: f64 = core::f64::consts::FRAC_PI_2;
pub const FRAC_PI_6: f64 = core::f64::consts::FRAC_PI_6;
pub const SQRT_3: f64 = 1.732_050_807_568_877_2;

#[inline(always)]
fn map4(x: F64x4, f: impl Fn(f64) -> f64) -> F64x4 {
    F64x4::from_array(x.to_array().map(f))
}

#[inline(always)]
pub fn sqrt_s(x: f64) -> f64 {
    x.max(0.0).sqrt()
}

#[inline(always)]
pub fn exp2_s(x: f64) -> f64 {
    x.clamp(-1022.0, 1023.0).exp2()
}

#[inline(always)]
pub fn exp_s(x: f64) -> f64 {
    x.clamp(-708.0, 709.0).exp()
}

#[inline(always)]
pub fn tanh_s(x: f64) -> f64 {
    x.tanh()
}

#[inline(always)]
pub fn sin_turns_s(turns: f64) -> f64 {
    let w = turns - turns.round();
    (w * TAU).sin()
}

#[inline(always)]
pub fn cos_turns_s(turns: f64) -> f64 {
    let w = turns - turns.round();
    (w * TAU).cos()
}

#[inline(always)]
pub fn sin_rad_s(rad: f64) -> f64 {
    rad.sin()
}

#[inline(always)]
pub fn cos_rad_s(rad: f64) -> f64 {
    rad.cos()
}

#[inline(always)]
pub fn tan_half_pi_s(norm_freq: f64) -> f64 {
    (norm_freq.clamp(0.0, 0.495) * PI).tan()
}

#[inline(always)]
pub fn tan_rad_s(rad: f64) -> f64 {
    rad.tan()
}

#[inline(always)]
pub fn log2_s(x: f64) -> f64 {
    x.max(1e-300).log2()
}

#[inline(always)]
pub fn ln_s(x: f64) -> f64 {
    x.max(1e-300).ln()
}

#[inline(always)]
pub fn log10_s(x: f64) -> f64 {
    x.max(1e-300).log10()
}

#[inline(always)]
pub fn pow_s(base: f64, exp: f64) -> f64 {
    if exp == 0.0 {
        return 1.0;
    }
    if base <= 0.0 {
        return 0.0;
    }
    base.powf(exp)
}

#[inline(always)]
pub fn atan_s(x: f64) -> f64 {
    x.atan()
}

#[inline(always)]
pub fn floor_s(x: f64) -> f64 {
    x.floor()
}

#[inline(always)]
pub fn ceil_s(x: f64) -> f64 {
    let c = x.ceil();
    if c == 0.0 { 0.0 } else { c }
}

#[inline(always)]
pub fn round_js_s(x: f64) -> f64 {
    let fl = x.floor();
    if x - fl >= 0.5 { fl + 1.0 } else { fl }
}

#[inline(always)]
pub fn rem_euclid_s(x: f64, m: f64) -> f64 {
    if m == 0.0 {
        return 0.0;
    }
    let r = x - (x / m).floor() * m;
    if r >= m {
        0.0
    } else if r < 0.0 {
        r + m
    } else {
        r
    }
}

#[inline(always)]
pub fn tanh_v4(x: F64x4) -> F64x4 {
    map4(x, tanh_s)
}

#[inline(always)]
pub fn sin_turns_v4(turns: F64x4) -> F64x4 {
    map4(turns, sin_turns_s)
}

#[inline(always)]
pub fn cos_turns_v4(turns: F64x4) -> F64x4 {
    map4(turns, cos_turns_s)
}

#[inline(always)]
pub fn sin_rad_v4(rad: F64x4) -> F64x4 {
    map4(rad, sin_rad_s)
}

#[inline(always)]
pub fn cos_rad_v4(rad: F64x4) -> F64x4 {
    map4(rad, cos_rad_s)
}

#[inline(always)]
pub fn tan_half_pi_v4(norm_freq: F64x4) -> F64x4 {
    map4(norm_freq, tan_half_pi_s)
}

#[inline(always)]
pub fn tan_rad_v4(rad: F64x4) -> F64x4 {
    map4(rad, tan_rad_s)
}

#[inline(always)]
pub fn exp2_v4(x: F64x4) -> F64x4 {
    map4(x, exp2_s)
}

#[inline(always)]
pub fn exp_v4(x: F64x4) -> F64x4 {
    map4(x, exp_s)
}

#[inline(always)]
pub fn log2_v4(x: F64x4) -> F64x4 {
    map4(x, log2_s)
}

#[inline(always)]
pub fn ln_v4(x: F64x4) -> F64x4 {
    map4(x, ln_s)
}

#[inline(always)]
pub fn log10_v4(x: F64x4) -> F64x4 {
    map4(x, log10_s)
}

#[inline(always)]
pub fn pow_v4(base: F64x4, exp: F64x4) -> F64x4 {
    let ba = base.to_array();
    let ea = exp.to_array();
    F64x4::from_array([
        pow_s(ba[0], ea[0]),
        pow_s(ba[1], ea[1]),
        pow_s(ba[2], ea[2]),
        pow_s(ba[3], ea[3]),
    ])
}

#[inline(always)]
pub fn atan_v4(x: F64x4) -> F64x4 {
    map4(x, atan_s)
}
