//! Extended closed-form native 16-sample recurrence micro-kernels (`OnePole`, `PulseTimer`,
//! `WrapAccum5`, `GatedAccum5`) for the domain-agnostic DSP hyperkernel.

use crate::fast_rec::{F64x4, load4};
use crate::opt::BLK;
use crate::rec_kernels::{is_uniform16, read_scalar_state, write_scalar_state};
use crate::simd::Mask4;
use crate::vm::{BinaryKind, CmpKind, DecodedOp, StateSlot};

#[derive(Clone, Copy, Debug)]
pub enum ExtRecKernel {
    /// 1-pole exponential smoother (`len == 5..7`):
    /// `st = state; step = (x - st) * k` (or `/ k`); `nxt = st + step`;
    /// optional `out = select(k > zero, nxt, x)`; `state = out`
    OnePole {
        poly: bool,
        slot: u16,
        offset: u16,
        is_div: bool,
        has_guard: bool,
        r_x: u16,
        r_k: u16,
        r_zero: u16,
        r_st1: u16,
        r_st2: u16,
        r_sub: u16,
        r_step: u16,
        r_add: u16,
        r_out: u16,
        inter_live: bool,
        st1_live: bool,
        st2_live: bool,
        out_live: bool,
    },
    /// Multi-trigger pulse countdown timer (`len == 5..9`):
    /// `sel = fold(Select(cmp_i, l_i, r_i, t_i, f_i), st); nxt = max(zero, sel - one); state = nxt`
    PulseTimer {
        poly: bool,
        slot: u16,
        offset: u16,
        trig_count: u8,
        cmps: [CmpKind; 3],
        t_lhs: [u16; 3],
        t_rhs: [u16; 3],
        t_val: [u16; 3],
        t_is_prev: [bool; 3],
        r_one: u16,
        r_zero: u16,
        max_lhs_is_zero: bool,
        r_st0: u16,
        r_sel: u16,
        r_out: u16,
        st0_live: bool,
        sel_live: bool,
        out_live: bool,
    },
    /// 5-op threshold wrap accumulator:
    /// `st = state; sum = st + inc; trig = select(sum >= wrap, one, zero); nxt = select(trig > half, zero, sum); state = nxt`
    WrapAccum5 {
        poly: bool,
        slot: u16,
        offset: u16,
        r_inc: u16,
        r_wrap: u16,
        r_one: u16,
        r_zero1: u16,
        r_half: u16,
        r_zero2: u16,
        r_st: u16,
        r_add: u16,
        r_trig: u16,
        r_out: u16,
        st_live: bool,
        add_live: bool,
        trig_live: bool,
        out_live: bool,
    },
    /// 5-op reset + active gated accumulator:
    /// `st = state; cur = select(rst_l > rst_r, zero, st); sum = cur + inc; nxt = select(act_l > act_r, sum, cur); state = nxt`
    GatedAccum5 {
        poly: bool,
        slot: u16,
        offset: u16,
        r_rst_l: u16,
        r_rst_r: u16,
        r_zero: u16,
        r_inc: u16,
        r_act_l: u16,
        r_act_r: u16,
        r_st: u16,
        r_cur: u16,
        r_sum: u16,
        r_out: u16,
        inter_live: bool,
        st_live: bool,
        cur_live: bool,
        out_live: bool,
    },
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

fn decode_bin(poly: bool, op: DecodedOp) -> Option<(BinaryKind, usize, usize, usize)> {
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

fn decode_sel(poly: bool, op: DecodedOp) -> Option<(CmpKind, usize, usize, usize, usize, usize)> {
    match (poly, op) {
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
    }
}

fn try_detect_one_pole(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<ExtRecKernel> {
    if !(5..=7).contains(&slice.len()) {
        return None;
    }
    let (poly, false, slot, offset, r_st1) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (pw, true, sw, ow, r_w) = decode_state_rw(*slice.last()?)? else {
        return None;
    };
    if poly != pw || slot != sw || offset != ow {
        return None;
    }
    let (mut pos, r_st2) = if let Some((p2, false, s2, o2, d2)) = decode_state_rw(slice[1]) {
        if p2 != poly || s2 != slot || o2 != offset {
            return None;
        }
        (2_usize, d2)
    } else {
        (1_usize, r_st1)
    };
    let (BinaryKind::Sub, r_x, sb_r, r_sub) = decode_bin(poly, slice[pos])? else {
        return None;
    };
    pos += 1;
    if (sb_r != r_st2 && sb_r != r_st1) || r_x == r_st1 || r_x == r_st2 {
        return None;
    }
    let (step_kind, st_l, st_r, r_step) = decode_bin(poly, slice[pos])?;
    pos += 1;
    let (is_div, r_k) = match step_kind {
        BinaryKind::Div if st_l == r_sub => (true, st_r),
        BinaryKind::Mul if st_l == r_sub => (false, st_r),
        BinaryKind::Mul if st_r == r_sub => (false, st_l),
        _ => return None,
    };
    if r_k == r_st1 || r_k == r_st2 || r_k == r_sub {
        return None;
    }
    let (BinaryKind::Add, ad_l, ad_r, r_add) = decode_bin(poly, slice[pos])? else {
        return None;
    };
    pos += 1;
    let add_ok = ((ad_l == r_st1 || ad_l == r_st2) && ad_r == r_step)
        || ((ad_r == r_st1 || ad_r == r_st2) && ad_l == r_step);
    if !add_ok {
        return None;
    }
    let (has_guard, r_zero, r_out) = if pos + 1 == slice.len() {
        (false, 0_usize, r_add)
    } else if pos + 2 == slice.len() {
        let (CmpKind::Gt, gl, gr, gt, gf, gd) = decode_sel(poly, slice[pos])? else {
            return None;
        };
        if gl != r_k
            || gt != r_add
            || gf != r_x
            || gr == r_st1
            || gr == r_st2
            || gr == r_sub
            || gr == r_step
            || gr == r_add
        {
            return None;
        }
        (true, gr, gd)
    } else {
        return None;
    };
    if r_w != r_out {
        return None;
    }
    let live = if poly { live_v4 } else { live_s1 };
    let inter_live = live[r_sub] || live[r_step] || (has_guard && live[r_add]);
    Some(ExtRecKernel::OnePole {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        is_div,
        has_guard,
        r_x: u16_fit(r_x)?,
        r_k: u16_fit(r_k)?,
        r_zero: u16_fit(r_zero)?,
        r_st1: u16_fit(r_st1)?,
        r_st2: u16_fit(r_st2)?,
        r_sub: u16_fit(r_sub)?,
        r_step: u16_fit(r_step)?,
        r_add: u16_fit(r_add)?,
        r_out: u16_fit(r_out)?,
        inter_live,
        st1_live: live[r_st1],
        st2_live: r_st2 != r_st1 && live[r_st2],
        out_live: live[r_out],
    })
}

fn try_detect_pulse_timer(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<ExtRecKernel> {
    let n = slice.len();
    if !(5..=9).contains(&n) {
        return None;
    }
    let (poly, false, slot, offset, r_st0) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (pw, true, sw, ow, r_w) = decode_state_rw(slice[n - 1])? else {
        return None;
    };
    if poly != pw || slot != sw || offset != ow {
        return None;
    }
    let mut st_regs = [r_st0; 3];
    let mut n_reads = 1_usize;
    while n_reads < 3 && n_reads < n - 3 {
        if let Some((pr, false, sr, or, dr)) = decode_state_rw(slice[n_reads]) {
            if pr != poly || sr != slot || or != offset {
                return None;
            }
            st_regs[n_reads] = dr;
            n_reads += 1;
        } else {
            break;
        }
    }
    let n_sels = n - 3 - n_reads;
    if !(1..=3).contains(&n_sels) || n_reads > n_sels {
        return None;
    }
    let live = if poly { live_v4 } else { live_s1 };
    let mut inter_live = false;
    for &sr in &st_regs[1..n_reads] {
        if sr != r_st0 && live[sr] {
            inter_live = true;
        }
    }
    if inter_live {
        return None;
    }
    let mut cmps = [CmpKind::Gt; 3];
    let mut t_lhs = [0_u16; 3];
    let mut t_rhs = [0_u16; 3];
    let mut t_val = [0_u16; 3];
    let mut t_is_prev = [false; 3];
    let mut prev_reg = st_regs[0];
    let mut sel_dsts = [0_usize; 3];
    for k in 0..n_sels {
        let (cmp, l, r, tv, fv, dst) = decode_sel(poly, slice[n_reads + k])?;
        if !matches!(cmp, CmpKind::Gt | CmpKind::Lt)
            || st_regs[..n_reads].contains(&l)
            || st_regs[..n_reads].contains(&r)
            || sel_dsts[..k].contains(&l)
            || sel_dsts[..k].contains(&r)
        {
            return None;
        }
        let f_is_st = fv == st_regs[0] || (k < n_reads && fv == st_regs[k]);
        let f_is_prev = k > 0 && fv == prev_reg;
        let t_ext = !sel_dsts[..k].contains(&tv) && !st_regs[..n_reads].contains(&tv);
        let (is_and_step, val_reg) = if k == 0 {
            if !f_is_st || !t_ext {
                return None;
            }
            (false, tv)
        } else if f_is_prev && t_ext {
            (false, tv)
        } else if tv == prev_reg && f_is_st {
            (true, 0_usize)
        } else {
            return None;
        };
        cmps[k] = cmp;
        t_lhs[k] = u16_fit(l)?;
        t_rhs[k] = u16_fit(r)?;
        t_val[k] = u16_fit(val_reg)?;
        t_is_prev[k] = is_and_step;
        sel_dsts[k] = dst;
        prev_reg = dst;
        if k + 1 < n_sels && live[dst] {
            return None;
        }
    }
    let (BinaryKind::Sub, sb_l, r_one, r_sub) = decode_bin(poly, slice[n - 3])? else {
        return None;
    };
    if sb_l != prev_reg
        || live[r_sub]
        || st_regs[..n_reads].contains(&r_one)
        || sel_dsts[..n_sels].contains(&r_one)
    {
        return None;
    }
    let (BinaryKind::Max, mx_l, mx_r, r_out) = decode_bin(poly, slice[n - 2])? else {
        return None;
    };
    if r_w != r_out {
        return None;
    }
    let (max_lhs_is_zero, r_zero) = if mx_r == r_sub && mx_l != r_sub {
        (true, mx_l)
    } else if mx_l == r_sub && mx_r != r_sub {
        (false, mx_r)
    } else {
        return None;
    };
    if st_regs[..n_reads].contains(&r_zero) || sel_dsts[..n_sels].contains(&r_zero) {
        return None;
    }
    Some(ExtRecKernel::PulseTimer {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        trig_count: n_sels as u8,
        cmps,
        t_lhs,
        t_rhs,
        t_val,
        t_is_prev,
        r_one: u16_fit(r_one)?,
        r_zero: u16_fit(r_zero)?,
        max_lhs_is_zero,
        r_st0: u16_fit(r_st0)?,
        r_sel: u16_fit(prev_reg)?,
        r_out: u16_fit(r_out)?,
        st0_live: live[r_st0],
        sel_live: live[prev_reg],
        out_live: live[r_out],
    })
}

fn try_detect_wrap_accum5(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<ExtRecKernel> {
    if slice.len() != 5 {
        return None;
    }
    let (poly, false, slot, offset, r_st) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (pw, true, sw, ow, r_w) = decode_state_rw(slice[4])? else {
        return None;
    };
    if poly != pw || slot != sw || offset != ow {
        return None;
    }
    let (BinaryKind::Add, a_l, a_r, r_add) = decode_bin(poly, slice[1])? else {
        return None;
    };
    let r_inc = if a_l == r_st && a_r != r_st {
        a_r
    } else if a_r == r_st && a_l != r_st {
        a_l
    } else {
        return None;
    };
    let (CmpKind::Ge, g_l, r_wrap, r_one, r_zero1, r_trig) = decode_sel(poly, slice[2])? else {
        return None;
    };
    if g_l != r_add || r_wrap == r_st || r_wrap == r_add {
        return None;
    }
    let (CmpKind::Gt, t_l, r_half, r_zero2, f_add, r_out) = decode_sel(poly, slice[3])? else {
        return None;
    };
    if t_l != r_trig || f_add != r_add || r_w != r_out {
        return None;
    }
    let internal = [r_st, r_add, r_trig];
    if internal.contains(&r_one)
        || internal.contains(&r_zero1)
        || internal.contains(&r_half)
        || internal.contains(&r_zero2)
    {
        return None;
    }
    let live = if poly { live_v4 } else { live_s1 };
    Some(ExtRecKernel::WrapAccum5 {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        r_inc: u16_fit(r_inc)?,
        r_wrap: u16_fit(r_wrap)?,
        r_one: u16_fit(r_one)?,
        r_zero1: u16_fit(r_zero1)?,
        r_half: u16_fit(r_half)?,
        r_zero2: u16_fit(r_zero2)?,
        r_st: u16_fit(r_st)?,
        r_add: u16_fit(r_add)?,
        r_trig: u16_fit(r_trig)?,
        r_out: u16_fit(r_out)?,
        st_live: live[r_st],
        add_live: live[r_add],
        trig_live: live[r_trig],
        out_live: live[r_out],
    })
}

fn try_detect_gated_accum5(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<ExtRecKernel> {
    if slice.len() != 5 {
        return None;
    }
    let (poly, false, slot, offset, r_st) = decode_state_rw(slice[0])? else {
        return None;
    };
    let (pw, true, sw, ow, r_w) = decode_state_rw(slice[4])? else {
        return None;
    };
    if poly != pw || slot != sw || offset != ow {
        return None;
    }
    let (CmpKind::Gt, r_rst_l, r_rst_r, r_zero, f_st, r_cur) = decode_sel(poly, slice[1])? else {
        return None;
    };
    if f_st != r_st || r_rst_l == r_st || r_rst_r == r_st || r_zero == r_st {
        return None;
    }
    let (BinaryKind::Add, a_l, a_r, r_sum) = decode_bin(poly, slice[2])? else {
        return None;
    };
    let r_inc = if a_l == r_cur && a_r != r_cur && a_r != r_st {
        a_r
    } else if a_r == r_cur && a_l != r_cur && a_l != r_st {
        a_l
    } else {
        return None;
    };
    let (CmpKind::Gt, r_act_l, r_act_r, t_sum, f_cur, r_out) = decode_sel(poly, slice[3])? else {
        return None;
    };
    if t_sum != r_sum || f_cur != r_cur || r_w != r_out {
        return None;
    }
    let internal = [r_st, r_cur, r_sum];
    if internal.contains(&r_act_l) || internal.contains(&r_act_r) {
        return None;
    }
    let live = if poly { live_v4 } else { live_s1 };
    Some(ExtRecKernel::GatedAccum5 {
        poly,
        slot: u16_fit(slot)?,
        offset: u16_fit(offset)?,
        r_rst_l: u16_fit(r_rst_l)?,
        r_rst_r: u16_fit(r_rst_r)?,
        r_zero: u16_fit(r_zero)?,
        r_inc: u16_fit(r_inc)?,
        r_act_l: u16_fit(r_act_l)?,
        r_act_r: u16_fit(r_act_r)?,
        r_st: u16_fit(r_st)?,
        r_cur: u16_fit(r_cur)?,
        r_sum: u16_fit(r_sum)?,
        r_out: u16_fit(r_out)?,
        inter_live: live[r_sum],
        st_live: live[r_st],
        cur_live: live[r_cur],
        out_live: live[r_out],
    })
}

pub fn try_detect_ext_kernel(
    slice: &[DecodedOp],
    live_s1: &[bool],
    live_v4: &[bool],
) -> Option<ExtRecKernel> {
    try_detect_one_pole(slice, live_s1, live_v4)
        .or_else(|| try_detect_wrap_accum5(slice, live_s1, live_v4))
        .or_else(|| try_detect_gated_accum5(slice, live_s1, live_v4))
        .or_else(|| try_detect_pulse_timer(slice, live_s1, live_v4))
}

fn exec_one_pole_ext(
    k: &ExtRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) {
    let &ExtRecKernel::OnePole {
        poly,
        slot,
        offset,
        is_div,
        has_guard,
        r_x,
        r_k,
        r_zero,
        r_st1,
        r_st2,
        r_sub,
        r_step,
        r_add,
        r_out,
        inter_live,
        st1_live,
        st2_live,
        out_live,
    } = k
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
        && blk[r_x as usize][0] == st
        && unsafe { is_uniform16(blk[r_x as usize].as_ptr()) }
    {
        if st1_live {
            blk[r_st1 as usize] = [st; BLK];
        }
        if st2_live {
            blk[r_st2 as usize] = [st; BLK];
        }
        if out_live {
            blk[r_out as usize] = [st; BLK];
        }
        return;
    }
    let x_a = blk[r_x as usize];
    let k_a = blk[r_k as usize];
    let z_a = if has_guard {
        blk[r_zero as usize]
    } else {
        [0.0; BLK]
    };
    let need_inter = full_commit || inter_live;
    let mut st_a = [0.0; BLK];
    let mut sub_a = [0.0; BLK];
    let mut stp_a = [0.0; BLK];
    let mut add_a = [0.0; BLK];
    let mut out_a = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        let x = x_a[f];
        let kv = k_a[f];
        let sb = x - prev;
        let sp = if is_div {
            if kv == 0.0 { 0.0 } else { sb / kv }
        } else {
            sb * kv
        };
        let ad = prev + sp;
        let nxt = if has_guard {
            if kv > z_a[f] { ad } else { x }
        } else {
            ad
        };
        st = nxt;
        st_a[f] = prev;
        out_a[f] = nxt;
        if need_inter {
            sub_a[f] = sb;
            stp_a[f] = sp;
            add_a[f] = ad;
        }
    }
    if full_commit || st1_live {
        blk[r_st1 as usize] = st_a;
    }
    if full_commit || st2_live {
        blk[r_st2 as usize] = st_a;
    }
    if need_inter {
        blk[r_sub as usize] = sub_a;
        blk[r_step as usize] = stp_a;
        if has_guard {
            blk[r_add as usize] = add_a;
        }
    }
    if full_commit || out_live {
        blk[r_out as usize] = out_a;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

#[inline(always)]
unsafe fn any_cmp16(cmp: CmpKind, lp: *const f64, rp: *const f64) -> bool {
    let eval4 = |l: F64x4, r: F64x4| -> Mask4 {
        match cmp {
            CmpKind::Lt => l.lt_mask(r),
            _ => l.gt_mask(r),
        }
    };
    unsafe {
        for c in 0..(BLK / 4) {
            let off = c * 4;
            if eval4(load4(lp, off), load4(rp, off)).any_true() {
                return true;
            }
        }
        false
    }
}

fn exec_pulse_timer_ext(
    k: &ExtRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) {
    let &ExtRecKernel::PulseTimer {
        poly,
        slot,
        offset,
        trig_count,
        cmps,
        t_lhs,
        t_rhs,
        t_val,
        t_is_prev,
        r_one,
        r_zero,
        max_lhs_is_zero,
        r_st0,
        r_sel,
        r_out,
        st0_live,
        sel_live,
        out_live,
    } = k
    else {
        return;
    };
    if poly && poly_sleeping {
        return;
    }
    let blk = if poly { v4_blk } else { s1_blk };
    let mut st = read_scalar_state(states, poly, slot, offset, active_lane);
    let tc = trig_count as usize;
    if !full_commit
        && st.to_bits() == 0
        && blk[r_zero as usize][0].to_bits() == 0
        && blk[r_one as usize][0] > 0.0
    {
        let mut can_fire = false;
        for j in 0..tc {
            let this_any = unsafe {
                any_cmp16(
                    cmps[j],
                    blk[t_lhs[j] as usize].as_ptr(),
                    blk[t_rhs[j] as usize].as_ptr(),
                )
            };
            can_fire = if t_is_prev[j] {
                can_fire && this_any
            } else {
                can_fire || this_any
            };
        }
        if !can_fire
            && unsafe {
                is_uniform16(blk[r_zero as usize].as_ptr())
                    && is_uniform16(blk[r_one as usize].as_ptr())
            }
        {
            if st0_live {
                blk[r_st0 as usize] = [0.0; BLK];
            }
            if sel_live {
                blk[r_sel as usize] = [0.0; BLK];
            }
            if out_live {
                blk[r_out as usize] = [0.0; BLK];
            }
            return;
        }
    }
    let one_a = blk[r_one as usize];
    let z_a = blk[r_zero as usize];
    let mut st_a = [0.0; BLK];
    let mut sel_a = [0.0; BLK];
    let mut out_a = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        let mut sel = prev;
        for j in 0..tc {
            let lv = blk[t_lhs[j] as usize][f];
            let rv = blk[t_rhs[j] as usize][f];
            let cond = match cmps[j] {
                CmpKind::Lt => lv < rv,
                _ => lv > rv,
            };
            if t_is_prev[j] {
                if !cond {
                    sel = prev;
                }
            } else if cond {
                sel = blk[t_val[j] as usize][f];
            }
        }
        let sb = sel - one_a[f];
        let zv = z_a[f];
        let nxt = if max_lhs_is_zero {
            if zv > sb { zv } else { sb }
        } else if sb > zv {
            sb
        } else {
            zv
        };
        st = nxt;
        st_a[f] = prev;
        sel_a[f] = sel;
        out_a[f] = nxt;
    }
    if full_commit || st0_live {
        blk[r_st0 as usize] = st_a;
    }
    if full_commit || sel_live {
        blk[r_sel as usize] = sel_a;
    }
    if full_commit || out_live {
        blk[r_out as usize] = out_a;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

fn exec_wrap_accum5_ext(
    k: &ExtRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) {
    let &ExtRecKernel::WrapAccum5 {
        poly,
        slot,
        offset,
        r_inc,
        r_wrap,
        r_one,
        r_zero1,
        r_half,
        r_zero2,
        r_st,
        r_add,
        r_trig,
        r_out,
        st_live,
        add_live,
        trig_live,
        out_live,
    } = k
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
    let one_a = blk[r_one as usize];
    let z1_a = blk[r_zero1 as usize];
    let hlf_a = blk[r_half as usize];
    let z2_a = blk[r_zero2 as usize];
    let mut st_a = [0.0; BLK];
    let mut add_a = [0.0; BLK];
    let mut trg_a = [0.0; BLK];
    let mut out_a = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        let sum = prev + inc_a[f];
        let trg = if sum >= wrp_a[f] { one_a[f] } else { z1_a[f] };
        let nxt = if trg > hlf_a[f] { z2_a[f] } else { sum };
        st = nxt;
        st_a[f] = prev;
        add_a[f] = sum;
        trg_a[f] = trg;
        out_a[f] = nxt;
    }
    if full_commit || st_live {
        blk[r_st as usize] = st_a;
    }
    if full_commit || add_live {
        blk[r_add as usize] = add_a;
    }
    if full_commit || trig_live {
        blk[r_trig as usize] = trg_a;
    }
    if full_commit || out_live {
        blk[r_out as usize] = out_a;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

fn exec_gated_accum5_ext(
    k: &ExtRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) {
    let &ExtRecKernel::GatedAccum5 {
        poly,
        slot,
        offset,
        r_rst_l,
        r_rst_r,
        r_zero,
        r_inc,
        r_act_l,
        r_act_r,
        r_st,
        r_cur,
        r_sum,
        r_out,
        inter_live,
        st_live,
        cur_live,
        out_live,
    } = k
    else {
        return;
    };
    if poly && poly_sleeping {
        return;
    }
    let blk = if poly { v4_blk } else { s1_blk };
    let mut st = read_scalar_state(states, poly, slot, offset, active_lane);
    let rl_a = blk[r_rst_l as usize];
    let rr_a = blk[r_rst_r as usize];
    let z_a = blk[r_zero as usize];
    let inc_a = blk[r_inc as usize];
    let al_a = blk[r_act_l as usize];
    let ar_a = blk[r_act_r as usize];
    let mut st_a = [0.0; BLK];
    let mut cur_a = [0.0; BLK];
    let mut sum_a = [0.0; BLK];
    let mut out_a = [0.0; BLK];
    for f in 0..BLK {
        let prev = st;
        let cur = if rl_a[f] > rr_a[f] { z_a[f] } else { prev };
        let sum = cur + inc_a[f];
        let nxt = if al_a[f] > ar_a[f] { sum } else { cur };
        st = nxt;
        st_a[f] = prev;
        cur_a[f] = cur;
        sum_a[f] = sum;
        out_a[f] = nxt;
    }
    if full_commit || st_live {
        blk[r_st as usize] = st_a;
    }
    if full_commit || cur_live {
        blk[r_cur as usize] = cur_a;
    }
    if full_commit || inter_live {
        blk[r_sum as usize] = sum_a;
    }
    if full_commit || out_live {
        blk[r_out as usize] = out_a;
    }
    write_scalar_state(states, poly, slot, offset, active_lane, st);
}

#[allow(clippy::too_many_arguments)]
pub fn exec_ext_kernel(
    k: &ExtRecKernel,
    s1_blk: &mut [[f64; BLK]],
    v4_blk: &mut [[f64; BLK]],
    states: &mut [StateSlot],
    active_lane: usize,
    poly_sleeping: bool,
    full_commit: bool,
) -> bool {
    match k {
        ExtRecKernel::OnePole { .. } => {
            exec_one_pole_ext(
                k,
                s1_blk,
                v4_blk,
                states,
                active_lane,
                poly_sleeping,
                full_commit,
            );
            true
        }
        ExtRecKernel::PulseTimer { .. } => {
            exec_pulse_timer_ext(
                k,
                s1_blk,
                v4_blk,
                states,
                active_lane,
                poly_sleeping,
                full_commit,
            );
            true
        }
        ExtRecKernel::WrapAccum5 { .. } => {
            exec_wrap_accum5_ext(
                k,
                s1_blk,
                v4_blk,
                states,
                active_lane,
                poly_sleeping,
                full_commit,
            );
            true
        }
        ExtRecKernel::GatedAccum5 { .. } => {
            exec_gated_accum5_ext(
                k,
                s1_blk,
                v4_blk,
                states,
                active_lane,
                poly_sleeping,
                full_commit,
            );
            true
        }
    }
}
