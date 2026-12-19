//! Closed-form native 16-sample recurrence micro-kernels and compile-time `RecOp`
//! copy-propagation / multi-way `Select` fusion for the domain-agnostic DSP hyperkernel.

use crate::fast_rec::{F64x4, RecOp, load4};
use crate::opt::BLK;
use crate::rec_kernels_ext::{ExtRecKernel, exec_ext_kernel, try_detect_ext_kernel};
use crate::simd::Mask4;
use crate::vm::{BinaryKind, CmpKind, DecodedOp, StateSlot};
use alloc::boxed::Box;
use alloc::vec;
use alloc::vec::Vec;

#[inline(always)]
pub(crate) unsafe fn is_uniform16(p: *const f64) -> bool {
    unsafe {
        let v0 = *p;
        if v0 != *p.add(1) {
            return false;
        }
        let u = F64x4::splat(v0);
        for c in 0..(BLK / 4) {
            if !load4(p, c * 4).eq_mask(u).all_true() {
                return false;
            }
        }
        true
    }
}

#[inline(always)]
pub(crate) unsafe fn is_zero16(p: *const f64) -> bool {
    unsafe {
        let z = F64x4::zero();
        for c in 0..(BLK / 4) {
            if !load4(p, c * 4).eq_mask(z).all_true() {
                return false;
            }
        }
        true
    }
}

#[inline(always)]
unsafe fn is_nonneg16(p: *const f64) -> bool {
    unsafe {
        let z = F64x4::zero();
        for c in 0..(BLK / 4) {
            if !load4(p, c * 4).ge_mask(z).all_true() {
                return false;
            }
        }
        true
    }
}

#[inline(always)]
fn cmp_mask4(cmp: CmpKind, l: F64x4, r: F64x4) -> Mask4 {
    match cmp {
        CmpKind::Eq => l.eq_mask(r),
        CmpKind::Ne => l.ne_mask(r),
        CmpKind::Lt => l.lt_mask(r),
        CmpKind::Le => l.le_mask(r),
        CmpKind::Gt => l.gt_mask(r),
        CmpKind::Ge => l.ge_mask(r),
    }
}

#[inline(always)]
fn eval_cmp_s1(cmp: CmpKind, l: f64, r: f64) -> bool {
    match cmp {
        CmpKind::Eq => l == r,
        CmpKind::Ne => l != r,
        CmpKind::Lt => l < r,
        CmpKind::Le => l <= r,
        CmpKind::Gt => l > r,
        CmpKind::Ge => l >= r,
    }
}

#[inline(always)]
pub(crate) fn read_scalar_state(
    states: &[StateSlot],
    poly: bool,
    slot: u16,
    offset: u16,
    active_lane: usize,
) -> f64 {
    let st = &states[slot as usize];
    let idx = if poly {
        active_lane * (st.group_stride >> 2) + (offset as usize)
    } else {
        offset as usize
    };
    st.data[idx]
}

#[inline(always)]
pub(crate) fn write_scalar_state(
    states: &mut [StateSlot],
    poly: bool,
    slot: u16,
    offset: u16,
    active_lane: usize,
    val: f64,
) {
    let st = &mut states[slot as usize];
    let idx = if poly {
        active_lane * (st.group_stride >> 2) + (offset as usize)
    } else {
        offset as usize
    };
    st.data[idx] = val;
}

#[derive(Clone, Copy, Debug)]
pub enum FastRecKernel {
    /// 1-sample delay: `r_st = state; state = r_in`
    Delay1 {
        poly: bool,
        slot: u16,
        offset: u16,
        r_in: u16,
        r_st: u16,
        st_live: bool,
    },
    /// Sample-and-hold / conditional state latch (`len == 3..4`):
    /// `r_st = state; r_out = select(cmp(lhs, rhs), t, f); state = r_out`
    LatchSelect {
        poly: bool,
        slot: u16,
        offset: u16,
        cmp: CmpKind,
        lhs: u16,
        rhs: u16,
        val_reg: u16,
        update_on_true: bool,
        lhs_is_st: bool,
        rhs_is_st: bool,
        r_st1: u16,
        r_st2: u16,
        r_out: u16,
        st1_live: bool,
        st2_live: bool,
        out_live: bool,
    },
    /// Envelope/meter peak decay:
    /// `r_st = state; r_mul = r_st * decay; r_max = max(x, r_mul); state = r_max`
    PeakDecay {
        poly: bool,
        slot: u16,
        offset: u16,
        r_decay: u16,
        r_in: u16,
        max_lhs_is_in: bool,
        r_st: u16,
        r_mul: u16,
        r_max: u16,
        st_live: bool,
        mul_live: bool,
        max_live: bool,
    },
    /// Phase accumulator (`len == 4`):
    /// `st = state; sum = st + inc; nxt = sum.rem_euclid(wrap); state = nxt`
    PhasorWrap {
        poly: bool,
        slot: u16,
        offset: u16,
        r_inc: u16,
        r_wrap: u16,
        r_st: u16,
        r_add: u16,
        r_rem: u16,
        st_live: bool,
        add_live: bool,
        rem_live: bool,
    },
    /// Linear slew limiter (`len == 7`):
    /// `st = state; up = min(hi, st + up_step); dn = max(lo, st - dn_step); out = select(cmp_l > cmp_r, up, dn); state = out`
    LinearSlew {
        poly: bool,
        slot: u16,
        offset: u16,
        r_up_step: u16,
        r_dn_step: u16,
        r_hi: u16,
        r_lo: u16,
        r_cmp_l: u16,
        r_cmp_r: u16,
        cmp_r_is_st: bool,
        min_lhs_is_hi: bool,
        max_lhs_is_lo: bool,
        r_st: u16,
        r_add: u16,
        r_min: u16,
        r_sub: u16,
        r_max: u16,
        r_out: u16,
        inter_live: bool,
        st_live: bool,
        out_live: bool,
    },
    Ext(ExtRecKernel),
}

fn u16_fit(x: usize) -> Option<u16> {
    u16::try_from(x).ok()
}

fn decode_state_rw(op: DecodedOp) -> Option<(bool, bool, usize, usize, usize)> {
    match op {
        DecodedOp::StateReadV4 { slot, offset, dst } => Some((true, false, slot, offset, dst)),
        DecodedOp::StateReadS1 { slot, offset, dst } => Some((false, false, slot, offset, dst)),
        DecodedOp::StateWriteV4 { slot, offset, src } => Some((true, true, slot, offset, src)),
        DecodedOp::StateWriteS1 { slot, offset, src } => Some((false, true, slot, offset, src)),
        _ => None,
    }
}

fn try_detect_delay1(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<FastRecKernel> {
    if slice.len() != 2 {
        return None;
    }
    let (p0, false, slot, offset, dst) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (p1, true, s2, o2, src) = decode_state_rw(slice[1])? else {
        return None;
    };
    if p0 != p1 || slot != s2 || offset != o2 {
        return None;
    }
    let st_live = if p0 { live_v4[dst] } else { live_s1[dst] };
    Some(FastRecKernel::Delay1 {
        poly: p0,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        r_in: u16_fit(src)?,
        r_st: u16_fit(dst)?,
        st_live,
    })
}

fn try_detect_latch_select(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<FastRecKernel> {
    if slice.len() != 3 && slice.len() != 4 {
        return None;
    }
    let (poly, false, slot, offset, r_st1) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (p_end, true, s_end, o_end, r_w) = decode_state_rw(*slice.last()?)? else {
        return None;
    };
    if poly != p_end || slot != s_end || offset != o_end {
        return None;
    }
    let (r_st2, sel_op) = if slice.len() == 4 {
        let (p1, false, s1, o1, d1) = decode_state_rw(slice[1])? else {
            return None;
        };
        if p1 != poly || s1 != slot || o1 != offset {
            return None;
        }
        (d1, slice[2])
    } else {
        (r_st1, slice[1])
    };
    let (cmp, lhs, rhs, t, f, r_out) = match (poly, sel_op) {
        (
            true,
            DecodedOp::SelectV4 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            },
        )
        | (
            false,
            DecodedOp::SelectS1 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            },
        ) => (cmp, lhs, rhs, t, f, dst),
        _ => return None,
    };
    let t_is_st = t == r_st1 || t == r_st2;
    let f_is_st = f == r_st1 || f == r_st2;
    if r_w != r_out || t_is_st == f_is_st {
        return None;
    }
    let (update_on_true, val_reg) = if f_is_st { (true, t) } else { (false, f) };
    if val_reg == r_st1 || val_reg == r_st2 {
        return None;
    }
    let live = if poly { live_v4 } else { live_s1 };
    Some(FastRecKernel::LatchSelect {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        cmp,
        lhs: u16_fit(lhs)?,
        rhs: u16_fit(rhs)?,
        val_reg: u16_fit(val_reg)?,
        update_on_true,
        lhs_is_st: lhs == r_st1 || lhs == r_st2,
        rhs_is_st: rhs == r_st1 || rhs == r_st2,
        r_st1: u16_fit(r_st1)?,
        r_st2: u16_fit(r_st2)?,
        r_out: u16_fit(r_out)?,
        st1_live: live[r_st1],
        st2_live: r_st2 != r_st1 && live[r_st2],
        out_live: live[r_out],
    })
}

fn decode_binary_same_domain(
    poly: bool,
    op: DecodedOp,
) -> Option<(BinaryKind, usize, usize, usize)> {
    match (poly, op) {
        (
            true,
            DecodedOp::BinaryV4 {
                kind,
                lhs,
                rhs,
                dst,
            },
        )
        | (
            false,
            DecodedOp::BinaryS1 {
                kind,
                lhs,
                rhs,
                dst,
            },
        ) => Some((kind, lhs, rhs, dst)),
        _ => None,
    }
}

fn try_detect_peak_decay(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<FastRecKernel> {
    if slice.len() != 4 {
        return None;
    }
    let (poly, false, slot, offset, r_st) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (p3, true, s3, o3, r_w) = decode_state_rw(slice[3])? else {
        return None;
    };
    if poly != p3 || slot != s3 || offset != o3 {
        return None;
    }
    let (BinaryKind::Mul, m_l, m_r, r_mul) = decode_binary_same_domain(poly, slice[1])? else {
        return None;
    };
    let r_decay = if m_l == r_st && m_r != r_st {
        m_r
    } else if m_r == r_st && m_l != r_st {
        m_l
    } else {
        return None;
    };
    let (BinaryKind::Max, x_l, x_r, r_max) = decode_binary_same_domain(poly, slice[2])? else {
        return None;
    };
    if r_w != r_max || r_mul == r_st {
        return None;
    }
    let (max_lhs_is_in, r_in) = if x_r == r_mul && x_l != r_mul && x_l != r_st {
        (true, x_l)
    } else if x_l == r_mul && x_r != r_mul && x_r != r_st {
        (false, x_r)
    } else {
        return None;
    };
    let live = if poly { live_v4 } else { live_s1 };
    Some(FastRecKernel::PeakDecay {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        r_decay: u16_fit(r_decay)?,
        r_in: u16_fit(r_in)?,
        max_lhs_is_in,
        r_st: u16_fit(r_st)?,
        r_mul: u16_fit(r_mul)?,
        r_max: u16_fit(r_max)?,
        st_live: live[r_st],
        mul_live: live[r_mul],
        max_live: live[r_max],
    })
}

fn try_detect_linear_slew(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<FastRecKernel> {
    if slice.len() != 7 {
        return None;
    }
    let (poly, false, slot, offset, r_st) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (p6, true, s6, o6, r_w) = decode_state_rw(slice[6])? else {
        return None;
    };
    if poly != p6 || slot != s6 || offset != o6 {
        return None;
    }
    let (BinaryKind::Add, a_l, a_r, r_add) = decode_binary_same_domain(poly, slice[1])? else {
        return None;
    };
    let r_up_step = if a_l == r_st && a_r != r_st {
        a_r
    } else if a_r == r_st && a_l != r_st {
        a_l
    } else {
        return None;
    };
    let (BinaryKind::Min, mn_l, mn_r, r_min) = decode_binary_same_domain(poly, slice[2])? else {
        return None;
    };
    let (min_lhs_is_hi, r_hi) = if mn_r == r_add && mn_l != r_add && mn_l != r_st {
        (true, mn_l)
    } else if mn_l == r_add && mn_r != r_add && mn_r != r_st {
        (false, mn_r)
    } else {
        return None;
    };
    let (BinaryKind::Sub, sb_l, sb_r, r_sub) = decode_binary_same_domain(poly, slice[3])? else {
        return None;
    };
    if sb_l != r_st || sb_r == r_st || sb_r == r_add || sb_r == r_min {
        return None;
    }
    let r_dn_step = sb_r;
    let (BinaryKind::Max, mx_l, mx_r, r_max) = decode_binary_same_domain(poly, slice[4])? else {
        return None;
    };
    let (max_lhs_is_lo, r_lo) = if mx_r == r_sub && mx_l != r_sub && mx_l != r_st {
        (true, mx_l)
    } else if mx_l == r_sub && mx_r != r_sub && mx_r != r_st {
        (false, mx_r)
    } else {
        return None;
    };
    let (CmpKind::Gt, c_l, c_r, t_reg, f_reg, r_out) = (match (poly, slice[5]) {
        (
            true,
            DecodedOp::SelectV4 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            },
        )
        | (
            false,
            DecodedOp::SelectS1 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            },
        ) => Some((cmp, lhs, rhs, t, f, dst)),
        _ => None,
    })?
    else {
        return None;
    };
    if r_w != r_out || t_reg != r_min || f_reg != r_max {
        return None;
    }
    let bad_inter = [r_add, r_min, r_sub, r_max];
    if bad_inter.contains(&c_l) || bad_inter.contains(&c_r) || c_l == r_st {
        return None;
    }
    if r_st == r_add || r_st == r_min || r_st == r_sub || r_st == r_max {
        return None;
    }
    let live = if poly { live_v4 } else { live_s1 };
    let inter_live = live[r_add] || live[r_min] || live[r_sub] || live[r_max];
    Some(FastRecKernel::LinearSlew {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        r_up_step: u16_fit(r_up_step)?,
        r_dn_step: u16_fit(r_dn_step)?,
        r_hi: u16_fit(r_hi)?,
        r_lo: u16_fit(r_lo)?,
        r_cmp_l: u16_fit(c_l)?,
        r_cmp_r: u16_fit(c_r)?,
        cmp_r_is_st: c_r == r_st,
        min_lhs_is_hi,
        max_lhs_is_lo,
        r_st: u16_fit(r_st)?,
        r_add: u16_fit(r_add)?,
        r_min: u16_fit(r_min)?,
        r_sub: u16_fit(r_sub)?,
        r_max: u16_fit(r_max)?,
        r_out: u16_fit(r_out)?,
        inter_live,
        st_live: live[r_st],
        out_live: live[r_out],
    })
}

fn try_detect_phasor_wrap(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<FastRecKernel> {
    if slice.len() != 4 {
        return None;
    }
    let (poly, false, slot, offset, r_st) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (p3, true, s3, o3, r_w) = decode_state_rw(slice[3])? else {
        return None;
    };
    if poly != p3 || slot != s3 || offset != o3 {
        return None;
    }
    let (BinaryKind::Add, a_l, a_r, r_add) = decode_binary_same_domain(poly, slice[1])? else {
        return None;
    };
    let r_inc = if a_l == r_st && a_r != r_st {
        a_r
    } else if a_r == r_st && a_l != r_st {
        a_l
    } else {
        return None;
    };
    let (BinaryKind::RemEuclid, rm_l, rm_r, r_rem) = decode_binary_same_domain(poly, slice[2])?
    else {
        return None;
    };
    if rm_l != r_add || rm_r == r_add || rm_r == r_st || r_w != r_rem || r_add == r_st {
        return None;
    }
    let live = if poly { live_v4 } else { live_s1 };
    Some(FastRecKernel::PhasorWrap {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        r_inc: u16_fit(r_inc)?,
        r_wrap: u16_fit(rm_r)?,
        r_st: u16_fit(r_st)?,
        r_add: u16_fit(r_add)?,
        r_rem: u16_fit(r_rem)?,
        st_live: live[r_st],
        add_live: live[r_add],
        rem_live: live[r_rem],
    })
}

pub fn try_detect_fast_kernel(
    slice: &[DecodedOp],
    indexed_slots: &[usize],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<FastRecKernel> {
    let (_, _, slot, _, _) = decode_state_rw(*slice.first()?)?;
    if indexed_slots.contains(&slot) {
        return None;
    }
    try_detect_delay1(slice, live_s1, live_v4)
        .or_else(|| try_detect_latch_select(slice, live_s1, live_v4))
        .or_else(|| try_detect_peak_decay(slice, live_s1, live_v4))
        .or_else(|| try_detect_phasor_wrap(slice, live_s1, live_v4))
        .or_else(|| try_detect_linear_slew(slice, live_s1, live_v4))
        .or_else(|| try_detect_ext_kernel(slice, live_s1, live_v4).map(FastRecKernel::Ext))
}

fn exec_latch_select_kernel(
    kernel: &FastRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) {
    let &FastRecKernel::LatchSelect {
        poly,
        slot,
        offset,
        cmp,
        lhs,
        rhs,
        val_reg,
        update_on_true,
        lhs_is_st,
        rhs_is_st,
        r_st1,
        r_st2,
        r_out,
        st1_live,
        st2_live,
        out_live,
    } = kernel
    else {
        return;
    };
    if poly && poly_sleeping {
        return;
    }
    let blk = if poly { v4_blk } else { s1_blk };
    let mut st = read_scalar_state(states, poly, slot, offset, active_lane);
    let write_st1 = full_commit || st1_live;
    let write_st2 = (full_commit && r_st2 != r_st1) || st2_live;
    let write_out = full_commit || out_live;

    if !lhs_is_st && !rhs_is_st {
        let lp = blk[lhs as usize].as_ptr();
        let rp = blk[rhs as usize].as_ptr();
        let any_fire = unsafe {
            let mut fired = false;
            for c in 0..(BLK / 4) {
                let off = c * 4;
                let m = cmp_mask4(cmp, load4(lp, off), load4(rp, off));
                let hit = if update_on_true {
                    m.any_true()
                } else {
                    !m.all_true()
                };
                if hit {
                    fired = true;
                    break;
                }
            }
            fired
        };
        if !any_fire {
            if write_st1 {
                blk[r_st1 as usize] = [st; BLK];
            }
            if write_st2 {
                blk[r_st2 as usize] = [st; BLK];
            }
            if write_out {
                blk[r_out as usize] = [st; BLK];
            }
            return;
        }
    }

    let l_arr = blk[lhs as usize];
    let r_arr = blk[rhs as usize];
    let v_arr = blk[val_reg as usize];
    let mut st_out = [0.0; BLK];
    let mut out_arr = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        st_out[f] = prev;
        let lv = if lhs_is_st { prev } else { l_arr[f] };
        let rv = if rhs_is_st { prev } else { r_arr[f] };
        let cond = eval_cmp_s1(cmp, lv, rv);
        let nxt = if cond == update_on_true {
            v_arr[f]
        } else {
            prev
        };
        st = nxt;
        out_arr[f] = nxt;
    }
    if write_st1 {
        blk[r_st1 as usize] = st_out;
    }
    if write_st2 {
        blk[r_st2 as usize] = st_out;
    }
    if write_out {
        blk[r_out as usize] = out_arr;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

#[inline(always)]
fn set_uni_out(blk: &mut [[f64; BLK]], uni: &mut [u8], live: bool, reg: u16, val: f64) {
    if live {
        let r = reg as usize;
        blk[r][0] = val;
        uni[r] = 1;
    }
}

#[allow(clippy::too_many_arguments)]
fn try_stationary_ext_kernel(
    ek: &ExtRecKernel,
    blk: &mut [[f64; BLK]],
    uni: &mut [u8],
    states: &[StateSlot],
    active_lane: usize,
) -> bool {
    match *ek {
        ExtRecKernel::OnePole {
            poly,
            slot,
            offset,
            has_guard,
            r_x,
            r_k,
            r_zero,
            r_st1,
            r_st2,
            r_out,
            inter_live,
            st1_live,
            st2_live,
            out_live,
            ..
        } => {
            if inter_live
                || uni[r_x as usize] == 0
                || uni[r_k as usize] == 0
                || (has_guard && uni[r_zero as usize] == 0)
            {
                return false;
            }
            let st = read_scalar_state(states, poly, slot, offset, active_lane);
            let x0 = blk[r_x as usize][0];
            let k0 = blk[r_k as usize][0];
            if st.is_nan()
                || st.to_bits() == (-0.0_f64).to_bits()
                || x0.to_bits() != st.to_bits()
                || !k0.is_finite()
            {
                return false;
            }
            set_uni_out(blk, uni, st1_live, r_st1, st);
            set_uni_out(blk, uni, st2_live, r_st2, st);
            set_uni_out(blk, uni, out_live, r_out, st);
            true
        }
        ExtRecKernel::PulseTimer {
            poly,
            slot,
            offset,
            trig_count,
            cmps,
            t_lhs,
            t_rhs,
            t_is_prev,
            r_one,
            r_zero,
            r_st0,
            r_sel,
            r_out,
            st0_live,
            sel_live,
            out_live,
            ..
        } => {
            if uni[r_zero as usize] == 0 || uni[r_one as usize] == 0 {
                return false;
            }
            let st = read_scalar_state(states, poly, slot, offset, active_lane);
            let one0 = blk[r_one as usize][0];
            if st.to_bits() != 0
                || blk[r_zero as usize][0].to_bits() != 0
                || one0.is_nan()
                || one0 <= 0.0
            {
                return false;
            }
            let mut fired = false;
            for j in 0..(trig_count as usize) {
                let lj = t_lhs[j] as usize;
                let rj = t_rhs[j] as usize;
                if uni[lj] == 0 || uni[rj] == 0 {
                    return false;
                }
                let cond = eval_cmp_s1(cmps[j], blk[lj][0], blk[rj][0]);
                fired = if t_is_prev[j] {
                    fired && cond
                } else {
                    fired || cond
                };
            }
            if fired {
                return false;
            }
            set_uni_out(blk, uni, st0_live, r_st0, 0.0);
            set_uni_out(blk, uni, sel_live, r_sel, 0.0);
            set_uni_out(blk, uni, out_live, r_out, 0.0);
            true
        }
        _ => false,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn try_stationary_fast_kernel(
    kernel: &FastRecKernel,
    s1_blk: &mut [[f64; BLK]],
    s1_uni: &mut [u8],
    v4_blk: &mut [[f64; BLK]],
    v4_uni: &mut [u8],
    states: &[StateSlot],
    active_lane: usize,
) -> bool {
    match kernel {
        &FastRecKernel::Delay1 {
            poly,
            slot,
            offset,
            r_in,
            r_st,
            st_live,
        } => {
            let (blk, uni) = if poly {
                (v4_blk, v4_uni)
            } else {
                (s1_blk, s1_uni)
            };
            if uni[r_in as usize] == 0 {
                return false;
            }
            let st0 = read_scalar_state(states, poly, slot, offset, active_lane);
            if blk[r_in as usize][0].to_bits() != st0.to_bits() {
                return false;
            }
            set_uni_out(blk, uni, st_live, r_st, st0);
            true
        }
        &FastRecKernel::LatchSelect {
            poly,
            slot,
            offset,
            cmp,
            lhs,
            rhs,
            val_reg,
            update_on_true,
            lhs_is_st,
            rhs_is_st,
            r_st1,
            r_st2,
            r_out,
            st1_live,
            st2_live,
            out_live,
        } => {
            let (blk, uni) = if poly {
                (v4_blk, v4_uni)
            } else {
                (s1_blk, s1_uni)
            };
            let st = read_scalar_state(states, poly, slot, offset, active_lane);
            let lv = if lhs_is_st {
                st
            } else if uni[lhs as usize] != 0 {
                blk[lhs as usize][0]
            } else {
                return false;
            };
            let rv = if rhs_is_st {
                st
            } else if uni[rhs as usize] != 0 {
                blk[rhs as usize][0]
            } else {
                return false;
            };
            let fires = eval_cmp_s1(cmp, lv, rv) == update_on_true;
            if fires
                && (uni[val_reg as usize] == 0
                    || blk[val_reg as usize][0].to_bits() != st.to_bits())
            {
                return false;
            }
            set_uni_out(blk, uni, st1_live, r_st1, st);
            set_uni_out(blk, uni, st2_live, r_st2, st);
            set_uni_out(blk, uni, out_live, r_out, st);
            true
        }
        &FastRecKernel::PeakDecay {
            poly,
            slot,
            offset,
            r_decay,
            r_in,
            r_st,
            r_mul,
            r_max,
            st_live,
            mul_live,
            max_live,
            ..
        } => {
            let (blk, uni) = if poly {
                (v4_blk, v4_uni)
            } else {
                (s1_blk, s1_uni)
            };
            if uni[r_in as usize] == 0 || uni[r_decay as usize] == 0 {
                return false;
            }
            let st = read_scalar_state(states, poly, slot, offset, active_lane);
            let dec0 = blk[r_decay as usize][0];
            if st.to_bits() != 0
                || blk[r_in as usize][0].to_bits() != 0
                || !dec0.is_finite()
                || dec0 < 0.0
            {
                return false;
            }
            set_uni_out(blk, uni, st_live, r_st, 0.0);
            set_uni_out(blk, uni, mul_live, r_mul, 0.0);
            set_uni_out(blk, uni, max_live, r_max, 0.0);
            true
        }
        &FastRecKernel::LinearSlew {
            poly,
            slot,
            offset,
            r_dn_step,
            r_hi,
            r_lo,
            r_cmp_l,
            cmp_r_is_st,
            r_st,
            r_out,
            inter_live,
            st_live,
            out_live,
            ..
        } => {
            let (blk, uni) = if poly {
                (v4_blk, v4_uni)
            } else {
                (s1_blk, s1_uni)
            };
            if inter_live
                || r_hi != r_lo
                || r_hi != r_cmp_l
                || !cmp_r_is_st
                || uni[r_hi as usize] == 0
                || uni[r_dn_step as usize] == 0
            {
                return false;
            }
            let st = read_scalar_state(states, poly, slot, offset, active_lane);
            let dn0 = blk[r_dn_step as usize][0];
            if st.is_nan()
                || st.to_bits() == (-0.0_f64).to_bits()
                || blk[r_hi as usize][0].to_bits() != st.to_bits()
                || dn0.is_nan()
                || dn0 < 0.0
            {
                return false;
            }
            set_uni_out(blk, uni, st_live, r_st, st);
            set_uni_out(blk, uni, out_live, r_out, st);
            true
        }
        FastRecKernel::Ext(ek) => {
            let poly = matches!(
                ek,
                ExtRecKernel::OnePole { poly: true, .. }
                    | ExtRecKernel::PulseTimer { poly: true, .. }
                    | ExtRecKernel::WrapAccum5 { poly: true, .. }
                    | ExtRecKernel::GatedAccum5 { poly: true, .. }
            );
            let (blk, uni) = if poly {
                (v4_blk, v4_uni)
            } else {
                (s1_blk, s1_uni)
            };
            try_stationary_ext_kernel(ek, blk, uni, states, active_lane)
        }
        FastRecKernel::PhasorWrap { .. } => false,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn exec_fast_kernel(
    kernel: &FastRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) -> bool {
    match kernel {
        &FastRecKernel::Delay1 {
            poly,
            slot,
            offset,
            r_in,
            r_st,
            st_live,
        } => {
            if poly && poly_sleeping {
                return true;
            }
            let blk = if poly { v4_blk } else { s1_blk };
            let st0 = read_scalar_state(states, poly, slot, offset, active_lane);
            let inp = blk[r_in as usize];
            if full_commit || st_live {
                let dst = &mut blk[r_st as usize];
                dst[0] = st0;
                dst[1..BLK].copy_from_slice(&inp[0..BLK - 1]);
            }
            write_scalar_state(states, poly, slot, offset, active_lane, inp[BLK - 1]);
            true
        }
        FastRecKernel::LatchSelect { .. } => {
            exec_latch_select_kernel(
                kernel,
                s1_blk,
                v4_blk,
                states,
                active_lane,
                poly_sleeping,
                full_commit,
            );
            true
        }
        &FastRecKernel::PeakDecay {
            poly,
            slot,
            offset,
            r_decay,
            r_in,
            max_lhs_is_in,
            r_st,
            r_mul,
            r_max,
            st_live,
            mul_live,
            max_live,
        } => {
            if !(poly && poly_sleeping) {
                let blk = if poly { v4_blk } else { s1_blk };
                exec_peak_decay_blk(
                    blk,
                    states,
                    poly,
                    slot,
                    offset,
                    r_decay,
                    r_in,
                    max_lhs_is_in,
                    r_st,
                    r_mul,
                    r_max,
                    st_live,
                    mul_live,
                    max_live,
                    active_lane,
                    full_commit,
                );
            }
            true
        }
        FastRecKernel::PhasorWrap { .. } => {
            exec_phasor_wrap_kernel(
                kernel,
                s1_blk,
                v4_blk,
                states,
                active_lane,
                poly_sleeping,
                full_commit,
            );
            true
        }
        FastRecKernel::LinearSlew { .. } => {
            exec_linear_slew_kernel(
                kernel,
                s1_blk,
                v4_blk,
                states,
                active_lane,
                poly_sleeping,
                full_commit,
            );
            true
        }
        FastRecKernel::Ext(ek) => exec_ext_kernel(
            ek,
            s1_blk,
            v4_blk,
            states,
            active_lane,
            poly_sleeping,
            full_commit,
        ),
    }
}

#[allow(clippy::too_many_arguments)]
fn exec_peak_decay_blk(
    blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    poly: bool,
    slot: u16,
    offset: u16,
    r_decay: u16,
    r_in: u16,
    max_lhs_is_in: bool,
    r_st: u16,
    r_mul: u16,
    r_max: u16,
    st_live: bool,
    mul_live: bool,
    max_live: bool,
    active_lane: usize,
    full_commit: bool,
) {
    let mut st = read_scalar_state(states, poly, slot, offset, active_lane);
    if st == 0.0 && unsafe { is_zero16(blk[r_in as usize].as_ptr()) } {
        if full_commit || st_live {
            blk[r_st as usize] = [0.0; BLK];
        }
        if full_commit || mul_live {
            blk[r_mul as usize] = [0.0; BLK];
        }
        if full_commit || max_live {
            blk[r_max as usize] = [0.0; BLK];
        }
        return;
    }
    let dec_arr = blk[r_decay as usize];
    let in_arr = blk[r_in as usize];
    let mut st_arr = [0.0; BLK];
    let mut mul_arr = [0.0; BLK];
    let mut max_arr = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        let m = prev * dec_arr[f];
        let x = in_arr[f];
        let nxt = if max_lhs_is_in {
            if x > m { x } else { m }
        } else if m > x {
            m
        } else {
            x
        };
        st = nxt;
        st_arr[f] = prev;
        mul_arr[f] = m;
        max_arr[f] = nxt;
    }
    if full_commit || st_live {
        blk[r_st as usize] = st_arr;
    }
    if full_commit || mul_live {
        blk[r_mul as usize] = mul_arr;
    }
    if full_commit || max_live {
        blk[r_max as usize] = max_arr;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

#[allow(clippy::too_many_arguments)]
fn exec_phasor_wrap_kernel(
    kernel: &FastRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) {
    let &FastRecKernel::PhasorWrap {
        poly,
        slot,
        offset,
        r_inc,
        r_wrap,
        r_st,
        r_add,
        r_rem,
        st_live,
        add_live,
        rem_live,
    } = kernel
    else {
        return;
    };
    if poly && poly_sleeping {
        return;
    }
    let blk = if poly { v4_blk } else { s1_blk };
    let mut st = read_scalar_state(states, poly, slot, offset, active_lane);
    let inc_a = blk[r_inc as usize];
    let wrp_a = blk[r_wrap as usize];
    let mut st_a = [0.0; BLK];
    let mut add_a = [0.0; BLK];
    let mut rem_a = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        let sum = prev + inc_a[f];
        let w = wrp_a[f];
        let nxt = if w > 0.0 && sum >= 0.0 && sum < w {
            sum
        } else if w > 0.0 && sum >= w && sum < w + w {
            sum - w
        } else {
            crate::math::rem_euclid_s(sum, w)
        };
        st = nxt;
        st_a[f] = prev;
        add_a[f] = sum;
        rem_a[f] = nxt;
    }
    if full_commit || st_live {
        blk[r_st as usize] = st_a;
    }
    if full_commit || add_live {
        blk[r_add as usize] = add_a;
    }
    if full_commit || rem_live {
        blk[r_rem as usize] = rem_a;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

#[allow(clippy::too_many_arguments)]
fn exec_linear_slew_kernel(
    kernel: &FastRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) {
    let &FastRecKernel::LinearSlew {
        poly,
        slot,
        offset,
        r_up_step,
        r_dn_step,
        r_hi,
        r_lo,
        r_cmp_l,
        r_cmp_r,
        cmp_r_is_st,
        min_lhs_is_hi,
        max_lhs_is_lo,
        r_st,
        r_add,
        r_min,
        r_sub,
        r_max,
        r_out,
        inter_live,
        st_live,
        out_live,
    } = kernel
    else {
        return;
    };
    if poly && poly_sleeping {
        return;
    }
    let blk = if poly { v4_blk } else { s1_blk };
    let mut st = read_scalar_state(states, poly, slot, offset, active_lane);
    if !full_commit
        && !inter_live
        && !st.is_nan()
        && r_hi == r_lo
        && r_hi == r_cmp_l
        && cmp_r_is_st
        && blk[r_hi as usize][0] == st
        && unsafe {
            is_uniform16(blk[r_hi as usize].as_ptr())
                && is_nonneg16(blk[r_dn_step as usize].as_ptr())
        }
    {
        if st_live {
            blk[r_st as usize] = [st; BLK];
        }
        if out_live {
            blk[r_out as usize] = [st; BLK];
        }
        return;
    }
    let up_s = blk[r_up_step as usize];
    let dn_s = blk[r_dn_step as usize];
    let hi_a = blk[r_hi as usize];
    let lo_a = blk[r_lo as usize];
    let cl_a = blk[r_cmp_l as usize];
    let cr_a = blk[r_cmp_r as usize];
    let need_inter = full_commit || inter_live;
    let mut st_a = [0.0; BLK];
    let mut add_a = [0.0; BLK];
    let mut min_a = [0.0; BLK];
    let mut sub_a = [0.0; BLK];
    let mut max_a = [0.0; BLK];
    let mut out_a = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        let ad = prev + up_s[f];
        let hi = hi_a[f];
        let mn = if min_lhs_is_hi {
            if hi < ad { hi } else { ad }
        } else if ad < hi {
            ad
        } else {
            hi
        };
        let sb = prev - dn_s[f];
        let lo = lo_a[f];
        let mx = if max_lhs_is_lo {
            if lo > sb { lo } else { sb }
        } else if sb > lo {
            sb
        } else {
            lo
        };
        let cr = if cmp_r_is_st { prev } else { cr_a[f] };
        let nxt = if cl_a[f] > cr { mn } else { mx };
        st = nxt;
        st_a[f] = prev;
        out_a[f] = nxt;
        if need_inter {
            add_a[f] = ad;
            min_a[f] = mn;
            sub_a[f] = sb;
            max_a[f] = mx;
        }
    }
    if full_commit || st_live {
        blk[r_st as usize] = st_a;
    }
    if need_inter {
        blk[r_add as usize] = add_a;
        blk[r_min as usize] = min_a;
        blk[r_sub as usize] = sub_a;
        blk[r_max as usize] = max_a;
    }
    if full_commit || out_live {
        blk[r_out as usize] = out_a;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

fn rec_op_dst(op: RecOp) -> Option<u16> {
    match op {
        RecOp::Const { dst, .. }
        | RecOp::Move { dst, .. }
        | RecOp::Neg { dst, .. }
        | RecOp::Abs { dst, .. }
        | RecOp::UnaryMath { dst, .. }
        | RecOp::Add { dst, .. }
        | RecOp::Sub { dst, .. }
        | RecOp::Mul { dst, .. }
        | RecOp::Div { dst, .. }
        | RecOp::Min { dst, .. }
        | RecOp::Max { dst, .. }
        | RecOp::RemEuclid { dst, .. }
        | RecOp::Pow { dst, .. }
        | RecOp::Fma { dst, .. }
        | RecOp::Clamp { dst, .. }
        | RecOp::Lerp { dst, .. }
        | RecOp::CmpGt01 { dst, .. }
        | RecOp::CmpLt01 { dst, .. }
        | RecOp::SelectEq { dst, .. }
        | RecOp::SelectNe { dst, .. }
        | RecOp::SelectLt { dst, .. }
        | RecOp::SelectLe { dst, .. }
        | RecOp::SelectGt { dst, .. }
        | RecOp::SelectGe { dst, .. }
        | RecOp::LoadRawStateS1 { dst, .. }
        | RecOp::StateIdxRead { dst, .. }
        | RecOp::Noise { dst, .. }
        | RecOp::TableLerp { dst, .. }
        | RecOp::PiecewiseCurve { dst, .. } => Some(dst),
        _ => None,
    }
}

fn remap_rec_op_reads(op: RecOp, alias: &[u16]) -> RecOp {
    let m = |r: u16| alias[r as usize];
    match op {
        RecOp::Move { src, dst } => RecOp::Move { src: m(src), dst },
        RecOp::Neg { src, dst } => RecOp::Neg { src: m(src), dst },
        RecOp::Abs { src, dst } => RecOp::Abs { src: m(src), dst },
        RecOp::UnaryMath { kind, src, dst } => RecOp::UnaryMath {
            kind,
            src: m(src),
            dst,
        },
        RecOp::Add { lhs, rhs, dst } => RecOp::Add {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::Sub { lhs, rhs, dst } => RecOp::Sub {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::Mul { lhs, rhs, dst } => RecOp::Mul {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::Div { lhs, rhs, dst } => RecOp::Div {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::Min { lhs, rhs, dst } => RecOp::Min {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::Max { lhs, rhs, dst } => RecOp::Max {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::RemEuclid { lhs, rhs, dst } => RecOp::RemEuclid {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::Pow { lhs, rhs, dst } => RecOp::Pow {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::Fma { a, b, c, dst } => RecOp::Fma {
            a: m(a),
            b: m(b),
            c: m(c),
            dst,
        },
        RecOp::Clamp { a, b, c, dst } => RecOp::Clamp {
            a: m(a),
            b: m(b),
            c: m(c),
            dst,
        },
        RecOp::Lerp { a, b, c, dst } => RecOp::Lerp {
            a: m(a),
            b: m(b),
            c: m(c),
            dst,
        },
        RecOp::CmpGt01 { lhs, rhs, dst } => RecOp::CmpGt01 {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::CmpLt01 { lhs, rhs, dst } => RecOp::CmpLt01 {
            lhs: m(lhs),
            rhs: m(rhs),
            dst,
        },
        RecOp::SelectEq {
            lhs,
            rhs,
            t,
            f,
            dst,
        } => RecOp::SelectEq {
            lhs: m(lhs),
            rhs: m(rhs),
            t: m(t),
            f: m(f),
            dst,
        },
        RecOp::SelectNe {
            lhs,
            rhs,
            t,
            f,
            dst,
        } => RecOp::SelectNe {
            lhs: m(lhs),
            rhs: m(rhs),
            t: m(t),
            f: m(f),
            dst,
        },
        RecOp::SelectLt {
            lhs,
            rhs,
            t,
            f,
            dst,
        } => RecOp::SelectLt {
            lhs: m(lhs),
            rhs: m(rhs),
            t: m(t),
            f: m(f),
            dst,
        },
        RecOp::SelectLe {
            lhs,
            rhs,
            t,
            f,
            dst,
        } => RecOp::SelectLe {
            lhs: m(lhs),
            rhs: m(rhs),
            t: m(t),
            f: m(f),
            dst,
        },
        RecOp::SelectGt {
            lhs,
            rhs,
            t,
            f,
            dst,
        } => RecOp::SelectGt {
            lhs: m(lhs),
            rhs: m(rhs),
            t: m(t),
            f: m(f),
            dst,
        },
        RecOp::SelectGe {
            lhs,
            rhs,
            t,
            f,
            dst,
        } => RecOp::SelectGe {
            lhs: m(lhs),
            rhs: m(rhs),
            t: m(t),
            f: m(f),
            dst,
        },
        RecOp::StoreRawStateS1 { slot, offset, src } => RecOp::StoreRawStateS1 {
            slot,
            offset,
            src: m(src),
        },
        RecOp::StateIdxRead {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => RecOp::StateIdxRead {
            slot,
            base,
            max_len,
            idx: m(idx),
            dst,
        },
        RecOp::StateIdxWrite {
            slot,
            base,
            max_len,
            idx,
            src,
        } => RecOp::StateIdxWrite {
            slot,
            base,
            max_len,
            idx: m(idx),
            src: m(src),
        },
        RecOp::TableLerp {
            slot,
            offset,
            len,
            pos,
            dst,
        } => RecOp::TableLerp {
            slot,
            offset,
            len,
            pos: m(pos),
            dst,
        },
        RecOp::PiecewiseCurve {
            slot,
            count,
            x,
            dst,
        } => RecOp::PiecewiseCurve {
            slot,
            count,
            x: m(x),
            dst,
        },
        RecOp::ChordArp {
            idx,
            oct,
            rep,
            inh,
            tick,
            rst,
            d_res,
            d_pit,
            d_vel,
        } => RecOp::ChordArp {
            idx,
            oct: m(oct),
            rep: m(rep),
            inh: m(inh),
            tick: m(tick),
            rst: m(rst),
            d_res,
            d_pit,
            d_vel,
        },
        RecOp::JumpIfLe { lhs, rhs, skip } => RecOp::JumpIfLe {
            lhs: m(lhs),
            rhs: m(rhs),
            skip,
        },
        other => other,
    }
}

fn collect_rec_op_reads(op: RecOp, f: &mut impl FnMut(u16)) {
    match op {
        RecOp::Move { src, .. }
        | RecOp::Neg { src, .. }
        | RecOp::Abs { src, .. }
        | RecOp::UnaryMath { src, .. }
        | RecOp::StoreRawStateS1 { src, .. } => f(src),
        RecOp::Add { lhs, rhs, .. }
        | RecOp::Sub { lhs, rhs, .. }
        | RecOp::Mul { lhs, rhs, .. }
        | RecOp::Div { lhs, rhs, .. }
        | RecOp::Min { lhs, rhs, .. }
        | RecOp::Max { lhs, rhs, .. }
        | RecOp::RemEuclid { lhs, rhs, .. }
        | RecOp::Pow { lhs, rhs, .. }
        | RecOp::CmpGt01 { lhs, rhs, .. }
        | RecOp::CmpLt01 { lhs, rhs, .. }
        | RecOp::JumpIfLe { lhs, rhs, .. } => {
            f(lhs);
            f(rhs);
        }
        RecOp::Fma { a, b, c, .. } | RecOp::Clamp { a, b, c, .. } | RecOp::Lerp { a, b, c, .. } => {
            f(a);
            f(b);
            f(c);
        }
        RecOp::SelectEq {
            lhs, rhs, t, f: fv, ..
        }
        | RecOp::SelectNe {
            lhs, rhs, t, f: fv, ..
        }
        | RecOp::SelectLt {
            lhs, rhs, t, f: fv, ..
        }
        | RecOp::SelectLe {
            lhs, rhs, t, f: fv, ..
        }
        | RecOp::SelectGt {
            lhs, rhs, t, f: fv, ..
        }
        | RecOp::SelectGe {
            lhs, rhs, t, f: fv, ..
        } => {
            f(lhs);
            f(rhs);
            f(t);
            f(fv);
        }
        RecOp::StateIdxRead { idx, .. } => f(idx),
        RecOp::StateIdxWrite { idx, src, .. } => {
            f(idx);
            f(src);
        }
        RecOp::TableLerp { pos, .. } => f(pos),
        RecOp::PiecewiseCurve { x, .. } => f(x),
        RecOp::ChordArp {
            oct,
            rep,
            inh,
            tick,
            rst,
            ..
        } => {
            for r in [oct, rep, inh, tick, rst] {
                f(r);
            }
        }
        _ => {}
    }
}

fn replace_rec_op_dst(op: RecOp, new_dst: u16) -> Option<RecOp> {
    Some(match op {
        RecOp::Const { val, .. } => RecOp::Const { dst: new_dst, val },
        RecOp::Move { src, .. } => RecOp::Move { src, dst: new_dst },
        RecOp::Neg { src, .. } => RecOp::Neg { src, dst: new_dst },
        RecOp::Abs { src, .. } => RecOp::Abs { src, dst: new_dst },
        RecOp::UnaryMath { kind, src, .. } => RecOp::UnaryMath {
            kind,
            src,
            dst: new_dst,
        },
        RecOp::Add { lhs, rhs, .. } => RecOp::Add {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::Sub { lhs, rhs, .. } => RecOp::Sub {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::Mul { lhs, rhs, .. } => RecOp::Mul {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::Div { lhs, rhs, .. } => RecOp::Div {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::Min { lhs, rhs, .. } => RecOp::Min {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::Max { lhs, rhs, .. } => RecOp::Max {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::RemEuclid { lhs, rhs, .. } => RecOp::RemEuclid {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::Pow { lhs, rhs, .. } => RecOp::Pow {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::Fma { a, b, c, .. } => RecOp::Fma {
            a,
            b,
            c,
            dst: new_dst,
        },
        RecOp::Clamp { a, b, c, .. } => RecOp::Clamp {
            a,
            b,
            c,
            dst: new_dst,
        },
        RecOp::Lerp { a, b, c, .. } => RecOp::Lerp {
            a,
            b,
            c,
            dst: new_dst,
        },
        RecOp::CmpGt01 { lhs, rhs, .. } => RecOp::CmpGt01 {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::CmpLt01 { lhs, rhs, .. } => RecOp::CmpLt01 {
            lhs,
            rhs,
            dst: new_dst,
        },
        RecOp::SelectEq { lhs, rhs, t, f, .. } => RecOp::SelectEq {
            lhs,
            rhs,
            t,
            f,
            dst: new_dst,
        },
        RecOp::SelectNe { lhs, rhs, t, f, .. } => RecOp::SelectNe {
            lhs,
            rhs,
            t,
            f,
            dst: new_dst,
        },
        RecOp::SelectLt { lhs, rhs, t, f, .. } => RecOp::SelectLt {
            lhs,
            rhs,
            t,
            f,
            dst: new_dst,
        },
        RecOp::SelectLe { lhs, rhs, t, f, .. } => RecOp::SelectLe {
            lhs,
            rhs,
            t,
            f,
            dst: new_dst,
        },
        RecOp::SelectGt { lhs, rhs, t, f, .. } => RecOp::SelectGt {
            lhs,
            rhs,
            t,
            f,
            dst: new_dst,
        },
        RecOp::SelectGe { lhs, rhs, t, f, .. } => RecOp::SelectGe {
            lhs,
            rhs,
            t,
            f,
            dst: new_dst,
        },
        _ => return None,
    })
}

/// Eliminates redundant `RecOp::Move { src, dst }` copies when `raw_jumps` is empty
/// (no jump branches inside the recurrence), including hoisted `StateRead` copies whose
/// source state is only overwritten after the last read of `dst`, and trailing hoisted
/// `StateWrite` copies whose single-use source was just produced by the preceding op.
pub fn propagate_rec_moves(
    raw_ops: &[RecOp],
    raw_jumps: &[(usize, usize)],
    num_locs: usize,
    hoisted_locs: &[u16],
    out_locs: &mut [u16],
) -> Vec<RecOp> {
    if !raw_jumps.is_empty() || num_locs == 0 {
        return raw_ops.to_vec();
    }
    let mut writes_at: Vec<Vec<usize>> = vec![Vec::new(); num_locs];
    let mut last_read = vec![0_usize; num_locs];
    let mut is_hoisted = vec![false; num_locs];
    let mut is_out = vec![false; num_locs];
    for &hl in hoisted_locs {
        if (hl as usize) < num_locs {
            is_hoisted[hl as usize] = true;
        }
    }
    for &ol in out_locs.iter() {
        if (ol as usize) < num_locs {
            is_out[ol as usize] = true;
        }
    }
    for (i, &op) in raw_ops.iter().enumerate() {
        collect_rec_op_reads(op, &mut |r| {
            if (r as usize) < num_locs {
                last_read[r as usize] = i;
            }
        });
        if let Some(d) = rec_op_dst(op) {
            writes_at[d as usize].push(i);
        } else if let RecOp::ChordArp {
            d_res,
            d_pit,
            d_vel,
            ..
        } = op
        {
            for d in [d_res, d_pit, d_vel] {
                writes_at[d as usize].push(i);
            }
        }
    }

    let mut alias: Vec<u16> = (0..num_locs as u16).collect();
    let mut out: Vec<RecOp> = Vec::with_capacity(raw_ops.len());
    for (i, &orig_op) in raw_ops.iter().enumerate() {
        let op = remap_rec_op_reads(orig_op, &alias);
        if let RecOp::Move { src, dst } = op {
            if src == dst {
                continue;
            }
            let d = dst as usize;
            let s = src as usize;
            let next_write_s = writes_at[s]
                .iter()
                .copied()
                .find(|&w| w > i)
                .unwrap_or(usize::MAX);
            if !is_hoisted[d] && writes_at[d].len() == 1 {
                let safe = if is_out[d] {
                    next_write_s == usize::MAX
                } else {
                    next_write_s > last_read[d]
                };
                if safe {
                    alias[d] = src;
                    continue;
                }
            }
            if is_hoisted[d]
                && !is_hoisted[s]
                && !is_out[s]
                && writes_at[s].len() == 1
                && last_read[s] <= i
                && last_read[d] < i
                && let Some(prev_op) = out.last_mut()
                && rec_op_dst(*prev_op) == Some(src)
                && let Some(rewritten) = replace_rec_op_dst(*prev_op, dst)
            {
                *prev_op = rewritten;
                continue;
            }
        }
        out.push(op);
    }
    for ol in out_locs.iter_mut() {
        if (*ol as usize) < alias.len() {
            *ol = alias[*ol as usize];
        }
    }
    out
}

fn try_fuse_select_run(ops: &[RecOp], i: usize, is_gt: bool) -> Option<(RecOp, usize)> {
    let (lhs, rhs, t0, f0, d0) = match (is_gt, ops[i]) {
        (
            true,
            RecOp::SelectGt {
                lhs,
                rhs,
                t,
                f,
                dst,
            },
        )
        | (
            false,
            RecOp::SelectLt {
                lhs,
                rhs,
                t,
                f,
                dst,
            },
        ) => (lhs, rhs, t, f, dst),
        _ => return None,
    };
    let mut batch = [(t0, f0, d0); 3];
    let mut k = 1_usize;
    while k < 3 && i + k < ops.len() {
        let next = match (is_gt, ops[i + k]) {
            (
                true,
                RecOp::SelectGt {
                    lhs: l2,
                    rhs: r2,
                    t,
                    f,
                    dst,
                },
            )
            | (
                false,
                RecOp::SelectLt {
                    lhs: l2,
                    rhs: r2,
                    t,
                    f,
                    dst,
                },
            ) if l2 == lhs && r2 == rhs => Some((l2, r2, t, f, dst)),
            _ => None,
        };
        if let Some((l2, r2, t, f, dst)) = next
            && !batch[..k]
                .iter()
                .any(|&(_, _, pd)| pd == l2 || pd == r2 || pd == t || pd == f)
        {
            batch[k] = (t, f, dst);
            k += 1;
        } else {
            break;
        }
    }
    let fused = match (is_gt, k) {
        (true, 3) => RecOp::SelectGt3 {
            lhs,
            rhs,
            t0: batch[0].0,
            f0: batch[0].1,
            d0: batch[0].2,
            t1: batch[1].0,
            f1: batch[1].1,
            d1: batch[1].2,
            t2: batch[2].0,
            f2: batch[2].1,
            d2: batch[2].2,
        },
        (false, 3) => RecOp::SelectLt3 {
            lhs,
            rhs,
            t0: batch[0].0,
            f0: batch[0].1,
            d0: batch[0].2,
            t1: batch[1].0,
            f1: batch[1].1,
            d1: batch[1].2,
            t2: batch[2].0,
            f2: batch[2].1,
            d2: batch[2].2,
        },
        (true, 2) => RecOp::SelectGt2 {
            lhs,
            rhs,
            t0: batch[0].0,
            f0: batch[0].1,
            d0: batch[0].2,
            t1: batch[1].0,
            f1: batch[1].1,
            d1: batch[1].2,
        },
        (false, 2) => RecOp::SelectLt2 {
            lhs,
            rhs,
            t0: batch[0].0,
            f0: batch[0].1,
            d0: batch[0].2,
            t1: batch[1].0,
            f1: batch[1].1,
            d1: batch[1].2,
        },
        _ => ops[i],
    };
    Some((fused, k))
}

pub fn fuse_multi_selects(ops: &[RecOp], has_jumps: bool) -> Box<[RecOp]> {
    if has_jumps {
        return ops.to_vec().into_boxed_slice();
    }
    let mut out = Vec::with_capacity(ops.len());
    let mut i = 0;
    while i < ops.len() {
        if let Some((fused, step)) =
            try_fuse_select_run(ops, i, true).or_else(|| try_fuse_select_run(ops, i, false))
        {
            out.push(fused);
            i += step;
        } else {
            out.push(ops[i]);
            i += 1;
        }
    }
    out.into_boxed_slice()
}
