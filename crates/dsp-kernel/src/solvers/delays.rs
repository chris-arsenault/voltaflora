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

/// Fast `BLK`-frame read when `lag` is constant across all frames (`MIN_BLOCK_DELAY_LAG <= lag <= (cap - MIN_BLOCK_DELAY_LAG) as f64`).
#[inline(always)]
pub fn delay_read_block16_uniform(
    buf: &[f64],
    cap: usize,
    lag: f64,
    interp: u32,
    out: &mut [f64; crate::opt::BLK],
) {
    if cap == 0 || buf.len() <= cap {
        *out = [0.0; crate::opt::BLK];
        return;
    }
    if interp == 0 {
        let pos0 = wrap_idx(buf[0] as usize, cap);
        let x0 = math::rem_euclid_s((pos0 as f64) - lag, cap as f64);
        let i0 = wrap_idx(x0 as usize, cap);
        let frac = x0 - (i0 as f64);
        let ring = &buf[1..=cap];
        if i0 + crate::opt::BLK < cap {
            let fv = crate::simd::F64x4::splat(frac);
            unsafe {
                let rp = ring.as_ptr().add(i0);
                let op = out.as_mut_ptr();
                for k in 0..(crate::opt::BLK / 4) {
                    let off = k * 4;
                    let r0 = crate::simd::F64x4::load_ptr(rp.add(off));
                    let r1 = crate::simd::F64x4::load_ptr(rp.add(off + 1));
                    (r0 + (r1 - r0) * fv).store_ptr(op.add(off));
                }
            }
            return;
        }
        let mut idx = i0;
        for dst in out.iter_mut() {
            let j = if idx + 1 == cap { 0 } else { idx + 1 };
            let r0 = ring[idx];
            let r1 = ring[j];
            *dst = r0 + (r1 - r0) * frac;
            idx = j;
        }
        return;
    }
    let lags = [lag; crate::opt::BLK];
    delay_read_block16(buf, cap, &lags, interp, out);
}

/// Reads `BLK` consecutive frames from `buf` at virtual write positions `(pos0 + 0)..(pos0 + BLK - 1)`
/// without mutating `buf[0]`.
#[inline(always)]
pub fn delay_read_block16(
    buf: &[f64],
    cap: usize,
    lags: &[f64; crate::opt::BLK],
    interp: u32,
    out: &mut [f64; crate::opt::BLK],
) {
    if cap == 0 || buf.len() <= cap {
        *out = [0.0; crate::opt::BLK];
        return;
    }
    let mut pos = wrap_idx(buf[0] as usize, cap);
    if interp == 0 {
        let ring = &buf[1..=cap];
        let cap_f = cap as f64;
        for (dst, &lag) in out.iter_mut().zip(lags.iter()) {
            let x = math::rem_euclid_s((pos as f64) - lag, cap_f);
            let i = wrap_idx(x as usize, cap);
            let frac = x - (i as f64);
            let j = if i + 1 == cap { 0 } else { i + 1 };
            *dst = unsafe {
                let r0 = *ring.get_unchecked(i);
                let r1 = *ring.get_unchecked(j);
                r0 + (r1 - r0) * frac
            };
            pos += 1;
            if pos == cap {
                pos = 0;
            }
        }
        return;
    }
    for (dst, &lag) in out.iter_mut().zip(lags.iter()) {
        *dst = delay_read_at_cursor(buf, cap, pos, lag, interp);
        pos += 1;
        if pos == cap {
            pos = 0;
        }
    }
}

/// Writes `BLK` consecutive frames into `buf` starting at `buf[0]` and advances `buf[0]` by `BLK`.
#[inline(always)]
pub fn delay_write_block16(buf: &mut [f64], cap: usize, src: &[f64; crate::opt::BLK]) {
    if cap == 0 || buf.len() <= cap {
        return;
    }
    let mut pos = wrap_idx(buf[0] as usize, cap);
    if pos + crate::opt::BLK < cap {
        buf[1 + pos..1 + pos + crate::opt::BLK].copy_from_slice(src);
        pos += crate::opt::BLK;
    } else {
        for &val in src {
            buf[1 + pos] = val;
            pos += 1;
            if pos == cap {
                pos = 0;
            }
        }
    }
    buf[0] = pos as f64;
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
        st[23] = f64::NAN;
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

#[inline(always)]
#[allow(clippy::too_many_arguments, clippy::needless_range_loop)]
fn step_fdn8_core_once(
    st: &mut [f64],
    layout: &Fdn8Layout,
    mut a: f64,
    mut b: f64,
    damp: f64,
    width: f64,
    diff_at: &mut [usize; 4],
    line_at: &mut [usize; 8],
    lows: &mut [f64; 8],
    gains: &[f64; 8],
) -> (f64, f64) {
    let mut cursor = 32 + layout.pre_len * 2;
    for i in 0..4 {
        let dlen = layout.diff_lens[i];
        let at = diff_at[i];
        let x = if (i & 1) != 0 { b } else { a };
        let slot_v = unsafe { *st.get_unchecked(cursor + at) };
        let y = slot_v - 0.62 * x;
        unsafe { *st.get_unchecked_mut(cursor + at) = x + 0.62 * y };
        diff_at[i] = if at + 1 == dlen { 0 } else { at + 1 };
        if (i & 1) != 0 {
            b = y;
        } else {
            a = y;
        }
        cursor += dlen;
    }

    let lines_base = cursor;
    let mut total = 0.0;
    let mut wl = 0.0;
    let mut wr = 0.0;
    for i in 0..8 {
        let llen = layout.line_lens[i];
        let at = line_at[i];
        let v = unsafe { *st.get_unchecked(cursor + at) };
        let low = lows[i] + damp * (v - lows[i]);
        lows[i] = low;
        total += low;
        wl += if (i & 2) != 0 { v } else { -v };
        wr += if (i & 4) != 0 { v } else { -v };
        cursor += llen;
    }

    let fb_bias = 0.25 * total;
    cursor = lines_base;
    for i in 0..8 {
        let llen = layout.line_lens[i];
        let at = line_at[i];
        let feed = if (i & 1) != 0 { b } else { a };
        unsafe {
            *st.get_unchecked_mut(cursor + at) = feed * 0.5 + gains[i] * (lows[i] - fb_bias);
        }
        line_at[i] = if at + 1 == llen { 0 } else { at + 1 };
        cursor += llen;
    }

    let mid = (wl + wr) * 0.25;
    let side = (wl - wr) * 0.25 * width;
    (mid + side, mid - side)
}

#[allow(clippy::too_many_arguments, clippy::needless_range_loop)]
pub fn step_fdn8_block16(
    st: &mut [f64],
    sr: f64,
    layout: &Fdn8Layout,
    ls: &[f64; crate::opt::BLK],
    rs: &[f64; crate::opt::BLK],
    ps: &[f64; crate::opt::BLK],
    ds: &[f64; crate::opt::BLK],
    as_arr: &[f64; crate::opt::BLK],
    ws: &[f64; crate::opt::BLK],
    ol: &mut [f64; crate::opt::BLK],
    or_arr: &mut [f64; crate::opt::BLK],
) {
    if st.len() < layout.total_f64 {
        *ol = [0.0; crate::opt::BLK];
        *or_arr = [0.0; crate::opt::BLK];
        return;
    }
    if st[0] == 0.0 {
        st[0] = 1.0;
        st[2] = (ps[0] * sr) * 0.001;
        st[23] = f64::NAN;
    }
    let pre_len = layout.pre_len;
    let pre_l_off = 32;
    let pre_r_off = pre_l_off + pre_len;
    let mut pre_pos = wrap_idx(st[1] as usize, pre_len);
    let mut pre_lag = st[2];
    let mut diff_at = [0_usize; 4];
    for i in 0..4 {
        diff_at[i] = wrap_idx(st[3 + i] as usize, layout.diff_lens[i]);
    }
    let mut line_at = [0_usize; 8];
    let mut lows = [0.0_f64; 8];
    for i in 0..8 {
        line_at[i] = wrap_idx(st[7 + i] as usize, layout.line_lens[i]);
        lows[i] = st[15 + i];
    }
    update_fdn8_decay_gains(st, sr, layout, ds[0]);
    let mut gains = [0.0_f64; 8];
    gains.copy_from_slice(&st[24..32]);

    let sr_ms = sr * 0.001;
    for f in 0..crate::opt::BLK {
        if (st[23] - ds[f]).abs() > 1e-12 {
            update_fdn8_decay_gains(st, sr, layout, ds[f]);
            gains.copy_from_slice(&st[24..32]);
        }
        st[pre_l_off + pre_pos] = ls[f];
        st[pre_r_off + pre_pos] = rs[f];
        pre_lag += 0.002 * (ps[f] * sr_ms - pre_lag);
        let a = read_linear_raw(&st[pre_l_off..pre_r_off], pre_pos, pre_lag);
        let b = read_linear_raw(&st[pre_r_off..pre_r_off + pre_len], pre_pos, pre_lag);
        pre_pos = if pre_pos + 1 == pre_len {
            0
        } else {
            pre_pos + 1
        };
        let (wl, wr) = step_fdn8_core_once(
            st,
            layout,
            a,
            b,
            as_arr[f],
            ws[f],
            &mut diff_at,
            &mut line_at,
            &mut lows,
            &gains,
        );
        ol[f] = wl;
        or_arr[f] = wr;
    }

    st[1] = pre_pos as f64;
    st[2] = pre_lag;
    for i in 0..4 {
        st[3 + i] = diff_at[i] as f64;
    }
    for i in 0..8 {
        st[7 + i] = line_at[i] as f64;
        st[15 + i] = lows[i];
    }
}
