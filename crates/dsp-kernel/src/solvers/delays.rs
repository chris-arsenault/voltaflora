//! Domain-agnostic table interpolation, piecewise breakpoint curves, fractional delay lines,
//! and 8-line orthogonal Hadamard FDN solver.

use crate::math;

#[inline(always)]
pub fn table_lerp(table: &[f64], pos: f64) -> f64 {
    if table.is_empty() {
        return 0.0;
    }
    if table.len() == 1 {
        return table[0];
    }
    let max_idx = (table.len() - 1) as f64;
    let p = pos.clamp(0.0, max_idx);
    let i = (p as usize).min(table.len() - 2);
    let frac = p - (i as f64);
    table[i] + (table[i + 1] - table[i]) * frac
}

#[inline(always)]
pub fn piecewise_curve(pts: &[f64], count: usize, x: f64) -> f64 {
    if count < 2 || pts.len() < count * 3 {
        return 0.0;
    }
    let mut i = 1;
    while i < count - 1 && pts[i * 3] < x {
        i += 1;
    }
    let p0 = (i - 1) * 3;
    let p1 = i * 3;
    let a = pts[p0];
    let y0 = pts[p0 + 1];
    let b = pts[p1];
    let y1 = pts[p1 + 1];
    let c = pts[p1 + 2];
    let span = (b - a).max(1e-12);
    let u = ((x - a) / span).clamp(0.0, 1.0);
    let shaped = if (c - 1.0).abs() < 1e-12 {
        u
    } else {
        math::pow_s(u, c)
    };
    y0 + (y1 - y0) * shaped
}

#[inline(always)]
fn wrap_idx(raw: usize, len: usize) -> usize {
    if raw < len { raw } else { raw % len }
}

/// Circular delay buffer layout in `buf`:
/// `buf[0]` = integer write cursor `0..cap-1` stored as `f64`,
/// `buf[1..=cap]` = ring buffer samples.
#[inline(always)]
pub fn delay_read_at_cursor(buf: &[f64], cap: usize, pos: usize, lag: f64, interp: u32) -> f64 {
    let ring = &buf[1..=cap];
    let cap_f = cap as f64;
    if interp == 2 {
        let off = (pos as isize - math::round_js_s(lag) as isize).rem_euclid(cap as isize) as usize;
        return ring[off];
    }
    let x = math::rem_euclid_s((pos as f64) - lag, cap_f);
    let i = wrap_idx(x as usize, cap);
    let frac = x - (i as f64);
    let j = if i + 1 == cap { 0 } else { i + 1 };
    if interp == 1 && cap >= 4 {
        let im1 = if i == 0 { cap - 1 } else { i - 1 };
        let jp1 = if j + 1 == cap { 0 } else { j + 1 };
        let xm1 = ring[im1];
        let x0 = ring[i];
        let x1 = ring[j];
        let x2 = ring[jp1];
        return x0
            + 0.5
                * frac
                * (x1 - xm1
                    + frac
                        * (2.0 * xm1 - 5.0 * x0 + 4.0 * x1 - x2
                            + frac * (3.0 * (x0 - x1) + x2 - xm1)));
    }
    ring[i] + (ring[j] - ring[i]) * frac
}

#[inline(always)]
pub fn delay_read(buf: &[f64], cap: usize, lag: f64, interp: u32) -> f64 {
    if cap == 0 || buf.len() <= cap {
        return 0.0;
    }
    let pos = wrap_idx(buf[0] as usize, cap);
    delay_read_at_cursor(buf, cap, pos, lag, interp)
}

#[inline(always)]
pub fn delay_write(buf: &mut [f64], cap: usize, val: f64) {
    if cap == 0 || buf.len() <= cap {
        return;
    }
    let pos = wrap_idx(buf[0] as usize, cap);
    buf[1 + pos] = val;
    let next = if pos + 1 == cap { 0 } else { pos + 1 };
    buf[0] = next as f64;
}

const FDN_LINE_TIMES: [f64; 8] = [
    0.0297, 0.0329, 0.0371, 0.0411, 0.0437, 0.0479, 0.0531, 0.0593,
];
const FDN_DIFF_TIMES: [f64; 4] = [0.0047, 0.0071, 0.0097, 0.0121];

#[derive(Clone, Copy, Debug)]
pub struct Fdn8Layout {
    pub pre_len: usize,
    pub diff_lens: [usize; 4],
    pub line_lens: [usize; 8],
    pub total_f64: usize,
}

pub fn compute_fdn8_layout(sr: f64) -> Fdn8Layout {
    let pre_len = (math::ceil_s(sr * 0.15) as usize) + 2;
    let diff_lens = FDN_DIFF_TIMES.map(|t| (math::round_js_s(t * sr) as usize).max(2));
    let line_lens = FDN_LINE_TIMES.map(|t| ((math::round_js_s(t * sr) as usize) | 1).max(3));
    // Header: [init_flag, pre_pos, pre_lag, diff_at(4), line_at(8), line_low(8), cached_decay, line_gain(8)] = 32
    let mut total = 32 + pre_len * 2;
    for &dl in &diff_lens {
        total += dl;
    }
    for &ll in &line_lens {
        total += ll;
    }
    Fdn8Layout {
        pre_len,
        diff_lens,
        line_lens,
        total_f64: total,
    }
}

#[inline(always)]
fn read_linear_raw(ring: &[f64], pos: usize, lag: f64) -> f64 {
    let len = ring.len();
    let mut x = (pos as f64) - lag;
    if x < 0.0 {
        x += len as f64;
    }
    let x = math::rem_euclid_s(x, len as f64);
    let i = wrap_idx(x as usize, len);
    let j = if i + 1 == len { 0 } else { i + 1 };
    unsafe {
        let r0 = *ring.get_unchecked(i);
        let r1 = *ring.get_unchecked(j);
        r0 + (r1 - r0) * (x - (i as f64))
    }
}

#[inline(always)]
fn update_fdn8_decay_gains(st: &mut [f64], sr: f64, layout: &Fdn8Layout, decay_s: f64) {
    if (st[23] - decay_s).abs() > 1e-12 {
        st[23] = decay_s;
        let denom = (sr * decay_s).max(1.0);
        for (i, &ll) in layout.line_lens.iter().enumerate() {
            st[24 + i] = math::pow_s(10.0, (-3.0 * (ll as f64)) / denom);
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn step_fdn8_lane(
    st: &mut [f64],
    sr: f64,
    layout: &Fdn8Layout,
    left: f64,
    right: f64,
    pre_ms: f64,
    decay_s: f64,
    damp_alpha: f64,
    width: f64,
) -> (f64, f64) {
    if st.len() < layout.total_f64 {
        return (0.0, 0.0);
    }
    if st[0] == 0.0 {
        st[0] = 1.0;
        st[2] = (pre_ms * sr) * 0.001;
        // No real decay is negative, so the first update always fills the line gains.
        st[23] = -1.0;
    }
    update_fdn8_decay_gains(st, sr, layout, decay_s);

    let pre_pos = wrap_idx(st[1] as usize, layout.pre_len);
    let pre_l_off = 32;
    let pre_r_off = pre_l_off + layout.pre_len;
    st[pre_l_off + pre_pos] = left;
    st[pre_r_off + pre_pos] = right;
    st[2] += 0.002 * ((pre_ms * sr) * 0.001 - st[2]);
    let pre_lag = st[2];
    let mut a = read_linear_raw(&st[pre_l_off..pre_r_off], pre_pos, pre_lag);
    let mut b = read_linear_raw(&st[pre_r_off..pre_r_off + layout.pre_len], pre_pos, pre_lag);
    st[1] = (if pre_pos + 1 == layout.pre_len {
        0
    } else {
        pre_pos + 1
    }) as f64;

    let mut cursor = pre_r_off + layout.pre_len;
    for (i, &dlen) in layout.diff_lens.iter().enumerate() {
        let at = wrap_idx(st[3 + i] as usize, dlen);
        let x = if (i & 1) != 0 { b } else { a };
        let y = st[cursor + at] - 0.62 * x;
        st[cursor + at] = x + 0.62 * y;
        st[3 + i] = (if at + 1 == dlen { 0 } else { at + 1 }) as f64;
        if (i & 1) != 0 {
            b = y;
        } else {
            a = y;
        }
        cursor += dlen;
    }

    let mut total = 0.0;
    let mut wl = 0.0;
    let mut wr = 0.0;
    let mut line_ats = [0_usize; 8];
    let lines_base = cursor;
    for (i, &llen) in layout.line_lens.iter().enumerate() {
        let at = wrap_idx(st[7 + i] as usize, llen);
        line_ats[i] = at;
        let v = st[cursor + at];
        let mut low = st[15 + i];
        low += damp_alpha * (v - low);
        st[15 + i] = low;
        total += low;
        wl += if (i & 2) != 0 { v } else { -v };
        wr += if (i & 4) != 0 { v } else { -v };
        cursor += llen;
    }

    cursor = lines_base;
    for (i, &llen) in layout.line_lens.iter().enumerate() {
        let at = line_ats[i];
        let feed = if (i & 1) != 0 { b } else { a };
        let gain = st[24 + i];
        let low = st[15 + i];
        st[cursor + at] = feed * 0.5 + gain * (low - 0.25 * total);
        st[7 + i] = (if at + 1 == llen { 0 } else { at + 1 }) as f64;
        cursor += llen;
    }

    let mid = (wl + wr) * 0.25;
    let side = (wl - wr) * 0.25 * width;
    (mid + side, mid - side)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Seconds until the undamped tail's remaining energy falls 60 dB.
    fn measured_t60(decay_s: f64) -> f64 {
        let sr = 48_000.0;
        let layout = compute_fdn8_layout(sr);
        let mut st = vec![0.0; layout.total_f64];
        let frames = (sr * decay_s * 2.0) as usize;
        let energy: Vec<f64> = (0..frames)
            .map(|n| {
                let x = if n == 0 { 1.0 } else { 0.0 };
                let (l, r) = step_fdn8_lane(&mut st, sr, &layout, x, x, 0.0, decay_s, 1.0, 1.0);
                l * l + r * r
            })
            .collect();
        let floor = energy.iter().sum::<f64>() * 1e-6;
        let mut rest = 0.0;
        let last = energy
            .iter()
            .rposition(|e| {
                rest += e;
                rest > floor
            })
            .unwrap();
        last as f64 / sr
    }

    #[test]
    fn fdn8_tail_lasts_for_the_decay_time() {
        for decay in [0.5, 2.8, 6.0] {
            let t60 = measured_t60(decay);
            assert!(
                (t60 / decay - 1.0).abs() < 0.15,
                "decay {decay} s measured {t60} s"
            );
        }
    }
}
