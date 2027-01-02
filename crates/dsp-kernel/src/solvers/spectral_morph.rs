//! Domain-agnostic 1024-point overlap-add STFT dual-input spectral morphing solver.
//! Supports geometric magnitude interpolation, spectral-envelope/fine-structure split,
//! spectral intersection, formant frequency shifting, temporal smoothing, and peak tracking.

use std::cell::RefCell;

use crate::math;

pub const FFT_N: usize = 1024;
pub const HOP: usize = 256;
pub const BINS: usize = FFT_N / 2 + 1;

const HDR_LEN: usize = 4;
const OFF_IN_A: usize = HDR_LEN;
const OFF_IN_B: usize = OFF_IN_A + FFT_N;
const OFF_OUT: usize = OFF_IN_B + FFT_N;
const OFF_MAG_A: usize = OFF_OUT + FFT_N;
const OFF_MAG_B: usize = OFF_MAG_A + BINS;
pub const STFT_MORPH_STRIDE: usize = OFF_MAG_B + BINS;

const COLA_NORM: f64 = 1.0 / 1.5;
const EPS: f64 = 1e-7;

pub struct StftMorphInputs {
    pub a: f64,
    pub b: f64,
    pub mode: f64,
    pub morph: f64,
    pub body: f64,
    pub tight: f64,
    pub smooth: f64,
    pub shift_st: f64,
}

struct FftTables {
    bit_rev: [u16; FFT_N],
    tw_cos: [f64; FFT_N / 2],
    tw_sin: [f64; FFT_N / 2],
    window: [f64; FFT_N],
}

impl FftTables {
    fn new() -> Self {
        let mut bit_rev = [0_u16; FFT_N];
        for (i, slot) in bit_rev.iter_mut().enumerate() {
            *slot = (i.reverse_bits() >> (usize::BITS - 10)) as u16;
        }
        let mut tw_cos = [0.0_f64; FFT_N / 2];
        let mut tw_sin = [0.0_f64; FFT_N / 2];
        for i in 0..(FFT_N / 2) {
            let turns = -(i as f64) / (FFT_N as f64);
            tw_cos[i] = math::cos_turns_s(turns);
            tw_sin[i] = math::sin_turns_s(turns);
        }
        let mut window = [0.0_f64; FFT_N];
        for (i, w) in window.iter_mut().enumerate() {
            let turns = (i as f64) / (FFT_N as f64);
            *w = 0.5 - 0.5 * math::cos_turns_s(turns);
        }
        Self {
            bit_rev,
            tw_cos,
            tw_sin,
            window,
        }
    }

    fn fft(&self, re: &mut [f64; FFT_N], im: &mut [f64; FFT_N], inverse: bool) {
        for (i, &br) in self.bit_rev.iter().enumerate() {
            let j = br as usize;
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let sign = if inverse { -1.0 } else { 1.0 };
        let mut len = 2;
        while len <= FFT_N {
            let half = len >> 1;
            let step = FFT_N / len;
            let mut i = 0;
            while i < FFT_N {
                for k in 0..half {
                    let idx = k * step;
                    let wr = self.tw_cos[idx];
                    let wi = sign * self.tw_sin[idx];
                    let a_re = re[i + k];
                    let a_im = im[i + k];
                    let b_re = re[i + k + half];
                    let b_im = im[i + k + half];
                    let v_re = b_re * wr - b_im * wi;
                    let v_im = b_re * wi + b_im * wr;
                    re[i + k] = a_re + v_re;
                    im[i + k] = a_im + v_im;
                    re[i + k + half] = a_re - v_re;
                    im[i + k + half] = a_im - v_im;
                }
                i += len;
            }
            len <<= 1;
        }
        if inverse {
            let inv_n = 1.0 / (FFT_N as f64);
            for i in 0..FFT_N {
                re[i] *= inv_n;
                im[i] *= inv_n;
            }
        }
    }
}

struct Scratch {
    tables: FftTables,
    re_a: [f64; FFT_N],
    im_a: [f64; FFT_N],
    re_b: [f64; FFT_N],
    im_b: [f64; FFT_N],
    mag_a: [f64; BINS],
    mag_b: [f64; BINS],
    env_a: [f64; BINS],
    env_b: [f64; BINS],
    out_re: [f64; FFT_N],
    out_im: [f64; FFT_N],
}

impl Scratch {
    fn new() -> Self {
        Self {
            tables: FftTables::new(),
            re_a: [0.0; FFT_N],
            im_a: [0.0; FFT_N],
            re_b: [0.0; FFT_N],
            im_b: [0.0; FFT_N],
            mag_a: [0.0; BINS],
            mag_b: [0.0; BINS],
            env_a: [0.0; BINS],
            env_b: [0.0; BINS],
            out_re: [0.0; FFT_N],
            out_im: [0.0; FFT_N],
        }
    }
}

thread_local! {
    static SCRATCH: RefCell<Scratch> = RefCell::new(Scratch::new());
}

fn smooth_envelope(mag: &[f64; BINS], env: &mut [f64; BINS], radius: usize) {
    let mut prefix = [0.0_f64; BINS + 1];
    for i in 0..BINS {
        prefix[i + 1] = prefix[i] + mag[i];
    }
    for (i, dst) in env.iter_mut().enumerate() {
        let lo = i.saturating_sub(radius);
        let hi = (i + radius + 1).min(BINS);
        *dst = (prefix[hi] - prefix[lo]) / ((hi - lo) as f64);
    }
}

fn sample_shifted_bin(
    re: &[f64; FFT_N],
    im: &[f64; FFT_N],
    k: usize,
    inv_ratio: f64,
) -> (f64, f64) {
    let pos = (k as f64) * inv_ratio;
    if pos < 0.0 || pos >= (BINS - 1) as f64 {
        return (0.0, 0.0);
    }
    let idx = pos as usize;
    let frac = pos - (idx as f64);
    let r = re[idx] + (re[idx + 1] - re[idx]) * frac;
    let i = im[idx] + (im[idx + 1] - im[idx]) * frac;
    (r, i)
}

fn track_peak_hz(mag_a: &[f64; BINS], mag_b: &[f64; BINS], m: f64, sr: f64) -> f64 {
    let bin_hz = sr / (FFT_N as f64);
    let lo = ((75.0 / bin_hz) as usize).clamp(2, BINS - 2);
    let hi = ((3800.0 / bin_hz) as usize).clamp(lo + 1, BINS - 1);
    let mut best_k = lo;
    let mut best_v = 0.0_f64;
    for k in lo..hi {
        let v = mag_a[k] * (1.0 - m) + mag_b[k] * m;
        if v > best_v {
            best_v = v;
            best_k = k;
        }
    }
    (best_k as f64) * bin_hz
}

struct MorphParams {
    mode: u32,
    m: f64,
    m_env: f64,
    m_exc: f64,
    tight: f64,
}

fn compute_bin_mag(mp: &MorphParams, ma: f64, mb: f64, ea: f64, eb: f64) -> f64 {
    match mp.mode {
        1 => {
            let env_out = (ea + EPS).powf(1.0 - mp.m_env) * (eb + EPS).powf(mp.m_env);
            let fine_a = ma / (ea + EPS);
            let fine_b = mb / (eb + EPS);
            let fine_out = fine_a + (fine_b - fine_a) * mp.m_exc;
            env_out * fine_out
        }
        2 => {
            let lin = ma + (mb - ma) * mp.m;
            let shared = (ma * mb).sqrt() * (1.15 + 1.15 * mp.tight);
            let bell = math::sin_turns_s(0.5 * mp.m);
            let amt = bell * (0.45 + 0.55 * mp.tight);
            lin + (shared - lin) * amt
        }
        _ => {
            let lin = ma + (mb - ma) * mp.m;
            let geo = (ma + EPS).powf(1.0 - mp.m) * (mb + EPS).powf(mp.m);
            let base = lin + (geo - lin) * (0.25 + 0.75 * mp.tight);
            if (mp.m_env - mp.m).abs() < 1e-4 {
                base
            } else {
                let env_ratio = ((eb + EPS) / (ea + EPS)).powf((mp.m_env - mp.m) * 0.65);
                base * env_ratio.clamp(0.25, 4.0)
            }
        }
    }
}

fn process_hop(st: &mut [f64], sr: f64, inp: &StftMorphInputs) {
    SCRATCH.with(|cell| {
        let sc = &mut *cell.borrow_mut();
        let pos = (st[0] as usize) & (FFT_N - 1);
        for i in 0..FFT_N {
            let idx = (pos + i) & (FFT_N - 1);
            let w = sc.tables.window[i];
            sc.re_a[i] = st[OFF_IN_A + idx] * w;
            sc.im_a[i] = 0.0;
            sc.re_b[i] = st[OFF_IN_B + idx] * w;
            sc.im_b[i] = 0.0;
        }
        sc.tables.fft(&mut sc.re_a, &mut sc.im_a, false);
        sc.tables.fft(&mut sc.re_b, &mut sc.im_b, false);

        let inv_ratio = math::exp2_s(-inp.shift_st.clamp(-12.0, 12.0) / 12.0);
        let alpha = 1.0 - 0.9 * inp.smooth.clamp(0.0, 1.0);
        let mut shifted_re = [0.0_f64; BINS];
        let mut shifted_im = [0.0_f64; BINS];
        for k in 0..BINS {
            let raw_a = sc.re_a[k].hypot(sc.im_a[k]);
            let (rb, ib) = if (inv_ratio - 1.0).abs() < 1e-4 {
                (sc.re_b[k], sc.im_b[k])
            } else {
                sample_shifted_bin(&sc.re_b, &sc.im_b, k, inv_ratio)
            };
            shifted_re[k] = rb;
            shifted_im[k] = ib;
            let raw_b = rb.hypot(ib);
            let prev_a = st[OFF_MAG_A + k];
            let prev_b = st[OFF_MAG_B + k];
            let ma = prev_a + (raw_a - prev_a) * alpha;
            let mb = prev_b + (raw_b - prev_b) * alpha;
            st[OFF_MAG_A + k] = ma;
            st[OFF_MAG_B + k] = mb;
            sc.mag_a[k] = ma;
            sc.mag_b[k] = mb;
        }

        let m = inp.morph.clamp(0.0, 1.0);
        let body = inp.body.clamp(-1.0, 1.0);
        let tight = inp.tight.clamp(0.0, 1.0);
        let m_env = (m + body * 0.45).clamp(0.0, 1.0);
        let m_exc = (m - body * 0.45).clamp(0.0, 1.0);
        let radius = (4.0 + 28.0 * (1.0 - tight)) as usize;
        smooth_envelope(&sc.mag_a, &mut sc.env_a, radius);
        smooth_envelope(&sc.mag_b, &mut sc.env_b, radius);

        let peak_hz = track_peak_hz(&sc.mag_a, &sc.mag_b, m, sr);
        let prev_hz = if st[2] > 20.0 { st[2] } else { peak_hz };
        st[2] = prev_hz + (peak_hz - prev_hz) * (0.28 - 0.22 * inp.smooth.clamp(0.0, 1.0));

        let mp = MorphParams {
            mode: (inp.mode.round() as i32).clamp(0, 3) as u32,
            m,
            m_env,
            m_exc,
            tight,
        };
        for k in 0..BINS {
            let mag = compute_bin_mag(&mp, sc.mag_a[k], sc.mag_b[k], sc.env_a[k], sc.env_b[k]);
            let vx = (1.0 - m_exc) * sc.re_a[k] + m_exc * shifted_re[k];
            let vy = (1.0 - m_exc) * sc.im_a[k] + m_exc * shifted_im[k];
            let vnorm = vx.hypot(vy);
            let (out_r, out_i) = if vnorm > EPS {
                (mag * vx / vnorm, mag * vy / vnorm)
            } else {
                (0.0, 0.0)
            };
            sc.out_re[k] = out_r;
            sc.out_im[k] = out_i;
            if k > 0 && k < BINS - 1 {
                sc.out_re[FFT_N - k] = out_r;
                sc.out_im[FFT_N - k] = -out_i;
            }
        }
        sc.tables.fft(&mut sc.out_re, &mut sc.out_im, true);

        for i in 0..FFT_N {
            let idx = (pos + i) & (FFT_N - 1);
            st[OFF_OUT + idx] += sc.out_re[i] * sc.tables.window[i] * COLA_NORM;
        }
    });
}

pub fn step_stft_morph_lane(st: &mut [f64], sr: f64, inp: StftMorphInputs) -> (f64, f64) {
    if st.len() < STFT_MORPH_STRIDE {
        return (0.0, 440.0);
    }
    let pos = (st[0] as usize) & (FFT_N - 1);
    st[OFF_IN_A + pos] = inp.a;
    st[OFF_IN_B + pos] = inp.b;
    let out = st[OFF_OUT + pos];
    st[OFF_OUT + pos] = 0.0;

    let next_pos = (pos + 1) & (FFT_N - 1);
    st[0] = next_pos as f64;
    let hop = (st[1] as usize) + 1;
    if hop >= HOP {
        st[1] = 0.0;
        process_hop(st, sr, &inp);
    } else {
        st[1] = hop as f64;
    }
    let tracked = if st[2] > 20.0 { st[2] } else { 440.0 };
    (out, tracked)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stft_morph_reconstructs_endpoints_and_tracks_peak_frequency() {
        let sr = 48000.0;
        let mut st = vec![0.0_f64; STFT_MORPH_STRIDE];
        let mut rms_a = 0.0;
        let mut tracked = 0.0;
        for n in 0..4096 {
            let t = (n as f64) / sr;
            let a = (std::f64::consts::TAU * 523.25 * t).sin();
            let b = (std::f64::consts::TAU * 261.63 * t).sin();
            let (y, pk) = step_stft_morph_lane(
                &mut st,
                sr,
                StftMorphInputs {
                    a,
                    b,
                    mode: 0.0,
                    morph: 0.0,
                    body: 0.0,
                    tight: 0.5,
                    smooth: 0.0,
                    shift_st: 0.0,
                },
            );
            if n >= 2048 {
                rms_a += y * y;
            }
            tracked = pk;
        }
        let rms = (rms_a / 2048.0).sqrt();
        assert!(
            rms > 0.65 && rms < 0.76,
            "expected ~0.707 unity sine RMS, got {rms}"
        );
        assert!(
            (tracked - 523.25).abs() < 60.0,
            "expected tracked peak near 523 Hz, got {tracked}"
        );
    }
}
