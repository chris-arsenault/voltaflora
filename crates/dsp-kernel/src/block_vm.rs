//! 16-sample (`4 x F64x4` / `8 x f64x2`) superword block-major execution engine for single-active-lane
//! unified DSP programs. Preserves exact 1-sample recurrence, modulation smoothing, and `tick16` semantics.

use crate::fast_rec;
use crate::math;
use crate::opcodes::*;
use crate::opt::{
    BLK, BlockPlan, BlockStep, DelayLagCheck, MultiLaneSplit, OpAccess, PlanStage, ReduceSpec,
    inspect_op,
};
use crate::simd::{F64x4, xorshift64_bipolar_s};
use crate::solvers::{
    SolverExecCtx, SolverOp, delays, filters, modal, run_poly_solver, run_shared_solver,
};
use crate::vm::{
    BinaryKind, CmpKind, DecodedOp, GlobalSlabStore, KernelInstance, ModRoute, Segment, StateSlot,
    TernaryKind, UnaryKind, eval_binary_s1, eval_mod_response_s1, eval_select_s1, eval_ternary_s1,
    eval_unary_s1, idle_mask_to_simd, should_jump_le, should_run_tick_segment,
};

const HILB_A: [f64; 4] = [
    0.692_387_8,
    0.936_065_432_295_9,
    0.988_229_522_686,
    0.998_748_845_273_7,
];
const HILB_B: [f64; 4] = [
    0.402_192_116_242_6,
    0.856_171_088_242,
    0.972_290_954_565_1,
    0.995_288_479_127_8,
];

#[inline(always)]
fn unary_blk_in_place(buf: &mut [[f64; BLK]], kind: UnaryKind, src: usize, dst: usize) {
    debug_assert!(src < buf.len() && dst < buf.len());
    unsafe {
        let base = buf.as_mut_ptr();
        fast_rec::simd16_unary(
            kind,
            (*base.add(src)).as_ptr(),
            (*base.add(dst)).as_mut_ptr(),
        );
    }
}

#[inline(always)]
fn binary_blk_in_place(
    buf: &mut [[f64; BLK]],
    kind: BinaryKind,
    lhs: usize,
    rhs: usize,
    dst: usize,
) {
    debug_assert!(lhs < buf.len() && rhs < buf.len() && dst < buf.len());
    unsafe {
        let base = buf.as_mut_ptr();
        fast_rec::simd16_binary(
            kind,
            (*base.add(lhs)).as_ptr(),
            (*base.add(rhs)).as_ptr(),
            (*base.add(dst)).as_mut_ptr(),
        );
    }
}

#[inline(always)]
fn ternary_blk_in_place(
    buf: &mut [[f64; BLK]],
    kind: TernaryKind,
    a: usize,
    b: usize,
    c: usize,
    dst: usize,
) {
    debug_assert!(a < buf.len() && b < buf.len() && c < buf.len() && dst < buf.len());
    unsafe {
        let base = buf.as_mut_ptr();
        fast_rec::simd16_ternary(
            kind,
            (*base.add(a)).as_ptr(),
            (*base.add(b)).as_ptr(),
            (*base.add(c)).as_ptr(),
            (*base.add(dst)).as_mut_ptr(),
        );
    }
}

#[inline(always)]
fn select_blk_in_place(
    buf: &mut [[f64; BLK]],
    cmp: CmpKind,
    lhs: usize,
    rhs: usize,
    t: usize,
    f: usize,
    dst: usize,
) {
    debug_assert!(
        lhs < buf.len() && rhs < buf.len() && t < buf.len() && f < buf.len() && dst < buf.len()
    );
    unsafe {
        let base = buf.as_mut_ptr();
        fast_rec::simd16_select(
            cmp,
            (*base.add(lhs)).as_ptr(),
            (*base.add(rhs)).as_ptr(),
            (*base.add(t)).as_ptr(),
            (*base.add(f)).as_ptr(),
            (*base.add(dst)).as_mut_ptr(),
        );
    }
}

fn reduce_single_lane_blk16(
    src_blk: &[f64; BLK],
    src_v4: F64x4,
    active_lane: usize,
    active_lanes: usize,
    method: u32,
) -> [f64; BLK] {
    let n = active_lanes.max(1);
    if n == 1 {
        return match method {
            REDUCE_RMS => {
                let mut out = [0.0; BLK];
                for i in 0..BLK {
                    out[i] = src_blk[i].abs();
                }
                out
            }
            REDUCE_COUNT_POS | REDUCE_ANY_POS | REDUCE_ALL_POS => {
                let mut out = [0.0; BLK];
                for i in 0..BLK {
                    out[i] = if src_blk[i] > 0.0 { 1.0 } else { 0.0 };
                }
                out
            }
            _ => *src_blk,
        };
    }
    let mut other_sum = 0.0_f64;
    let mut other_sq = 0.0_f64;
    let mut other_max = f64::NEG_INFINITY;
    let mut other_min = f64::INFINITY;
    let mut other_pos = 0_usize;
    for lane in 0..n {
        if lane == active_lane {
            continue;
        }
        let v = src_v4.lane(lane);
        other_sum += v;
        other_sq += v * v;
        if v > other_max {
            other_max = v;
        }
        if v < other_min {
            other_min = v;
        }
        if v > 0.0 {
            other_pos += 1;
        }
    }
    let nf = n as f64;
    let inv_n = 1.0 / nf;
    let inv_sqrt_n = 1.0 / math::sqrt_s(nf);
    let mut out = [0.0; BLK];
    for i in 0..BLK {
        let v0 = src_blk[i];
        let pos = other_pos + usize::from(v0 > 0.0);
        out[i] = match method {
            REDUCE_EQUAL_POWER => (v0 + other_sum) * inv_sqrt_n,
            REDUCE_MEAN => (v0 + other_sum) * inv_n,
            REDUCE_MAX => v0.max(other_max),
            REDUCE_MIN => v0.min(other_min),
            REDUCE_RMS => math::sqrt_s((v0 * v0 + other_sq) * inv_n),
            REDUCE_COUNT_POS => pos as f64,
            REDUCE_ANY_POS => {
                if pos > 0 {
                    1.0
                } else {
                    0.0
                }
            }
            REDUCE_ALL_POS => {
                if pos == n {
                    1.0
                } else {
                    0.0
                }
            }
            _ => v0 + other_sum,
        };
    }
    out
}

fn reduce_single_lane_scalar(
    v0: f64,
    src_v4: F64x4,
    active_lane: usize,
    active_lanes: usize,
    method: u32,
) -> f64 {
    let n = active_lanes.max(1);
    if n == 1 {
        return match method {
            REDUCE_RMS => v0.abs(),
            REDUCE_COUNT_POS | REDUCE_ANY_POS | REDUCE_ALL_POS => {
                if v0 > 0.0 {
                    1.0
                } else {
                    0.0
                }
            }
            _ => v0,
        };
    }
    let mut sum = v0;
    let mut sq = v0 * v0;
    let mut max_v = v0;
    let mut min_v = v0;
    let mut pos = usize::from(v0 > 0.0);
    for lane in 0..n {
        if lane == active_lane {
            continue;
        }
        let v = src_v4.lane(lane);
        sum += v;
        sq += v * v;
        if v > max_v {
            max_v = v;
        }
        if v < min_v {
            min_v = v;
        }
        if v > 0.0 {
            pos += 1;
        }
    }
    let nf = n as f64;
    match method {
        REDUCE_EQUAL_POWER => sum / math::sqrt_s(nf),
        REDUCE_MEAN => sum / nf,
        REDUCE_MAX => max_v,
        REDUCE_MIN => min_v,
        REDUCE_RMS => math::sqrt_s(sq / nf),
        REDUCE_COUNT_POS => pos as f64,
        REDUCE_ANY_POS => {
            if pos > 0 {
                1.0
            } else {
                0.0
            }
        }
        REDUCE_ALL_POS => {
            if pos == n {
                1.0
            } else {
                0.0
            }
        }
        _ => sum,
    }
}

fn is_poly_solver_op(sop: SolverOp) -> bool {
    matches!(
        sop,
        SolverOp::CoupledNetV4(_)
            | SolverOp::FftConvolverV4 { .. }
            | SolverOp::SamplePlayV4(_)
            | SolverOp::VoiceAllocateV4 { .. }
            | SolverOp::ShiftLfsrV4(_)
            | SolverOp::DelayReadV4 { .. }
            | SolverOp::DelayWriteV4 { .. }
            | SolverOp::BiquadV4(_)
            | SolverOp::Allpass1ChainV4 { .. }
            | SolverOp::Allpass2ChainV4 { .. }
            | SolverOp::SvfZdfV4(_)
            | SolverOp::ModalBankV4 { .. }
            | SolverOp::HarmonicBankV4 { .. }
            | SolverOp::Fdn8V4(_)
            | SolverOp::TableLerpV4 { .. }
            | SolverOp::PiecewiseCurveV4 { .. }
    )
}

#[inline(always)]
fn eval_sidechain_scalar(r: &ModRoute, side_raw: f64) -> f64 {
    if !r.has_side {
        return 1.0;
    }
    let scaled = if r.side_pitched {
        side_raw * (1.0 / 127.0)
    } else {
        side_raw
    };
    scaled.clamp(-1.0, 1.0)
}

#[derive(Clone, Copy)]
struct BlockExecEnv {
    active_lane: usize,
    poly_sleeping: bool,
    sync_idle_mods: bool,
    frame_start: usize,
    touches_end: bool,
    full_commit: bool,
    has_kind2: bool,
}

#[inline(always)]
fn mat_reg(blk: &mut [[f64; BLK]], uni: &mut [u8], r: usize) {
    if uni[r] == 1 {
        blk[r] = [blk[r][0]; BLK];
        uni[r] = 2;
    }
}

#[inline(always)]
fn last_reg(blk: &[[f64; BLK]], uni: &[u8], r: usize) -> f64 {
    if uni[r] == 1 {
        blk[r][0]
    } else {
        blk[r][BLK - 1]
    }
}

#[inline(always)]
fn tag_uniform_blk(blk: &[[f64; BLK]], uni: &mut [u8], r: usize) {
    let p = blk[r].as_ptr();
    uni[r] = if unsafe {
        (*p).to_bits() == (*p.add(1)).to_bits() && crate::rec_kernels::is_uniform16(p)
    } {
        2
    } else {
        0
    };
}

#[derive(Clone, Copy)]
enum BlockLaneMode {
    Single { lane: usize, sleeping: bool },
    Multi { active_mask: u8 },
}

#[derive(Clone, Copy)]
struct ReduceAcc {
    sum: [f64; BLK],
    sq: [f64; BLK],
    max_v: [f64; BLK],
    min_v: [f64; BLK],
    pos_c: [usize; BLK],
}

impl Default for ReduceAcc {
    fn default() -> Self {
        Self {
            sum: [0.0; BLK],
            sq: [0.0; BLK],
            max_v: [f64::NEG_INFINITY; BLK],
            min_v: [f64::INFINITY; BLK],
            pos_c: [0; BLK],
        }
    }
}

impl ReduceAcc {
    fn fold_const(&mut self, v: f64) {
        for f in 0..BLK {
            self.sum[f] += v;
            self.sq[f] += v * v;
            self.max_v[f] = self.max_v[f].max(v);
            self.min_v[f] = self.min_v[f].min(v);
            if v > 0.0 {
                self.pos_c[f] += 1;
            }
        }
    }

    fn fold_blk(&mut self, blk: &[f64; BLK]) {
        for (f, &v) in blk.iter().enumerate() {
            self.sum[f] += v;
            self.sq[f] += v * v;
            self.max_v[f] = self.max_v[f].max(v);
            self.min_v[f] = self.min_v[f].min(v);
            if v > 0.0 {
                self.pos_c[f] += 1;
            }
        }
    }

    fn finalize(&self, active_lanes: usize, method: u32) -> [f64; BLK] {
        let n = active_lanes.max(1);
        let nf = n as f64;
        let inv_n = 1.0 / nf;
        let inv_sqrt_n = 1.0 / math::sqrt_s(nf);
        let mut out = [0.0; BLK];
        for (f, out_v) in out.iter_mut().enumerate() {
            *out_v = match method {
                REDUCE_EQUAL_POWER => self.sum[f] * inv_sqrt_n,
                REDUCE_MEAN => self.sum[f] * inv_n,
                REDUCE_MAX => self.max_v[f],
                REDUCE_MIN => self.min_v[f],
                REDUCE_RMS => math::sqrt_s(self.sq[f] * inv_n),
                REDUCE_COUNT_POS => self.pos_c[f] as f64,
                REDUCE_ANY_POS => {
                    if self.pos_c[f] > 0 {
                        1.0
                    } else {
                        0.0
                    }
                }
                REDUCE_ALL_POS => {
                    if self.pos_c[f] == n {
                        1.0
                    } else {
                        0.0
                    }
                }
                _ => self.sum[f],
            };
        }
        out
    }
}

struct MultiLaneCtx<'a> {
    plan: &'a BlockPlan,
    pre_tick_poly: &'a [BlockStep],
    tick_out_v4: &'a [usize],
    steps: &'a [BlockStep],
    ops: &'a [DecodedOp],
    reduces: &'a [ReduceSpec],
    env: BlockExecEnv,
    slab_store: &'a GlobalSlabStore,
}

impl KernelInstance {
    fn can_use_block_mode(&self, plan: &BlockPlan, frames: usize) -> Option<(BlockLaneMode, bool)> {
        if frames < BLK || self.num_groups != 1 {
            return None;
        }
        if self.active_lanes > 1 {
            for mp in &self.modulated_params {
                let spec = self.param_specs[mp.param_idx];
                if !spec.is_v4
                    && mp
                        .routes
                        .iter()
                        .any(|r| r.src_is_v4 || (r.has_side && r.side_is_v4))
                {
                    return None;
                }
            }
        }
        for wt in &self.watch_targets {
            if wt.kind == 2 && plan.written_states.get(wt.target).copied().unwrap_or(true) {
                return None;
            }
        }
        let mut has_kind2 = false;
        for t in &self.ext_targets {
            if t.kind == 2 {
                if t.target >= plan.written_states.len() || plan.written_states[t.target] {
                    return None;
                }
                has_kind2 = true;
            }
        }
        let grp_idle = (self.lane_idle_mask & 0xf) as u8;
        let max_sub = self.active_lanes.min(4);
        let active_mask = (((1_u8 << max_sub) - 1) & !grp_idle) & 0xf;
        let ones = active_mask.count_ones();
        if ones <= 1 {
            let sleeping = ones == 0;
            let lane = if sleeping {
                0
            } else {
                active_mask.trailing_zeros() as usize
            };
            Some((BlockLaneMode::Single { lane, sleeping }, has_kind2))
        } else if plan.uncolored_multi.is_some()
            && plan.colored_multi.is_some()
            && plan.end_colored_multi.is_some()
        {
            Some((BlockLaneMode::Multi { active_mask }, has_kind2))
        } else {
            None
        }
    }

    pub(crate) fn try_render_block_mode(
        &mut self,
        frames: usize,
        slab_store: &GlobalSlabStore,
    ) -> bool {
        let Some(plan) = self.block_plan.take() else {
            return false;
        };
        let Some((mode, has_kind2)) = self.can_use_block_mode(&plan, frames) else {
            self.block_plan = Some(plan);
            return false;
        };

        let init_lane = match mode {
            BlockLaneMode::Single { lane, .. } => lane,
            BlockLaneMode::Multi { .. } => 0,
        };
        self.seed_all_block_state(&plan, init_lane);

        let mut frame = 0_usize;
        while frame < frames {
            let rem = frames - frame;
            let align_rem = BLK - ((self.frame_counter as usize) & (BLK - 1));
            if rem < align_rem {
                for _ in 0..rem {
                    self.render_single_frame(frame, frames, slab_store);
                    frame += 1;
                }
                break;
            }
            if align_rem < BLK {
                for _ in 0..align_rem {
                    self.render_single_frame(frame, frames, slab_store);
                    frame += 1;
                }
                self.seed_all_block_state(&plan, init_lane);
                continue;
            }
            let touches_end = frame + BLK == frames;
            let has_scalar_tail = frame + BLK < frames && frame + 2 * BLK > frames;
            let full_commit = has_scalar_tail || (!self.end_sync_configured && touches_end);
            match mode {
                BlockLaneMode::Single { lane, sleeping } => {
                    let env = BlockExecEnv {
                        active_lane: lane,
                        poly_sleeping: sleeping,
                        sync_idle_mods: !sleeping && self.active_lanes > 1,
                        frame_start: frame,
                        touches_end,
                        full_commit,
                        has_kind2,
                    };
                    self.exec_superword_block(&plan, env, slab_store);
                }
                BlockLaneMode::Multi { active_mask } => {
                    let env = BlockExecEnv {
                        active_lane: 0,
                        poly_sleeping: false,
                        sync_idle_mods: false,
                        frame_start: frame,
                        touches_end,
                        full_commit,
                        has_kind2,
                    };
                    self.exec_multi_lane_block(&plan, active_mask, env, slab_store);
                }
            }
            frame += BLK;
        }

        self.block_plan = Some(plan);
        true
    }

    fn seed_all_block_state(&mut self, plan: &BlockPlan, active_lane: usize) {
        for mp in &self.modulated_params {
            let p_idx = mp.param_idx;
            let b = if self.use_lane_baseline[p_idx] != 0 {
                self.lane_baselines[p_idx]
            } else {
                self.base_params[p_idx]
            };
            self.lane_base_blk[p_idx] = [b; BLK];
        }
        for &r in &plan.static_seed_s1 {
            let val = self.regs_s1[r];
            if self.s1_uni[r] != 2 || self.s1_blk[r][0].to_bits() != val.to_bits() {
                self.s1_blk[r] = [val; BLK];
            }
        }
        self.s1_uni.fill(0);
        for &r in &plan.static_seed_s1 {
            self.s1_uni[r] = 2;
        }
        for &r in plan.branch_seed_s1.iter().chain(plan.extra_seed_s1.iter()) {
            self.s1_blk[r] = [self.regs_s1[r]; BLK];
            self.s1_uni[r] = 2;
        }
        for &r in &plan.static_seed_v4 {
            let val = self.regs_v4[r].lane(active_lane);
            if self.v4_uni[r] != 2 || self.v4_blk[r][0].to_bits() != val.to_bits() {
                self.v4_blk[r] = [val; BLK];
            }
        }
        self.v4_uni.fill(0);
        for &r in &plan.static_seed_v4 {
            self.v4_uni[r] = 2;
        }
        for &r in plan.branch_seed_v4.iter().chain(plan.extra_seed_v4.iter()) {
            self.v4_blk[r] = [self.regs_v4[r].lane(active_lane); BLK];
            self.v4_uni[r] = 2;
        }
    }

    fn apply_ext_kind2_at(&mut self, abs_frame: usize) {
        if abs_frame >= self.ext_frames || self.ext_kind2_cols.is_empty() {
            return;
        }
        let stride = self.ext_targets.len();
        let base = abs_frame * stride;
        for &(col, target, sub) in &self.ext_kind2_cols {
            if let Some(slot) = self.state_slots.get_mut(target)
                && sub < slot.data.len()
            {
                slot.data[sub] = self.ext_stream[base + col];
            }
        }
    }

    fn stream_ext_col_into_blk(
        ext_stream: &[f64],
        ext_frames: usize,
        frame_start: usize,
        stride: usize,
        col: usize,
        fallback: f64,
        dst: &mut [f64; BLK],
    ) -> (f64, u8) {
        if frame_start + BLK <= ext_frames {
            let base = frame_start * stride + col;
            let first = ext_stream[base];
            let first_bits = first.to_bits();
            let mut idx = base + stride;
            let mut same = true;
            for _ in 1..BLK {
                if ext_stream[idx].to_bits() != first_bits {
                    same = false;
                    break;
                }
                idx += stride;
            }
            if same {
                dst[0] = first;
                return (first, 1);
            }
            idx = base;
            for slot in dst.iter_mut() {
                *slot = ext_stream[idx];
                idx += stride;
            }
            return (dst[BLK - 1], 0);
        }
        let mut cur = fallback;
        let mut first_bits = 0_u64;
        let mut same = true;
        for (f, slot) in dst.iter_mut().enumerate() {
            let af = frame_start + f;
            if af < ext_frames {
                cur = ext_stream[af * stride + col];
            }
            *slot = cur;
            if f == 0 {
                first_bits = cur.to_bits();
            } else if cur.to_bits() != first_bits {
                same = false;
            }
        }
        (cur, if same { 2 } else { 0 })
    }

    fn stream_ext_into_block16(&mut self, frame_start: usize, active_lane: usize) {
        if self.ext_targets.is_empty() || frame_start >= self.ext_frames {
            return;
        }
        let stride = self.ext_targets.len();
        for i in 0..stride {
            let t = self.ext_targets[i];
            match t.kind {
                0 if t.target < self.s1_blk.len() => {
                    let (cur, u) = Self::stream_ext_col_into_blk(
                        &self.ext_stream,
                        self.ext_frames,
                        frame_start,
                        stride,
                        i,
                        self.regs_s1[t.target],
                        &mut self.s1_blk[t.target],
                    );
                    self.regs_s1[t.target] = cur;
                    self.s1_uni[t.target] = u;
                }
                1 if t.target < self.v4_blk.len() => {
                    let sub = t.sub & 3;
                    if sub == active_lane {
                        let (cur, u) = Self::stream_ext_col_into_blk(
                            &self.ext_stream,
                            self.ext_frames,
                            frame_start,
                            stride,
                            i,
                            self.regs_v4[t.target].lane(active_lane),
                            &mut self.v4_blk[t.target],
                        );
                        self.regs_v4[t.target] = self.regs_v4[t.target].with_lane(active_lane, cur);
                        self.v4_uni[t.target] = u;
                    } else {
                        let last_af = (frame_start + BLK - 1).min(self.ext_frames - 1);
                        let val = self.ext_stream[last_af * stride + i];
                        self.regs_v4[t.target] = self.regs_v4[t.target].with_lane(sub, val);
                    }
                }
                3 if t.target < self.lane_baselines.len() => {
                    self.stream_ext_baseline_target(frame_start, stride, i, t.target, t.sub != 0);
                }
                _ => {}
            }
        }
    }

    fn stream_ext_baseline_target(
        &mut self,
        frame_start: usize,
        stride: usize,
        col: usize,
        p_idx: usize,
        use_base: bool,
    ) {
        let spec = self.param_specs[p_idx];
        self.use_lane_baseline[p_idx] = u8::from(use_base);
        let is_modulated = self.modulated_params.iter().any(|mp| mp.param_idx == p_idx);
        let mut raw_blk = [0.0; BLK];
        let (last_raw, raw_uni) = Self::stream_ext_col_into_blk(
            &self.ext_stream,
            self.ext_frames,
            frame_start,
            stride,
            col,
            self.lane_baselines[p_idx],
            &mut raw_blk,
        );
        self.lane_baselines[p_idx] = last_raw;
        if is_modulated {
            if !use_base {
                self.lane_base_blk[p_idx] = [self.base_params[p_idx]; BLK];
            } else if raw_uni == 1 {
                self.lane_base_blk[p_idx] = [raw_blk[0]; BLK];
            } else {
                self.lane_base_blk[p_idx] = raw_blk;
            }
            return;
        }
        if !use_base || raw_uni != 0 {
            let base_v = if use_base {
                raw_blk[0]
            } else {
                self.base_params[p_idx]
            };
            let clamped = base_v.clamp(0.0, 1.0);
            let scaled = spec.scale_s1(clamped);
            self.effective_params[p_idx] = clamped;
            let np = self.param_specs.len();
            for lane in 0..4 {
                if lane * np + p_idx < self.effective_lanes.len() {
                    self.effective_lanes[lane * np + p_idx] = clamped;
                }
            }
            self.actual_params[p_idx] = scaled;
            if spec.is_v4 {
                self.regs_v4[spec.out_reg] = F64x4::splat(scaled);
                self.v4_blk[spec.out_reg][0] = scaled;
                self.v4_uni[spec.out_reg] = 1;
            } else {
                self.regs_s1[spec.out_reg] = scaled;
                self.s1_blk[spec.out_reg][0] = scaled;
                self.s1_uni[spec.out_reg] = 1;
            }
            return;
        }
        let mut last_clamped = 0.0;
        let mut last_scaled = 0.0;
        let mut first_bits = 0_u64;
        let mut same_scaled = true;
        for (f, &base_v) in raw_blk.iter().enumerate() {
            last_clamped = base_v.clamp(0.0, 1.0);
            last_scaled = spec.scale_s1(last_clamped);
            if f == 0 {
                first_bits = last_scaled.to_bits();
            } else if last_scaled.to_bits() != first_bits {
                same_scaled = false;
            }
            if spec.is_v4 {
                self.v4_blk[spec.out_reg][f] = last_scaled;
            } else {
                self.s1_blk[spec.out_reg][f] = last_scaled;
            }
        }
        self.effective_params[p_idx] = last_clamped;
        let np = self.param_specs.len();
        for lane in 0..4 {
            if lane * np + p_idx < self.effective_lanes.len() {
                self.effective_lanes[lane * np + p_idx] = last_clamped;
            }
        }
        self.actual_params[p_idx] = last_scaled;
        let u_val = if same_scaled { 2 } else { 0 };
        if spec.is_v4 {
            self.regs_v4[spec.out_reg] = F64x4::splat(last_scaled);
            self.v4_uni[spec.out_reg] = u_val;
        } else {
            self.regs_s1[spec.out_reg] = last_scaled;
            self.s1_uni[spec.out_reg] = u_val;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn exec_tick_stage_block16(
        &mut self,
        seg_idx: usize,
        sync_s1: &[usize],
        sync_v4: &[usize],
        out_s1: &[usize],
        out_v4: &[usize],
        is_tick: bool,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        if !(is_tick || !self.segments[seg_idx].initialized) {
            return;
        }
        for &r in sync_s1 {
            self.regs_s1[r] = self.s1_blk[r][0];
        }
        if !env.poly_sleeping {
            for &r in sync_v4 {
                self.regs_v4[r] = self.regs_v4[r].with_lane(env.active_lane, self.v4_blk[r][0]);
            }
        }
        if should_run_tick_segment(
            &mut self.segments[seg_idx],
            &self.regs_s1,
            &self.regs_v4,
            1,
            self.num_v4_per_group,
        ) {
            if env.has_kind2 {
                self.apply_ext_kind2_at(env.frame_start);
            }
            self.dispatch_segment(seg_idx, false, slab_store);
            for &r in out_s1 {
                self.s1_blk[r][0] = self.regs_s1[r];
                self.s1_uni[r] = 1;
            }
            for &r in out_v4 {
                self.v4_blk[r][0] = self.regs_v4[r].lane(env.active_lane);
                self.v4_uni[r] = 1;
            }
        }
    }

    fn commit_superword_outputs(&mut self, plan: &BlockPlan, env: BlockExecEnv) {
        if env.full_commit {
            for &r in &plan.written_s1 {
                self.regs_s1[r] = last_reg(&self.s1_blk, &self.s1_uni, r);
            }
            if !env.poly_sleeping {
                for &r in &plan.written_v4 {
                    self.regs_v4[r] = self.regs_v4[r]
                        .with_lane(env.active_lane, last_reg(&self.v4_blk, &self.v4_uni, r));
                }
            }
        } else if env.touches_end && self.end_sync_configured {
            for &r in &plan.end_sync_s1 {
                self.regs_s1[r] = last_reg(&self.s1_blk, &self.s1_uni, r);
            }
            if !env.poly_sleeping {
                for &r in &plan.end_sync_v4 {
                    self.regs_v4[r] = self.regs_v4[r]
                        .with_lane(env.active_lane, last_reg(&self.v4_blk, &self.v4_uni, r));
                }
            }
        }
        if let Some(r) = self.out_l_reg {
            mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
        }
        if let Some(r) = self.out_r_reg {
            mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
        }
        for f in 0..BLK {
            let af = env.frame_start + f;
            let l_val = self.out_l_reg.map_or(0.0, |r| self.s1_blk[r][f]);
            let r_val = self.out_r_reg.map_or(0.0, |r| self.s1_blk[r][f]);
            self.out_l_f64[af] = l_val;
            self.out_r_f64[af] = r_val;
            self.out_l[af] = l_val as f32;
            self.out_r[af] = r_val as f32;
        }

        if !self.watch_targets.is_empty() {
            self.capture_superword_watch_stream(env);
        }

        for &r in plan.cross_block_s1.iter().chain(plan.extra_cross_s1.iter()) {
            let last = last_reg(&self.s1_blk, &self.s1_uni, r);
            self.regs_s1[r] = last;
            self.s1_blk[r][0] = last;
            self.s1_uni[r] = 1;
        }
        if !env.poly_sleeping {
            for &r in plan.cross_block_v4.iter().chain(plan.extra_cross_v4.iter()) {
                let last = last_reg(&self.v4_blk, &self.v4_uni, r);
                self.regs_v4[r] = self.regs_v4[r].with_lane(env.active_lane, last);
                self.v4_blk[r][0] = last;
                self.v4_uni[r] = 1;
            }
        }
    }

    fn capture_superword_watch_stream(&mut self, env: BlockExecEnv) {
        let w_stride = self.watch_targets.len();
        let base0 = env.frame_start * w_stride;
        for (wi, &wt) in self.watch_targets.iter().enumerate() {
            let col_base = base0 + wi;
            match wt.kind {
                0 => {
                    if let Some(src) = self.s1_blk.get(wt.target) {
                        if self.s1_uni.get(wt.target).copied().unwrap_or(0) == 1 {
                            let val = src[0];
                            for f in 0..BLK {
                                self.watch_stream[col_base + f * w_stride] = val;
                            }
                        } else {
                            for (f, &val) in src.iter().enumerate() {
                                self.watch_stream[col_base + f * w_stride] = val;
                            }
                        }
                    } else {
                        for f in 0..BLK {
                            self.watch_stream[col_base + f * w_stride] = 0.0;
                        }
                    }
                }
                1 => {
                    let sub = wt.sub & 3;
                    if sub == env.active_lane && !env.poly_sleeping {
                        if let Some(src) = self.v4_blk.get(wt.target) {
                            if self.v4_uni.get(wt.target).copied().unwrap_or(0) == 1 {
                                let val = src[0];
                                for f in 0..BLK {
                                    self.watch_stream[col_base + f * w_stride] = val;
                                }
                            } else {
                                for (f, &val) in src.iter().enumerate() {
                                    self.watch_stream[col_base + f * w_stride] = val;
                                }
                            }
                        } else {
                            for f in 0..BLK {
                                self.watch_stream[col_base + f * w_stride] = 0.0;
                            }
                        }
                    } else {
                        let val = self.regs_v4.get(wt.target).map_or(0.0, |v| v.lane(sub));
                        for f in 0..BLK {
                            self.watch_stream[col_base + f * w_stride] = val;
                        }
                    }
                }
                2 => {
                    let val = self
                        .state_slots
                        .get(wt.target)
                        .and_then(|s| s.data.get(wt.sub))
                        .copied()
                        .unwrap_or(0.0);
                    for f in 0..BLK {
                        self.watch_stream[col_base + f * w_stride] = val;
                    }
                }
                _ => {
                    for f in 0..BLK {
                        self.watch_stream[col_base + f * w_stride] = 0.0;
                    }
                }
            }
        }
    }

    fn exec_superword_block(
        &mut self,
        plan: &BlockPlan,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        self.stream_ext_into_block16(env.frame_start, env.active_lane);
        let is_tick = self.param_dirty || (self.frame_counter & ((BLK as u64) - 1)) == 0;
        self.param_dirty = false;

        let (active_stages, active_ops) = if env.full_commit {
            (&plan.stages, &plan.sample_ops)
        } else if env.touches_end && self.end_sync_configured {
            (&plan.end_colored_stages, &plan.end_colored_ops)
        } else {
            (&plan.colored_stages, &plan.colored_ops)
        };

        for stage in active_stages {
            match stage {
                PlanStage::Tick {
                    seg_idx,
                    sync_s1,
                    sync_v4,
                    out_s1,
                    out_v4,
                } => {
                    self.exec_tick_stage_block16(
                        *seg_idx, sync_s1, sync_v4, out_s1, out_v4, is_tick, env, slab_store,
                    );
                }
                PlanStage::Sample { steps } => {
                    self.exec_step_list(steps, active_ops, env, slab_store);
                }
            }
        }

        if env.has_kind2 {
            self.apply_ext_kind2_at(env.frame_start + BLK - 1);
        }
        self.commit_superword_outputs(plan, env);
        self.frame_counter = self.frame_counter.wrapping_add(BLK as u64);
    }

    fn stream_multi_ext_shared(&mut self, frame_start: usize, active_mask: u8) {
        if self.ext_targets.is_empty() || frame_start >= self.ext_frames {
            return;
        }
        let stride = self.ext_targets.len();
        for i in 0..stride {
            let t = self.ext_targets[i];
            match t.kind {
                0 if t.target < self.s1_blk.len() => {
                    let (cur, u) = Self::stream_ext_col_into_blk(
                        &self.ext_stream,
                        self.ext_frames,
                        frame_start,
                        stride,
                        i,
                        self.regs_s1[t.target],
                        &mut self.s1_blk[t.target],
                    );
                    self.regs_s1[t.target] = cur;
                    self.s1_uni[t.target] = u;
                }
                1 if t.target < self.v4_blk.len() => {
                    let sub = t.sub & 3;
                    let af = if (active_mask >> sub) & 1 == 0 {
                        (frame_start + BLK - 1).min(self.ext_frames - 1)
                    } else {
                        frame_start
                    };
                    let val = self.ext_stream[af * stride + i];
                    self.regs_v4[t.target] = self.regs_v4[t.target].with_lane(sub, val);
                }
                3 if t.target < self.lane_baselines.len() => {
                    self.stream_ext_baseline_target(frame_start, stride, i, t.target, t.sub != 0);
                }
                _ => {}
            }
        }
    }

    fn stream_multi_ext_lane(&mut self, frame_start: usize, lane: usize) {
        if self.ext_targets.is_empty() || frame_start >= self.ext_frames {
            return;
        }
        let stride = self.ext_targets.len();
        for i in 0..stride {
            let t = self.ext_targets[i];
            if t.kind == 1 && (t.sub & 3) == lane && t.target < self.v4_blk.len() {
                let (cur, u) = Self::stream_ext_col_into_blk(
                    &self.ext_stream,
                    self.ext_frames,
                    frame_start,
                    stride,
                    i,
                    self.regs_v4[t.target].lane(lane),
                    &mut self.v4_blk[t.target],
                );
                self.regs_v4[t.target] = self.regs_v4[t.target].with_lane(lane, cur);
                self.v4_uni[t.target] = u;
            }
        }
    }

    fn capture_multi_watch_lane(&mut self, frame_start: usize, lane: usize, active: bool) {
        if self.watch_targets.is_empty() {
            return;
        }
        let w_stride = self.watch_targets.len();
        for (wi, &wt) in self.watch_targets.iter().enumerate() {
            if wt.kind == 1 && (wt.sub & 3) == lane {
                if active {
                    if self.v4_uni.get(wt.target).copied().unwrap_or(0) == 1 {
                        let v = self.v4_blk.get(wt.target).map_or(0.0, |b| b[0]);
                        for f in 0..BLK {
                            self.watch_stream[(frame_start + f) * w_stride + wi] = v;
                        }
                    } else {
                        for f in 0..BLK {
                            let v = self.v4_blk.get(wt.target).map_or(0.0, |b| b[f]);
                            self.watch_stream[(frame_start + f) * w_stride + wi] = v;
                        }
                    }
                } else {
                    let v = self.regs_v4.get(wt.target).map_or(0.0, |r| r.lane(lane));
                    for f in 0..BLK {
                        self.watch_stream[(frame_start + f) * w_stride + wi] = v;
                    }
                }
            }
        }
    }

    fn commit_multi_shared_outputs(&mut self, plan: &BlockPlan, env: BlockExecEnv) {
        if env.full_commit {
            for &r in &plan.written_s1 {
                self.regs_s1[r] = last_reg(&self.s1_blk, &self.s1_uni, r);
            }
        } else if env.touches_end && self.end_sync_configured {
            for &r in &plan.end_sync_s1 {
                self.regs_s1[r] = last_reg(&self.s1_blk, &self.s1_uni, r);
            }
        }
        if let Some(r) = self.out_l_reg {
            mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
        }
        if let Some(r) = self.out_r_reg {
            mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
        }
        for f in 0..BLK {
            let af = env.frame_start + f;
            let l_val = self.out_l_reg.map_or(0.0, |r| self.s1_blk[r][f]);
            let r_val = self.out_r_reg.map_or(0.0, |r| self.s1_blk[r][f]);
            self.out_l_f64[af] = l_val;
            self.out_r_f64[af] = r_val;
            self.out_l[af] = l_val as f32;
            self.out_r[af] = r_val as f32;
        }
        if !self.watch_targets.is_empty() {
            let w_stride = self.watch_targets.len();
            for (wi, &wt) in self.watch_targets.iter().enumerate() {
                if wt.kind == 0 {
                    if self.s1_uni.get(wt.target).copied().unwrap_or(0) == 1 {
                        let v = self.s1_blk.get(wt.target).map_or(0.0, |b| b[0]);
                        for f in 0..BLK {
                            self.watch_stream[(env.frame_start + f) * w_stride + wi] = v;
                        }
                    } else {
                        for f in 0..BLK {
                            let v = self.s1_blk.get(wt.target).map_or(0.0, |b| b[f]);
                            self.watch_stream[(env.frame_start + f) * w_stride + wi] = v;
                        }
                    }
                } else if wt.kind == 2 {
                    let v = self
                        .state_slots
                        .get(wt.target)
                        .and_then(|s| s.data.get(wt.sub))
                        .copied()
                        .unwrap_or(0.0);
                    for f in 0..BLK {
                        self.watch_stream[(env.frame_start + f) * w_stride + wi] = v;
                    }
                }
            }
        }
        for &r in plan.cross_block_s1.iter().chain(plan.extra_cross_s1.iter()) {
            let last = last_reg(&self.s1_blk, &self.s1_uni, r);
            self.regs_s1[r] = last;
            self.s1_blk[r][0] = last;
            self.s1_uni[r] = 1;
        }
    }

    fn run_multi_single_lane(
        &mut self,
        ctx: &MultiLaneCtx<'_>,
        accs: &mut [ReduceAcc],
        lane: usize,
        sync_idle_mods: bool,
    ) {
        for &r in ctx
            .plan
            .static_seed_v4
            .iter()
            .chain(ctx.plan.branch_seed_v4.iter())
            .chain(ctx.plan.extra_seed_v4.iter())
        {
            self.v4_blk[r][0] = self.regs_v4[r].lane(lane);
            self.v4_uni[r] = 1;
        }
        self.stream_multi_ext_lane(ctx.env.frame_start, lane);
        let lane_env = BlockExecEnv {
            active_lane: lane,
            poly_sleeping: false,
            sync_idle_mods,
            ..ctx.env
        };
        if !ctx.pre_tick_poly.is_empty() {
            self.exec_step_list(ctx.pre_tick_poly, ctx.ops, lane_env, ctx.slab_store);
        }
        for &r in ctx.tick_out_v4 {
            self.v4_blk[r][0] = self.regs_v4[r].lane(lane);
            self.v4_uni[r] = 1;
        }
        self.exec_step_list(ctx.steps, ctx.ops, lane_env, ctx.slab_store);
        for (ri, red) in ctx.reduces.iter().enumerate() {
            if self.v4_uni[red.src_v4] != 0 {
                accs[ri].fold_const(self.v4_blk[red.src_v4][0]);
            } else {
                accs[ri].fold_blk(&self.v4_blk[red.src_v4]);
            }
        }
        self.capture_multi_watch_lane(ctx.env.frame_start, lane, true);
        if ctx.env.full_commit {
            for &r in &ctx.plan.written_v4 {
                self.regs_v4[r] =
                    self.regs_v4[r].with_lane(lane, last_reg(&self.v4_blk, &self.v4_uni, r));
            }
        } else if ctx.env.touches_end && self.end_sync_configured {
            for &r in &ctx.plan.end_sync_v4 {
                self.regs_v4[r] =
                    self.regs_v4[r].with_lane(lane, last_reg(&self.v4_blk, &self.v4_uni, r));
            }
        }
        for &r in ctx
            .plan
            .cross_block_v4
            .iter()
            .chain(ctx.plan.extra_cross_v4.iter())
        {
            let last = last_reg(&self.v4_blk, &self.v4_uni, r);
            self.regs_v4[r] = self.regs_v4[r].with_lane(lane, last);
        }
    }

    fn exec_multi_tick_stages(
        &mut self,
        tick_stages: &[PlanStage],
        is_tick: bool,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        for stage in tick_stages {
            let PlanStage::Tick {
                seg_idx,
                sync_s1,
                out_s1,
                ..
            } = stage
            else {
                continue;
            };
            if !(is_tick || !self.segments[*seg_idx].initialized) {
                continue;
            }
            for &r in sync_s1 {
                self.regs_s1[r] = self.s1_blk[r][0];
            }
            if should_run_tick_segment(
                &mut self.segments[*seg_idx],
                &self.regs_s1,
                &self.regs_v4,
                1,
                self.num_v4_per_group,
            ) {
                if env.has_kind2 {
                    self.apply_ext_kind2_at(env.frame_start);
                }
                self.dispatch_segment(*seg_idx, false, slab_store);
                for &r in out_s1 {
                    self.s1_blk[r][0] = self.regs_s1[r];
                    self.s1_uni[r] = 1;
                }
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn sync_multi_pre_tick_poly(
        &mut self,
        plan: &BlockPlan,
        pre_tick_poly: &[BlockStep],
        tick_sync_v4: &[usize],
        ops: &[DecodedOp],
        active_mask: u8,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        let max_lanes = self.active_lanes.min(4);
        for lane in 0..max_lanes {
            if (active_mask >> lane) & 1 == 0 {
                continue;
            }
            for &r in plan
                .static_seed_v4
                .iter()
                .chain(plan.branch_seed_v4.iter())
                .chain(plan.extra_seed_v4.iter())
            {
                self.v4_blk[r][0] = self.regs_v4[r].lane(lane);
                self.v4_uni[r] = 1;
            }
            self.stream_multi_ext_lane(env.frame_start, lane);
            let lane_env = BlockExecEnv {
                active_lane: lane,
                poly_sleeping: false,
                sync_idle_mods: false,
                ..env
            };
            self.exec_step_list(pre_tick_poly, ops, lane_env, slab_store);
            for &r in tick_sync_v4 {
                self.regs_v4[r] = self.regs_v4[r].with_lane(lane, self.v4_blk[r][0]);
            }
        }
    }

    fn exec_multi_lane_block(
        &mut self,
        plan: &BlockPlan,
        active_mask: u8,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        let is_tick = self.param_dirty || (self.frame_counter & ((BLK as u64) - 1)) == 0;
        self.param_dirty = false;
        self.stream_multi_ext_shared(env.frame_start, active_mask);

        fn select_multi(
            p: &BlockPlan,
            full_commit: bool,
            use_end: bool,
        ) -> Option<&MultiLaneSplit> {
            if full_commit {
                p.uncolored_multi.as_ref()
            } else if use_end {
                p.end_colored_multi.as_ref()
            } else {
                p.colored_multi.as_ref()
            }
        }
        let use_end = env.touches_end && self.end_sync_configured;
        let ops: &[DecodedOp] = if env.full_commit {
            &plan.sample_ops
        } else if use_end {
            &plan.end_colored_ops
        } else {
            &plan.colored_ops
        };
        let Some(split) = select_multi(plan, env.full_commit, use_end) else {
            return;
        };
        if !split.pre_tick_shared.is_empty() {
            let pre_ts = split.pre_tick_shared.clone();
            self.exec_step_list(&pre_ts, ops, env, slab_store);
        }
        let split = select_multi(plan, env.full_commit, use_end).unwrap();
        if !split.tick_stages.is_empty() {
            let need_tick = is_tick
                || split.tick_stages.iter().any(|s| {
                    matches!(s, PlanStage::Tick { seg_idx, .. } if !self.segments[*seg_idx].initialized)
                });
            if need_tick && !split.pre_tick_poly.is_empty() && !split.tick_sync_v4.is_empty() {
                let pre_tp = split.pre_tick_poly.clone();
                let sync_v4 = split.tick_sync_v4.clone();
                self.sync_multi_pre_tick_poly(
                    plan,
                    &pre_tp,
                    &sync_v4,
                    ops,
                    active_mask,
                    env,
                    slab_store,
                );
            }
            let ticks = select_multi(plan, env.full_commit, use_end)
                .unwrap()
                .tick_stages
                .clone();
            self.exec_multi_tick_stages(&ticks, is_tick, env, slab_store);
            let split = select_multi(plan, env.full_commit, use_end).unwrap();
            self.exec_multi_lane_body(plan, split, ops, active_mask, env, slab_store);
            return;
        }
        self.exec_multi_lane_body(plan, split, ops, active_mask, env, slab_store);
    }

    fn exec_multi_lane_body(
        &mut self,
        plan: &BlockPlan,
        split: &MultiLaneSplit,
        ops: &[DecodedOp],
        active_mask: u8,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        if !split.pre_shared.is_empty() {
            self.exec_step_list(&split.pre_shared, ops, env, slab_store);
        }

        let mut accs = [ReduceAcc::default(); 8];
        let max_lanes = self.active_lanes.min(4);
        for lane in 0..max_lanes {
            if (active_mask >> lane) & 1 == 0 {
                for (ri, red) in split.reduces.iter().enumerate() {
                    accs[ri].fold_const(self.regs_v4[red.src_v4].lane(lane));
                }
                self.capture_multi_watch_lane(env.frame_start, lane, false);
            }
        }
        let lane_ctx = MultiLaneCtx {
            plan,
            pre_tick_poly: &split.pre_tick_poly,
            tick_out_v4: &split.tick_out_v4,
            steps: &split.poly_steps,
            ops,
            reduces: &split.reduces,
            env,
            slab_store,
        };
        let first_active = active_mask.trailing_zeros() as usize;
        for lane in 0..max_lanes {
            if (active_mask >> lane) & 1 != 0 {
                self.run_multi_single_lane(
                    &lane_ctx,
                    &mut accs[..split.reduces.len()],
                    lane,
                    lane == first_active,
                );
            }
        }
        for (ri, red) in split.reduces.iter().enumerate() {
            self.s1_blk[red.dst_s1] = accs[ri].finalize(self.active_lanes, red.method);
            tag_uniform_blk(&self.s1_blk, &mut self.s1_uni, red.dst_s1);
        }
        self.exec_step_list(&split.post_shared, ops, env, slab_store);
        if env.has_kind2 {
            self.apply_ext_kind2_at(env.frame_start + BLK - 1);
        }
        self.commit_multi_shared_outputs(plan, env);
        self.frame_counter = self.frame_counter.wrapping_add(BLK as u64);
    }

    fn exec_step_list(
        &mut self,
        steps: &[BlockStep],
        sample_ops: &[DecodedOp],
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        for step in steps {
            match step {
                BlockStep::EvalModParam {
                    mp_idx,
                    src_from_prev,
                    side_from_prev,
                } => {
                    self.exec_mod_param_block16(*mp_idx, src_from_prev, side_from_prev, env);
                }
                BlockStep::SingleOp(op) => {
                    if !(env.poly_sleeping && is_v4_domain_op(*op)) {
                        self.exec_single_op_block16(*op, env, slab_store);
                    }
                }
                BlockStep::VecBatch(batch) => {
                    let mut ctx = fast_rec::RecBlockCtx {
                        s1_blk: &mut self.s1_blk,
                        s1_uni: &mut self.s1_uni,
                        v4_blk: &mut self.v4_blk,
                        v4_uni: &mut self.v4_uni,
                        regs_v4: &self.regs_v4,
                        states: &mut self.state_slots,
                        arena: &self.solver_arena,
                        ext_kind2_cols: &self.ext_kind2_cols,
                        ext_kind2_slots: &self.ext_kind2_slots,
                        ext_stride: self.ext_targets.len(),
                        ext_stream: &self.ext_stream,
                        ext_frames: self.ext_frames,
                        frame_start: env.frame_start,
                        active_lane: env.active_lane,
                        poly_sleeping: env.poly_sleeping,
                        full_commit: env.full_commit,
                        has_kind2: env.has_kind2,
                    };
                    fast_rec::exec_flat_vec_batch(batch, &mut ctx);
                }
                BlockStep::DelayRead16 {
                    poly,
                    slot,
                    cap,
                    lag,
                    interp,
                    dst,
                } => {
                    if !(*poly && env.poly_sleeping) {
                        self.exec_delay_read_block16(*poly, *slot, *cap, *lag, *interp, *dst, env);
                        if *poly {
                            self.v4_uni[*dst] = 0;
                        } else {
                            self.s1_uni[*dst] = 0;
                        }
                    }
                }
                BlockStep::DelayWrite16 {
                    poly,
                    slot,
                    cap,
                    src,
                } => {
                    if !(*poly && env.poly_sleeping) {
                        if *poly {
                            mat_reg(&mut self.v4_blk, &mut self.v4_uni, *src);
                        } else {
                            mat_reg(&mut self.s1_blk, &mut self.s1_uni, *src);
                        }
                        self.exec_delay_write_block16(*poly, *slot, *cap, *src, env);
                    }
                }
                BlockStep::UniformBranch {
                    lhs,
                    rhs,
                    start,
                    end,
                    then_steps,
                    else_steps,
                } => {
                    let first_jump = should_jump_le(self.s1_blk[*lhs][0], self.s1_blk[*rhs][0]);
                    let uniform = if self.s1_uni[*lhs] != 0 && self.s1_uni[*rhs] != 0 {
                        true
                    } else {
                        mat_reg(&mut self.s1_blk, &mut self.s1_uni, *lhs);
                        mat_reg(&mut self.s1_blk, &mut self.s1_uni, *rhs);
                        (1..BLK).all(|f| {
                            should_jump_le(self.s1_blk[*lhs][f], self.s1_blk[*rhs][f]) == first_jump
                        })
                    };
                    if uniform {
                        let branch = if first_jump { else_steps } else { then_steps };
                        self.exec_step_list(branch, sample_ops, env, slab_store);
                    } else {
                        self.exec_recurrence_slice(&sample_ops[*start..=*end], env, slab_store);
                    }
                }
                BlockStep::GuardedDelay {
                    checks,
                    fast_steps,
                    start,
                    end,
                } => {
                    if self.delay_lags_in_fast_range(checks, env.poly_sleeping) {
                        self.exec_step_list(fast_steps, sample_ops, env, slab_store);
                    } else {
                        self.exec_recurrence_slice(&sample_ops[*start..=*end], env, slab_store);
                    }
                }
                BlockStep::Recurrence {
                    start,
                    end,
                    compiled,
                } => {
                    let handled = if let Some(rec) = compiled {
                        let mut ctx = fast_rec::RecBlockCtx {
                            s1_blk: &mut self.s1_blk,
                            s1_uni: &mut self.s1_uni,
                            v4_blk: &mut self.v4_blk,
                            v4_uni: &mut self.v4_uni,
                            regs_v4: &self.regs_v4,
                            states: &mut self.state_slots,
                            arena: &self.solver_arena,
                            ext_kind2_cols: &self.ext_kind2_cols,
                            ext_kind2_slots: &self.ext_kind2_slots,
                            ext_stride: self.ext_targets.len(),
                            ext_stream: &self.ext_stream,
                            ext_frames: self.ext_frames,
                            frame_start: env.frame_start,
                            active_lane: env.active_lane,
                            poly_sleeping: env.poly_sleeping,
                            full_commit: env.full_commit,
                            has_kind2: env.has_kind2,
                        };
                        fast_rec::exec_compiled_rec(
                            rec,
                            &mut self.rec_loc,
                            &mut self.rec_seeds,
                            &mut ctx,
                        )
                    } else {
                        false
                    };
                    if !handled {
                        self.exec_recurrence_slice(&sample_ops[*start..=*end], env, slab_store);
                    }
                }
            }
        }
    }

    fn sync_idle_mod_lanes(&mut self, mp_idx: usize, side_from_prev: &[bool]) {
        let p_idx = self.modulated_params[mp_idx].param_idx;
        let spec = self.param_specs[p_idx];
        if !spec.is_v4 || self.active_lanes <= 1 {
            return;
        }
        let max_sub = self.active_lanes.min(4);
        let active_bits = (((1_u8 << max_sub) - 1) & !(self.lane_idle_mask as u8)) & 0xf;
        let mon_sub = self.monitor_lane.min(self.active_lanes - 1) & 3;
        let route_count = self.modulated_params[mp_idx].routes.len();
        let np = self.param_specs.len();

        for sub in 0..4_usize {
            if (active_bits >> sub) & 1 != 0 {
                continue;
            }
            let mut sums = self.lane_base_blk[p_idx];
            for (ri, &side_prev) in side_from_prev.iter().enumerate().take(route_count) {
                let r = self.modulated_params[mp_idx].routes[ri].clone();
                let depth = self.mod_depths[r.mod_idx];
                let mut sm = self.mod_smooth[r.mod_idx * self.num_groups].lane(sub);
                let mut last_delta = 0.0;
                let init_side = if !r.has_side {
                    1.0
                } else if r.side_is_v4 {
                    self.regs_v4[r.side_reg].lane(sub)
                } else {
                    self.regs_s1[r.side_reg]
                };
                for (f, sum_slot) in sums.iter_mut().enumerate() {
                    let src = if r.src_is_v4 {
                        self.regs_v4[r.src_reg].lane(sub)
                    } else {
                        self.s1_blk[r.src_reg][f]
                    };
                    let scale = if !r.has_side {
                        1.0
                    } else {
                        let s_raw = if r.side_is_v4 {
                            self.regs_v4[r.side_reg].lane(sub)
                        } else if side_prev && f == 0 {
                            init_side
                        } else if side_prev {
                            self.s1_blk[r.side_reg][f - 1]
                        } else {
                            self.s1_blk[r.side_reg][f]
                        };
                        eval_sidechain_scalar(&r, s_raw)
                    };
                    let resp = eval_mod_response_s1(src, &r);
                    sm += r.alpha * (resp - sm);
                    last_delta = depth * scale * sm;
                    *sum_slot += last_delta;
                }
                let sm_idx = r.mod_idx * self.num_groups;
                self.mod_smooth[sm_idx] = self.mod_smooth[sm_idx].with_lane(sub, sm);
                if sub == mon_sub {
                    self.mod_activity[r.mod_idx] = last_delta;
                }
            }
            let last_clamped = sums[BLK - 1].clamp(0.0, 1.0);
            let last_scaled = spec.scale_s1(last_clamped);
            self.regs_v4[spec.out_reg] = self.regs_v4[spec.out_reg].with_lane(sub, last_scaled);
            self.effective_lanes[sub * np + p_idx] = last_clamped;
            if sub == mon_sub {
                self.effective_params[p_idx] = last_clamped;
                self.actual_params[p_idx] = last_scaled;
            }
        }
    }

    fn materialize_mod_route_inputs(&mut self, mp_idx: usize) {
        let route_count = self.modulated_params[mp_idx].routes.len();
        for ri in 0..route_count {
            let r = &self.modulated_params[mp_idx].routes[ri];
            if r.src_is_v4 {
                mat_reg(&mut self.v4_blk, &mut self.v4_uni, r.src_reg);
            } else {
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, r.src_reg);
            }
            if r.has_side {
                if r.side_is_v4 {
                    mat_reg(&mut self.v4_blk, &mut self.v4_uni, r.side_reg);
                } else {
                    mat_reg(&mut self.s1_blk, &mut self.s1_uni, r.side_reg);
                }
            }
        }
    }

    fn scale_mod_sums_block16(
        spec: crate::vm::ParamSpec,
        sums: &[f64; BLK],
        out_blk: &mut [f64; BLK],
    ) -> (f64, f64, u8) {
        let mut last_clamped = 0.0;
        let mut last_scaled = 0.0;
        if unsafe { crate::rec_kernels::is_uniform16(sums.as_ptr()) } {
            last_clamped = sums[0].clamp(0.0, 1.0);
            last_scaled = spec.scale_s1(last_clamped);
            *out_blk = [last_scaled; BLK];
            return (last_clamped, last_scaled, 2);
        }
        if spec.taper as u32 == TAPER_LOG && !spec.round_int {
            let ratio = (spec.max / spec.min.max(1e-30)).max(1e-30);
            let log2_ratio = math::log2_s(ratio.max(1e-300));
            for f in 0..BLK {
                last_clamped = sums[f].clamp(0.0, 1.0);
                last_scaled = if last_clamped == 0.0 {
                    spec.min
                } else if last_clamped == 1.0 {
                    spec.min * ratio
                } else {
                    spec.min * math::exp2_s(last_clamped * log2_ratio)
                };
                out_blk[f] = last_scaled;
            }
        } else {
            for f in 0..BLK {
                last_clamped = sums[f].clamp(0.0, 1.0);
                last_scaled = spec.scale_s1(last_clamped);
                out_blk[f] = last_scaled;
            }
        }
        (last_clamped, last_scaled, 0)
    }

    fn exec_mod_param_block16(
        &mut self,
        mp_idx: usize,
        src_from_prev: &[bool],
        side_from_prev: &[bool],
        env: BlockExecEnv,
    ) {
        let p_idx = self.modulated_params[mp_idx].param_idx;
        let spec = self.param_specs[p_idx];
        if env.poly_sleeping && spec.is_v4 {
            return;
        }
        let active_lane = env.active_lane;
        self.materialize_mod_route_inputs(mp_idx);
        if env.sync_idle_mods {
            self.sync_idle_mod_lanes(mp_idx, side_from_prev);
        }
        let mon_sub = if self.active_lanes > 1 && spec.is_v4 {
            self.monitor_lane.min(self.active_lanes - 1) & 3
        } else {
            active_lane
        };
        let mut sums = self.lane_base_blk[p_idx];
        let route_count = self.modulated_params[mp_idx].routes.len();
        for ri in 0..route_count {
            let r = self.modulated_params[mp_idx].routes[ri].clone();
            let depth = self.mod_depths[r.mod_idx];
            let mut sm = self.mod_smooth[r.mod_idx * self.num_groups].lane(active_lane);
            let mut last_delta = 0.0;
            let from_prev = src_from_prev[ri];
            let side_prev = side_from_prev[ri];
            let init_src = if r.src_is_v4 {
                self.regs_v4[r.src_reg].lane(active_lane)
            } else {
                self.regs_s1[r.src_reg]
            };
            let init_side = if r.has_side {
                if r.side_is_v4 {
                    self.regs_v4[r.side_reg].lane(active_lane)
                } else {
                    self.regs_s1[r.side_reg]
                }
            } else {
                1.0
            };
            for (f, sum_slot) in sums.iter_mut().enumerate() {
                let src = if from_prev && f == 0 {
                    init_src
                } else {
                    let idx = if from_prev { f - 1 } else { f };
                    if r.src_is_v4 {
                        self.v4_blk[r.src_reg][idx]
                    } else {
                        self.s1_blk[r.src_reg][idx]
                    }
                };
                let scale = if !r.has_side {
                    1.0
                } else {
                    let s_raw = if side_prev && f == 0 {
                        init_side
                    } else {
                        let idx = if side_prev { f - 1 } else { f };
                        if r.side_is_v4 {
                            self.v4_blk[r.side_reg][idx]
                        } else {
                            self.s1_blk[r.side_reg][idx]
                        }
                    };
                    eval_sidechain_scalar(&r, s_raw)
                };
                let resp = eval_mod_response_s1(src, &r);
                sm += r.alpha * (resp - sm);
                last_delta = depth * scale * sm;
                *sum_slot += last_delta;
            }
            let sm_idx = r.mod_idx * self.num_groups;
            self.mod_smooth[sm_idx] = self.mod_smooth[sm_idx].with_lane(active_lane, sm);
            if active_lane == mon_sub || !spec.is_v4 {
                self.mod_activity[r.mod_idx] = last_delta;
            }
        }
        let out_blk = if spec.is_v4 {
            &mut self.v4_blk[spec.out_reg]
        } else {
            &mut self.s1_blk[spec.out_reg]
        };
        let (last_clamped, last_scaled, u_val) = Self::scale_mod_sums_block16(spec, &sums, out_blk);
        if spec.is_v4 {
            self.v4_uni[spec.out_reg] = u_val;
            self.regs_v4[spec.out_reg] =
                self.regs_v4[spec.out_reg].with_lane(active_lane, last_scaled);
        } else {
            self.s1_uni[spec.out_reg] = u_val;
            self.regs_s1[spec.out_reg] = last_scaled;
        }
        let np = self.param_specs.len();
        self.effective_lanes[active_lane * np + p_idx] = last_clamped;
        if active_lane == mon_sub || !spec.is_v4 {
            self.effective_params[p_idx] = last_clamped;
            self.actual_params[p_idx] = last_scaled;
        }
    }

    fn exec_single_op_block16(
        &mut self,
        op: DecodedOp,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        let lane = env.active_lane;
        match op {
            DecodedOp::ConstV4 { dst, val } => {
                self.v4_blk[dst][0] = val;
                self.v4_uni[dst] = 1;
            }
            DecodedOp::ConstS1 { dst, val } => {
                self.s1_blk[dst][0] = val;
                self.s1_uni[dst] = 1;
            }
            DecodedOp::VoiceIndexV4 { dst } => {
                self.v4_blk[dst][0] = lane as f64;
                self.v4_uni[dst] = 1;
            }
            DecodedOp::SplatS1ToV4 { src, dst } => {
                if self.s1_uni[src] != 0 {
                    self.v4_blk[dst][0] = self.s1_blk[src][0];
                    self.v4_uni[dst] = 1;
                } else {
                    self.v4_blk[dst] = self.s1_blk[src];
                    self.v4_uni[dst] = 0;
                }
            }
            DecodedOp::WriteLaneFromS1 {
                src,
                lane: req_lane,
                dst,
            } => {
                if req_lane == lane {
                    if self.s1_uni[src] != 0 {
                        self.v4_blk[dst][0] = self.s1_blk[src][0];
                        self.v4_uni[dst] = 1;
                    } else {
                        self.v4_blk[dst] = self.s1_blk[src];
                        self.v4_uni[dst] = 0;
                    }
                } else {
                    let v = last_reg(&self.s1_blk, &self.s1_uni, src);
                    self.regs_v4[dst] = self.regs_v4[dst].with_lane(req_lane, v);
                }
            }
            DecodedOp::ExtractLaneToS1 {
                src,
                lane: req_lane,
                dst,
            } => {
                if req_lane == lane && !env.poly_sleeping {
                    if self.v4_uni[src] != 0 {
                        self.s1_blk[dst][0] = self.v4_blk[src][0];
                        self.s1_uni[dst] = 1;
                    } else {
                        self.s1_blk[dst] = self.v4_blk[src];
                        self.s1_uni[dst] = 0;
                    }
                } else {
                    self.s1_blk[dst][0] = self.regs_v4[src].lane(req_lane);
                    self.s1_uni[dst] = 1;
                }
            }
            DecodedOp::ReduceV4ToS1 { src, method, dst } => {
                if env.poly_sleeping || self.v4_uni[src] != 0 {
                    let v0 = if env.poly_sleeping {
                        self.regs_v4[src].lane(lane)
                    } else {
                        self.v4_blk[src][0]
                    };
                    self.s1_blk[dst][0] = reduce_single_lane_scalar(
                        v0,
                        self.regs_v4[src],
                        lane,
                        self.active_lanes,
                        method,
                    );
                    self.s1_uni[dst] = 1;
                } else {
                    self.s1_blk[dst] = reduce_single_lane_blk16(
                        &self.v4_blk[src],
                        self.regs_v4[src],
                        lane,
                        self.active_lanes,
                        method,
                    );
                    self.s1_uni[dst] = 0;
                }
            }
            DecodedOp::StateReadV4 { slot, offset, dst } => {
                let per_lane = self.state_slots[slot].group_stride >> 2;
                self.v4_blk[dst][0] = self.state_slots[slot].data[lane * per_lane + offset];
                self.v4_uni[dst] = 1;
            }
            DecodedOp::StateWriteV4 { slot, offset, src } => {
                let per_lane = self.state_slots[slot].group_stride >> 2;
                self.state_slots[slot].data[lane * per_lane + offset] =
                    last_reg(&self.v4_blk, &self.v4_uni, src);
            }
            DecodedOp::StateReadS1 { slot, offset, dst } => {
                if env.has_kind2 && self.ext_kind2_slots.get(slot).copied().unwrap_or(false) {
                    for f in 0..BLK {
                        self.apply_ext_kind2_at(env.frame_start + f);
                        self.s1_blk[dst][f] = self.state_slots[slot].data[offset];
                    }
                    tag_uniform_blk(&self.s1_blk, &mut self.s1_uni, dst);
                } else {
                    self.s1_blk[dst][0] = self.state_slots[slot].data[offset];
                    self.s1_uni[dst] = 1;
                }
            }
            DecodedOp::StateWriteS1 { slot, offset, src } => {
                self.state_slots[slot].data[offset] = last_reg(&self.s1_blk, &self.s1_uni, src);
            }
            DecodedOp::StateIndexReadV4 {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let tbl = &self.state_slots[slot].data[base..base + max_len];
                let max_i = (max_len - 1) as isize;
                if self.v4_uni[idx] != 0 {
                    let k = (math::floor_s(self.v4_blk[idx][0]) as isize).clamp(0, max_i) as usize;
                    self.v4_blk[dst][0] = tbl[k];
                    self.v4_uni[dst] = 1;
                } else {
                    let idxs = self.v4_blk[idx];
                    let mut out = [0.0; BLK];
                    for f in 0..BLK {
                        let k = (math::floor_s(idxs[f]) as isize).clamp(0, max_i) as usize;
                        out[f] = tbl[k];
                    }
                    self.v4_blk[dst] = out;
                    self.v4_uni[dst] = 0;
                }
            }
            DecodedOp::StateIndexReadS1 {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let tbl = &self.state_slots[slot].data[base..base + max_len];
                let max_i = (max_len - 1) as isize;
                if self.s1_uni[idx] != 0 {
                    let k = (math::floor_s(self.s1_blk[idx][0]) as isize).clamp(0, max_i) as usize;
                    self.s1_blk[dst][0] = tbl[k];
                    self.s1_uni[dst] = 1;
                } else {
                    let idxs = self.s1_blk[idx];
                    let mut out = [0.0; BLK];
                    for f in 0..BLK {
                        let k = (math::floor_s(idxs[f]) as isize).clamp(0, max_i) as usize;
                        out[f] = tbl[k];
                    }
                    self.s1_blk[dst] = out;
                    self.s1_uni[dst] = 0;
                }
            }
            DecodedOp::StateIndexWriteS1 {
                slot,
                base,
                max_len,
                idx,
                src,
            } => {
                let max_i = (max_len - 1) as isize;
                if self.s1_uni[idx] != 0 && self.s1_uni[src] != 0 {
                    let k = (math::floor_s(self.s1_blk[idx][0]) as isize).clamp(0, max_i) as usize;
                    self.state_slots[slot].data[base + k] = self.s1_blk[src][0];
                } else {
                    mat_reg(&mut self.s1_blk, &mut self.s1_uni, idx);
                    mat_reg(&mut self.s1_blk, &mut self.s1_uni, src);
                    for f in 0..BLK {
                        let k =
                            (math::floor_s(self.s1_blk[idx][f]) as isize).clamp(0, max_i) as usize;
                        self.state_slots[slot].data[base + k] = self.s1_blk[src][f];
                    }
                }
            }
            DecodedOp::NoiseBipolarV4 { slot, offset, dst } => {
                let off = offset + lane;
                let raw = self.state_slots[slot].data[off].to_bits();
                let mut seed = if raw == 0 {
                    0x9E37_79B9_7F4A_7C15_u64.wrapping_add((lane as u64) * 2) | 1
                } else {
                    raw
                };
                for out in &mut self.v4_blk[dst] {
                    *out = xorshift64_bipolar_s(&mut seed);
                }
                self.v4_uni[dst] = 0;
                self.state_slots[slot].data[off] = f64::from_bits(seed);
            }
            DecodedOp::NoiseBipolarS1 { slot, offset, dst } => {
                let raw = self.state_slots[slot].data[offset].to_bits();
                let mut seed = if raw == 0 { 0x9E37_79B9_7F4A_7C15 } else { raw };
                for out in &mut self.s1_blk[dst] {
                    *out = xorshift64_bipolar_s(&mut seed);
                }
                self.s1_uni[dst] = 0;
                self.state_slots[slot].data[offset] = f64::from_bits(seed);
            }
            DecodedOp::UnaryV4 { kind, src, dst } => {
                mat_reg(&mut self.v4_blk, &mut self.v4_uni, src);
                unary_blk_in_place(&mut self.v4_blk, kind, src, dst);
                self.v4_uni[dst] = 0;
            }
            DecodedOp::UnaryS1 { kind, src, dst } => {
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, src);
                unary_blk_in_place(&mut self.s1_blk, kind, src, dst);
                self.s1_uni[dst] = 0;
            }
            DecodedOp::BinaryV4 {
                kind,
                lhs,
                rhs,
                dst,
            } => {
                mat_reg(&mut self.v4_blk, &mut self.v4_uni, lhs);
                mat_reg(&mut self.v4_blk, &mut self.v4_uni, rhs);
                binary_blk_in_place(&mut self.v4_blk, kind, lhs, rhs, dst);
                self.v4_uni[dst] = 0;
            }
            DecodedOp::BinaryS1 {
                kind,
                lhs,
                rhs,
                dst,
            } => {
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, lhs);
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, rhs);
                binary_blk_in_place(&mut self.s1_blk, kind, lhs, rhs, dst);
                self.s1_uni[dst] = 0;
            }
            DecodedOp::TernaryV4 { kind, a, b, c, dst } => {
                for r in [a, b, c] {
                    mat_reg(&mut self.v4_blk, &mut self.v4_uni, r);
                }
                ternary_blk_in_place(&mut self.v4_blk, kind, a, b, c, dst);
                self.v4_uni[dst] = 0;
            }
            DecodedOp::TernaryS1 { kind, a, b, c, dst } => {
                for r in [a, b, c] {
                    mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
                }
                ternary_blk_in_place(&mut self.s1_blk, kind, a, b, c, dst);
                self.s1_uni[dst] = 0;
            }
            DecodedOp::SelectV4 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            } => {
                for r in [lhs, rhs, t, f] {
                    mat_reg(&mut self.v4_blk, &mut self.v4_uni, r);
                }
                select_blk_in_place(&mut self.v4_blk, cmp, lhs, rhs, t, f, dst);
                self.v4_uni[dst] = 0;
            }
            DecodedOp::SelectS1 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            } => {
                for r in [lhs, rhs, t, f] {
                    mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
                }
                select_blk_in_place(&mut self.s1_blk, cmp, lhs, rhs, t, f, dst);
                self.s1_uni[dst] = 0;
            }
            DecodedOp::Solver(sop) => {
                self.exec_solver_block16(sop, env, slab_store);
            }
            DecodedOp::JumpIfLeS1 { .. } | DecodedOp::Jump { .. } => {}
        }
    }

    fn exec_svf_zdf_block16(&mut self, poly: bool, idx: usize, env: BlockExecEnv) {
        let d = self.solver_arena.svf_zdfs[idx];
        let (params_uni, clean_fast, cut_uni, x_zero) = {
            let (b, u) = if poly {
                (&mut self.v4_blk, &mut self.v4_uni)
            } else {
                (&mut self.s1_blk, &mut self.s1_uni)
            };
            let c_uni = u[d.cut] != 0;
            let base_uni = u[d.res] != 0 && u[d.mode] != 0 && u[d.circuit] != 0;
            let p_uni = c_uni && base_uni && u[d.warmth] != 0;
            let clean = base_uni && b[d.circuit][0] < -0.5;
            let xz = u[d.x] != 0 && b[d.x][0] == 0.0;
            mat_reg(b, u, d.x);
            if clean {
                if !c_uni {
                    mat_reg(b, u, d.cut);
                }
            } else if !p_uni {
                for r in [d.cut, d.res, d.mode, d.circuit, d.warmth] {
                    mat_reg(b, u, r);
                }
            }
            (p_uni, clean, c_uni, xz)
        };
        let off = if poly {
            d.offset + env.active_lane * filters::SVF_ZDF_STRIDE
        } else {
            d.offset
        };
        let st = &mut self.state_slots[d.slot].data[off..off + filters::SVF_ZDF_STRIDE];
        let src_ref = if poly { &self.v4_blk } else { &self.s1_blk };
        let xs = src_ref[d.x];
        let mut o_out = [0.0; BLK];
        let mut o_hi = [0.0; BLK];
        let mut o_bp = [0.0; BLK];
        let mut o_nt = [0.0; BLK];
        let always_aux = d.aux_used || d.aux_watched;
        if clean_fast {
            filters::eval_clean_svf_block16(
                st,
                self.sample_rate,
                &xs,
                x_zero,
                &src_ref[d.cut],
                cut_uni,
                src_ref[d.res][0],
                src_ref[d.mode][0],
                always_aux,
                env.touches_end,
                &mut o_out,
                &mut o_hi,
                &mut o_bp,
                &mut o_nt,
            );
        } else if params_uni {
            filters::eval_svf_zdf_block16_uniform(
                st,
                self.sample_rate,
                &xs,
                x_zero,
                src_ref[d.cut][0],
                src_ref[d.res][0],
                src_ref[d.mode][0],
                src_ref[d.circuit][0],
                src_ref[d.warmth][0],
                always_aux,
                env.touches_end,
                &mut o_out,
                &mut o_hi,
                &mut o_bp,
                &mut o_nt,
            );
        } else {
            let cs = src_ref[d.cut];
            let rs = src_ref[d.res];
            let ms = src_ref[d.mode];
            let cirs = src_ref[d.circuit];
            let ws = src_ref[d.warmth];
            for f in 0..BLK {
                let need_aux = always_aux || (env.touches_end && f + 1 == BLK);
                let (out, hi, bp, nt) = filters::eval_svf_zdf_lane(
                    st,
                    self.sample_rate,
                    filters::SvfZdfInputs {
                        x: xs[f],
                        cut_hz: cs[f],
                        res_raw: rs[f],
                        mode_f: ms[f],
                        circuit_f: cirs[f],
                        warmth_f: ws[f],
                    },
                    need_aux,
                );
                o_out[f] = out;
                if need_aux {
                    o_hi[f] = hi;
                    o_bp[f] = bp;
                    o_nt[f] = nt;
                }
            }
        }
        let (dst_ref, u_ref) = if poly {
            (&mut self.v4_blk, &mut self.v4_uni)
        } else {
            (&mut self.s1_blk, &mut self.s1_uni)
        };
        dst_ref[d.dst_out] = o_out;
        tag_uniform_blk(dst_ref, u_ref, d.dst_out);
        if always_aux || env.touches_end {
            dst_ref[d.dst_high] = o_hi;
            dst_ref[d.dst_band] = o_bp;
            dst_ref[d.dst_notch] = o_nt;
            u_ref[d.dst_high] = 0;
            u_ref[d.dst_band] = 0;
            u_ref[d.dst_notch] = 0;
        }
    }

    fn exec_biquad_block16(&mut self, poly: bool, idx: usize, lane: usize) {
        let d = self.solver_arena.biquads[idx];
        if poly {
            for r in [d.x, d.b0, d.b1, d.b2, d.a1, d.a2] {
                mat_reg(&mut self.v4_blk, &mut self.v4_uni, r);
            }
        } else {
            for r in [d.x, d.b0, d.b1, d.b2, d.a1, d.a2] {
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
            }
        }
        let src_ref = if poly { &self.v4_blk } else { &self.s1_blk };
        let xs = src_ref[d.x];
        let b0s = src_ref[d.b0];
        let b1s = src_ref[d.b1];
        let b2s = src_ref[d.b2];
        let a1s = src_ref[d.a1];
        let a2s = src_ref[d.a2];
        let mut out = [0.0; BLK];
        let (i0, i1, len) = if poly { (lane, 4 + lane, 8) } else { (0, 1, 2) };
        let z = &mut self.state_slots[d.slot].data[d.offset..d.offset + len];
        let mut z0 = z[i0];
        let mut z1 = z[i1];
        for (f, slot) in out.iter_mut().enumerate() {
            let x = xs[f];
            let y = b0s[f] * x + z0;
            z0 = b1s[f] * x - a1s[f] * y + z1;
            z1 = b2s[f] * x - a2s[f] * y;
            *slot = y;
        }
        z[i0] = z0;
        z[i1] = z1;
        if poly {
            self.v4_blk[d.dst] = out;
            self.v4_uni[d.dst] = 0;
        } else {
            self.s1_blk[d.dst] = out;
            self.s1_uni[d.dst] = 0;
        }
    }

    fn exec_fdn8_block16(&mut self, poly: bool, idx: usize, lane: usize) {
        let d = self.solver_arena.fdn8s[idx];
        if poly {
            for r in [d.in_l, d.in_r, d.pre_ms, d.decay_s, d.damp_alpha, d.width] {
                mat_reg(&mut self.v4_blk, &mut self.v4_uni, r);
            }
        } else {
            for r in [d.in_l, d.in_r, d.pre_ms, d.decay_s, d.damp_alpha, d.width] {
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
            }
        }
        let (off, per_lane) = if poly {
            let pl = self.state_slots[d.slot].group_stride / 4;
            (lane * pl, pl)
        } else {
            (0, self.state_slots[d.slot].data.len())
        };
        let st = &mut self.state_slots[d.slot].data[off..off + per_lane];
        let src_ref = if poly { &self.v4_blk } else { &self.s1_blk };
        let ls = src_ref[d.in_l];
        let rs = src_ref[d.in_r];
        let ps = src_ref[d.pre_ms];
        let ds = src_ref[d.decay_s];
        let as_arr = src_ref[d.damp_alpha];
        let ws = src_ref[d.width];
        let mut ol = [0.0; BLK];
        let mut or_arr = [0.0; BLK];
        delays::step_fdn8_block16(
            st,
            self.sample_rate,
            &self.fdn8_layout,
            &ls,
            &rs,
            &ps,
            &ds,
            &as_arr,
            &ws,
            &mut ol,
            &mut or_arr,
        );
        if poly {
            self.v4_blk[d.out_l] = ol;
            self.v4_blk[d.out_r] = or_arr;
            self.v4_uni[d.out_l] = 0;
            self.v4_uni[d.out_r] = 0;
        } else {
            self.s1_blk[d.out_l] = ol;
            self.s1_blk[d.out_r] = or_arr;
            self.s1_uni[d.out_l] = 0;
            self.s1_uni[d.out_r] = 0;
        }
    }

    fn exec_table_lerp_block16(
        &mut self,
        poly: bool,
        table_slot: usize,
        offset: usize,
        len: usize,
        pos: usize,
        dst: usize,
    ) {
        let tbl = &self.state_slots[table_slot].data[offset..offset + len];
        let (b, u) = if poly {
            (&mut self.v4_blk, &mut self.v4_uni)
        } else {
            (&mut self.s1_blk, &mut self.s1_uni)
        };
        if u[pos] != 0 {
            let y = delays::table_lerp(tbl, b[pos][0]);
            b[dst][0] = y;
            u[dst] = 1;
            return;
        }
        let p_blk = b[pos];
        let mut out = [0.0; BLK];
        for (f, slot) in out.iter_mut().enumerate() {
            *slot = delays::table_lerp(tbl, p_blk[f]);
        }
        b[dst] = out;
        u[dst] = 0;
    }

    fn exec_piecewise_curve_block16(
        &mut self,
        poly: bool,
        table_slot: usize,
        count: usize,
        x: usize,
        dst: usize,
    ) {
        let tbl = &self.state_slots[table_slot].data[..count * 3];
        let (b, u) = if poly {
            (&mut self.v4_blk, &mut self.v4_uni)
        } else {
            (&mut self.s1_blk, &mut self.s1_uni)
        };
        if u[x] != 0 {
            let y = delays::piecewise_curve(tbl, count, b[x][0]);
            b[dst][0] = y;
            u[dst] = 1;
            return;
        }
        let x_blk = b[x];
        let mut out = [0.0; BLK];
        for (f, slot) in out.iter_mut().enumerate() {
            *slot = delays::piecewise_curve(tbl, count, x_blk[f]);
        }
        b[dst] = out;
        u[dst] = 0;
    }

    fn exec_solver_block16(
        &mut self,
        sop: SolverOp,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        match sop {
            SolverOp::TableLerpV4 {
                table_slot,
                offset,
                len,
                pos,
                dst,
            }
            | SolverOp::TableLerpS1 {
                table_slot,
                offset,
                len,
                pos,
                dst,
            } => {
                self.exec_table_lerp_block16(
                    matches!(sop, SolverOp::TableLerpV4 { .. }),
                    table_slot,
                    offset,
                    len,
                    pos,
                    dst,
                );
            }
            SolverOp::PiecewiseCurveV4 {
                table_slot,
                count,
                x,
                dst,
            }
            | SolverOp::PiecewiseCurveS1 {
                table_slot,
                count,
                x,
                dst,
            } => {
                self.exec_piecewise_curve_block16(
                    matches!(sop, SolverOp::PiecewiseCurveV4 { .. }),
                    table_slot,
                    count,
                    x,
                    dst,
                );
            }
            SolverOp::SvfZdfV4(idx) | SolverOp::SvfZdfS1(idx) => {
                self.exec_svf_zdf_block16(matches!(sop, SolverOp::SvfZdfV4(_)), idx, env);
            }
            SolverOp::BiquadV4(idx) | SolverOp::BiquadS1(idx) => {
                self.exec_biquad_block16(
                    matches!(sop, SolverOp::BiquadV4(_)),
                    idx,
                    env.active_lane,
                );
            }
            SolverOp::Fdn8V4(idx) | SolverOp::Fdn8S1(idx) => {
                self.exec_fdn8_block16(matches!(sop, SolverOp::Fdn8V4(_)), idx, env.active_lane);
            }
            SolverOp::SeqTimerS1(idx) => self.exec_seq_timer_block16(idx, env),
            SolverOp::SeqAxisS1(idx) => self.exec_seq_axis_block16(idx),
            SolverOp::Allpass1ChainS1 {
                slot,
                offset,
                stages,
                x,
                k,
                dst,
            } => {
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, x);
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, k);
                let st = &mut self.state_slots[slot].data[offset..offset + stages];
                let xs = self.s1_blk[x];
                let ks = self.s1_blk[k];
                let mut out = [0.0; BLK];
                for f in 0..BLK {
                    out[f] = filters::allpass1_chain_s1(st, stages, xs[f], ks[f]);
                }
                self.s1_blk[dst] = out;
                self.s1_uni[dst] = 0;
            }
            SolverOp::Allpass2ChainS1 {
                slot,
                offset,
                branch,
                x,
                dst,
            } => {
                mat_reg(&mut self.s1_blk, &mut self.s1_uni, x);
                let coeffs = if branch == 0 { &HILB_A } else { &HILB_B };
                let st = &mut self.state_slots[slot].data[offset..offset + 16];
                let xs = self.s1_blk[x];
                let mut out = [0.0; BLK];
                for f in 0..BLK {
                    out[f] = filters::allpass2_chain_s1(st, xs[f], coeffs);
                }
                self.s1_blk[dst] = out;
                self.s1_uni[dst] = 0;
            }
            SolverOp::ModalBankV4 {
                slot,
                modes,
                drive,
                power_limit,
                dst_im,
                dst_re,
            }
            | SolverOp::ModalBankS1 {
                slot,
                modes,
                drive,
                power_limit,
                dst_im,
                dst_re,
            } => {
                let poly = matches!(sop, SolverOp::ModalBankV4 { .. });
                if poly {
                    mat_reg(&mut self.v4_blk, &mut self.v4_uni, drive);
                } else {
                    mat_reg(&mut self.s1_blk, &mut self.s1_uni, drive);
                }
                let per_lane = modes * 6;
                let off = if poly { env.active_lane * per_lane } else { 0 };
                let st = &mut self.state_slots[slot].data[off..off + per_lane];
                let dr = if poly {
                    self.v4_blk[drive]
                } else {
                    self.s1_blk[drive]
                };
                let mut o_im = [0.0; BLK];
                let mut o_re = [0.0; BLK];
                for f in 0..BLK {
                    let (im, re) = modal::step_modal_bank_lane(st, modes, dr[f], power_limit);
                    o_im[f] = im;
                    o_re[f] = re;
                }
                if poly {
                    self.v4_blk[dst_im] = o_im;
                    self.v4_blk[dst_re] = o_re;
                    self.v4_uni[dst_im] = 0;
                    self.v4_uni[dst_re] = 0;
                } else {
                    self.s1_blk[dst_im] = o_im;
                    self.s1_blk[dst_re] = o_re;
                    self.s1_uni[dst_im] = 0;
                    self.s1_uni[dst_re] = 0;
                }
            }
            SolverOp::PackHeldLanes {
                unison,
                val,
                gate,
                vel,
                age,
                pkt_slot,
                dst_count,
            } if self.active_lanes == 1 && !env.poly_sleeping => {
                self.exec_pack_held_lanes_block16(
                    env.active_lane,
                    unison,
                    val,
                    gate,
                    vel,
                    age,
                    pkt_slot,
                    dst_count,
                );
            }
            _ => self.exec_cold_solver_block16(sop, env, slab_store),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn exec_pack_held_lanes_block16(
        &mut self,
        lane: usize,
        unison: usize,
        val: usize,
        gate: usize,
        vel: usize,
        age: usize,
        pkt_slot: usize,
        dst_count: usize,
    ) {
        let uni = if self.v4_uni[gate] != 0
            && self.v4_uni[val] != 0
            && self.v4_uni[vel] != 0
            && self.v4_uni[age] != 0
        {
            true
        } else {
            for r in [val, gate, vel, age] {
                mat_reg(&mut self.v4_blk, &mut self.v4_uni, r);
            }
            unsafe {
                crate::rec_kernels::is_uniform16(self.v4_blk[gate].as_ptr())
                    && crate::rec_kernels::is_uniform16(self.v4_blk[val].as_ptr())
                    && crate::rec_kernels::is_uniform16(self.v4_blk[vel].as_ptr())
                    && crate::rec_kernels::is_uniform16(self.v4_blk[age].as_ptr())
            }
        };
        if uni {
            for r in [val, gate, vel, age] {
                self.regs_v4[r] = self.regs_v4[r].with_lane(lane, self.v4_blk[r][0]);
            }
            let cnt = crate::solvers::routing::pack_held_lanes(
                &self.regs_v4,
                self.num_v4_per_group,
                self.active_lanes,
                unison,
                val,
                gate,
                vel,
                age,
                &mut self.state_slots[pkt_slot].data,
            );
            self.s1_blk[dst_count][0] = cnt;
            self.s1_uni[dst_count] = 1;
            return;
        }
        let mut out = [0.0; BLK];
        for (f, dst_v) in out.iter_mut().enumerate() {
            for r in [val, gate, vel, age] {
                self.regs_v4[r] = self.regs_v4[r].with_lane(lane, self.v4_blk[r][f]);
            }
            *dst_v = crate::solvers::routing::pack_held_lanes(
                &self.regs_v4,
                self.num_v4_per_group,
                self.active_lanes,
                unison,
                val,
                gate,
                vel,
                age,
                &mut self.state_slots[pkt_slot].data,
            );
        }
        self.s1_blk[dst_count] = out;
        self.s1_uni[dst_count] = 0;
    }

    fn exec_seq_timer_block16(&mut self, idx: usize, env: BlockExecEnv) {
        let d = self.solver_arena.seq_timers[idx];
        for r in [d.clk_in, d.clk_period, d.rst_in, d.launch_in] {
            mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
        }
        let clk_a = self.s1_blk[d.clk_in];
        let per_a = self.s1_blk[d.clk_period];
        let rst_a = self.s1_blk[d.rst_in];
        let ln_a = self.s1_blk[d.launch_in];
        let mut o_tick = [0.0; BLK];
        let mut o_rst = [0.0; BLK];
        let mut o_idx = [0.0; BLK];
        let mut o_ph = [0.0; BLK];
        let mut o_smp = [0.0; BLK];
        let tr_streamed = env.has_kind2
            && self
                .ext_kind2_slots
                .get(d.transport_slot)
                .copied()
                .unwrap_or(false);
        for f in 0..BLK {
            if tr_streamed {
                self.apply_ext_kind2_at(env.frame_start + f);
            }
            let (st, tr) = crate::solvers::split_two_mut(
                &mut self.state_slots,
                d.state_slot,
                d.transport_slot,
            );
            let (tk, rs, ix, ph, sm) = crate::solvers::routing::step_seq_timer(
                st,
                tr,
                d.fixed_span,
                d.is_beat,
                d.use_swing,
                d.use_loop,
                d.ext_connected,
                clk_a[f],
                per_a[f],
                rst_a[f],
                ln_a[f],
            );
            o_tick[f] = tk;
            o_rst[f] = rs;
            o_idx[f] = ix;
            o_ph[f] = ph;
            o_smp[f] = sm;
        }
        self.s1_blk[d.dst_tick] = o_tick;
        self.s1_blk[d.dst_restart] = o_rst;
        self.s1_blk[d.dst_index] = o_idx;
        self.s1_blk[d.dst_phase] = o_ph;
        self.s1_blk[d.dst_samples] = o_smp;
        tag_uniform_blk(&self.s1_blk, &mut self.s1_uni, d.dst_tick);
        tag_uniform_blk(&self.s1_blk, &mut self.s1_uni, d.dst_restart);
        tag_uniform_blk(&self.s1_blk, &mut self.s1_uni, d.dst_index);
        self.s1_uni[d.dst_phase] = 0;
        self.s1_uni[d.dst_samples] = 0;
    }

    fn exec_seq_axis_block16(&mut self, idx: usize) {
        let d = self.solver_arena.seq_axes[idx];
        if d.addr_mode == 0 && self.state_slots[d.state_slot].data.len() >= 6 {
            let st0 = self.state_slots[d.state_slot].data[0];
            if st0 != 0.0 {
                let half = F64x4::splat(0.5);
                let adv_trig = if self.s1_uni[d.advance_reg] != 0 {
                    self.s1_blk[d.advance_reg][0] > 0.5
                } else {
                    let ap = self.s1_blk[d.advance_reg].as_ptr();
                    unsafe {
                        let mut hit = false;
                        for c in 0..(BLK / 4) {
                            if fast_rec::load4(ap, c * 4).gt_mask(half).any_true() {
                                hit = true;
                                break;
                            }
                        }
                        hit
                    }
                };
                let rst_trig = if adv_trig {
                    true
                } else if self.s1_uni[d.reset_reg] != 0 {
                    self.s1_blk[d.reset_reg][0] > 0.5
                } else {
                    let rp = self.s1_blk[d.reset_reg].as_ptr();
                    unsafe {
                        let mut hit = false;
                        for c in 0..(BLK / 4) {
                            if fast_rec::load4(rp, c * 4).gt_mask(half).any_true() {
                                hit = true;
                                break;
                            }
                        }
                        hit
                    }
                };
                if !adv_trig && !rst_trig {
                    let st = &mut self.state_slots[d.state_slot].data;
                    st[5] = 0.0;
                    let cur_idx = st[2];
                    let cur_stp = st[1];
                    self.s1_blk[d.dst_moved][0] = 0.0;
                    self.s1_uni[d.dst_moved] = 1;
                    self.s1_blk[d.dst_index][0] = cur_idx;
                    self.s1_uni[d.dst_index] = 1;
                    self.s1_blk[d.dst_step][0] = cur_stp;
                    self.s1_uni[d.dst_step] = 1;
                    self.s1_blk[d.dst_end][0] = 0.0;
                    self.s1_uni[d.dst_end] = 1;
                    return;
                }
            }
        }
        for r in [d.row_offset_reg, d.addr_reg, d.advance_reg, d.reset_reg] {
            mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
        }
        let row_a = self.s1_blk[d.row_offset_reg];
        let addr_a = self.s1_blk[d.addr_reg];
        let adv_a = self.s1_blk[d.advance_reg];
        let rst_a = self.s1_blk[d.reset_reg];
        let mut o_mov = [0.0; BLK];
        let mut o_idx = [0.0; BLK];
        let mut o_stp = [0.0; BLK];
        let mut o_end = [0.0; BLK];
        if let Some(gs) = d.gate_slot {
            let (st, gates) =
                crate::solvers::split_two_mut(&mut self.state_slots, d.state_slot, gs);
            for f in 0..BLK {
                let (mv, ix, sp, en) = crate::solvers::routing::step_seq_axis(
                    st,
                    Some(gates),
                    row_a[f].max(0.0) as usize,
                    d.len,
                    d.dir,
                    d.addr_mode,
                    addr_a[f],
                    d.clocked,
                    adv_a[f] > 0.5,
                    rst_a[f] > 0.5,
                );
                o_mov[f] = mv;
                o_idx[f] = ix;
                o_stp[f] = sp;
                o_end[f] = en;
            }
        } else {
            let st = &mut self.state_slots[d.state_slot].data;
            for f in 0..BLK {
                let (mv, ix, sp, en) = crate::solvers::routing::step_seq_axis(
                    st,
                    None,
                    row_a[f].max(0.0) as usize,
                    d.len,
                    d.dir,
                    d.addr_mode,
                    addr_a[f],
                    d.clocked,
                    adv_a[f] > 0.5,
                    rst_a[f] > 0.5,
                );
                o_mov[f] = mv;
                o_idx[f] = ix;
                o_stp[f] = sp;
                o_end[f] = en;
            }
        }
        self.s1_blk[d.dst_moved] = o_mov;
        self.s1_blk[d.dst_index] = o_idx;
        self.s1_blk[d.dst_step] = o_stp;
        self.s1_blk[d.dst_end] = o_end;
        for r in [d.dst_moved, d.dst_index, d.dst_step, d.dst_end] {
            tag_uniform_blk(&self.s1_blk, &mut self.s1_uni, r);
        }
    }

    fn exec_cold_solver_block16(
        &mut self,
        sop: SolverOp,
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        let mut acc = OpAccess::default();
        inspect_op(DecodedOp::Solver(sop), &self.solver_arena, &mut acc);
        for &r in &acc.r_s1 {
            mat_reg(&mut self.s1_blk, &mut self.s1_uni, r);
        }
        for &r in &acc.r_v4 {
            mat_reg(&mut self.v4_blk, &mut self.v4_uni, r);
        }
        for f in 0..BLK {
            if env.has_kind2 && !acc.r_st.is_empty() {
                self.apply_ext_kind2_at(env.frame_start + f);
            }
            self.exec_marshaled_solver_frame(
                sop,
                &acc,
                env.active_lane,
                f,
                env.touches_end && f + 1 == BLK,
                slab_store,
            );
        }
        for &r in &acc.w_s1 {
            self.s1_uni[r] = 0;
        }
        for &r in &acc.w_v4 {
            self.v4_uni[r] = 0;
        }
    }

    fn exec_marshaled_solver_frame(
        &mut self,
        sop: SolverOp,
        acc: &OpAccess,
        active_lane: usize,
        f: usize,
        is_end_frame: bool,
        slab_store: &GlobalSlabStore,
    ) {
        for &r in &acc.r_s1 {
            self.regs_s1[r] = self.s1_blk[r][f];
        }
        for &r in &acc.r_v4 {
            self.regs_v4[r] = self.regs_v4[r].with_lane(active_lane, self.v4_blk[r][f]);
        }
        let mut sctx = SolverExecCtx {
            sr: self.sample_rate,
            frame_counter: self.frame_counter.wrapping_add(f as u64),
            active_lanes: self.active_lanes,
            need_all_outputs: !self.watch_targets.is_empty() || is_end_frame,
            fdn8_layout: &self.fdn8_layout,
            arena: &self.solver_arena,
            slabs: &slab_store.slabs,
            slab_gens: &slab_store.slab_gens,
            convolvers: &mut self.convolvers,
        };
        if is_poly_solver_op(sop) {
            run_poly_solver(
                sop,
                0,
                1_u8 << active_lane,
                &mut self.regs_v4[..self.num_v4_per_group],
                &self.regs_s1,
                &mut self.state_slots,
                &mut sctx,
            );
        } else {
            run_shared_solver(
                sop,
                self.num_v4_per_group,
                &self.regs_v4,
                &mut self.regs_s1,
                &mut self.state_slots,
                &mut sctx,
            );
        }
        for &r in &acc.w_s1 {
            self.s1_blk[r][f] = self.regs_s1[r];
        }
        for &r in &acc.w_v4 {
            self.v4_blk[r][f] = self.regs_v4[r].lane(active_lane);
        }
    }

    fn delay_lags_in_fast_range(&self, checks: &[DelayLagCheck], poly_sleeping: bool) -> bool {
        for c in checks {
            if c.poly && poly_sleeping {
                continue;
            }
            let (lags, u) = if c.poly {
                (&self.v4_blk[c.lag_reg], self.v4_uni[c.lag_reg])
            } else {
                (&self.s1_blk[c.lag_reg], self.s1_uni[c.lag_reg])
            };
            if u != 0 {
                let v = lags[0];
                if !(v >= c.min_lag && v <= c.max_lag) {
                    return false;
                }
            } else {
                for &v in lags {
                    if !(v >= c.min_lag && v <= c.max_lag) {
                        return false;
                    }
                }
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    fn exec_delay_read_block16(
        &mut self,
        poly: bool,
        slot: usize,
        cap: usize,
        lag: usize,
        interp: u32,
        dst: usize,
        env: BlockExecEnv,
    ) {
        let stride = cap + 1;
        let off = if poly { env.active_lane * stride } else { 0 };
        let buf = &self.state_slots[slot].data[off..off + stride];
        if poly {
            if self.v4_uni[lag] != 0 {
                let lag0 = self.v4_blk[lag][0];
                delays::delay_read_block16_uniform(buf, cap, lag0, interp, &mut self.v4_blk[dst]);
            } else {
                let lags = self.v4_blk[lag];
                delays::delay_read_block16(buf, cap, &lags, interp, &mut self.v4_blk[dst]);
            }
        } else if self.s1_uni[lag] != 0 {
            let lag0 = self.s1_blk[lag][0];
            delays::delay_read_block16_uniform(buf, cap, lag0, interp, &mut self.s1_blk[dst]);
        } else {
            let lags = self.s1_blk[lag];
            delays::delay_read_block16(buf, cap, &lags, interp, &mut self.s1_blk[dst]);
        }
    }

    fn exec_delay_write_block16(
        &mut self,
        poly: bool,
        slot: usize,
        cap: usize,
        src: usize,
        env: BlockExecEnv,
    ) {
        let stride = cap + 1;
        let off = if poly { env.active_lane * stride } else { 0 };
        let buf = &mut self.state_slots[slot].data[off..off + stride];
        if poly {
            delays::delay_write_block16(buf, cap, &self.v4_blk[src]);
        } else {
            delays::delay_write_block16(buf, cap, &self.s1_blk[src]);
        }
    }

    fn exec_recurrence_slice(
        &mut self,
        slice: &[DecodedOp],
        env: BlockExecEnv,
        slab_store: &GlobalSlabStore,
    ) {
        for r in 0..self.s1_uni.len() {
            if self.s1_uni[r] == 1 {
                self.s1_blk[r] = [self.s1_blk[r][0]; BLK];
                self.s1_uni[r] = 2;
            }
        }
        if !env.poly_sleeping {
            for r in 0..self.v4_uni.len() {
                if self.v4_uni[r] == 1 {
                    self.v4_blk[r] = [self.v4_blk[r][0]; BLK];
                    self.v4_uni[r] = 2;
                }
            }
        }
        for f in 0..BLK {
            if env.has_kind2 {
                self.apply_ext_kind2_at(env.frame_start + f);
            }
            let is_end = env.touches_end && f + 1 == BLK;
            let mut pc = 0_usize;
            while pc < slice.len() {
                let op = slice[pc];
                pc += 1;
                match op {
                    DecodedOp::JumpIfLeS1 { lhs, rhs, skip } => {
                        if should_jump_le(self.s1_blk[lhs][f], self.s1_blk[rhs][f]) {
                            pc += skip;
                        }
                    }
                    DecodedOp::Jump { skip } => pc += skip,
                    other if env.poly_sleeping && is_v4_domain_op(other) => {}
                    other => {
                        self.exec_scalar_op_at_frame(other, env, f, is_end, slab_store);
                    }
                }
            }
        }
        self.s1_uni.fill(0);
        if !env.poly_sleeping {
            self.v4_uni.fill(0);
        }
    }

    fn exec_scalar_op_at_frame(
        &mut self,
        op: DecodedOp,
        env: BlockExecEnv,
        f: usize,
        is_end: bool,
        slab_store: &GlobalSlabStore,
    ) {
        let lane = env.active_lane;
        match op {
            DecodedOp::ConstV4 { dst, val } => self.v4_blk[dst][f] = val,
            DecodedOp::ConstS1 { dst, val } => self.s1_blk[dst][f] = val,
            DecodedOp::VoiceIndexV4 { dst } => self.v4_blk[dst][f] = lane as f64,
            DecodedOp::SplatS1ToV4 { src, dst } => self.v4_blk[dst][f] = self.s1_blk[src][f],
            DecodedOp::WriteLaneFromS1 {
                src,
                lane: req_lane,
                dst,
            } => {
                if req_lane == lane {
                    self.v4_blk[dst][f] = self.s1_blk[src][f];
                } else {
                    self.regs_v4[dst] = self.regs_v4[dst].with_lane(req_lane, self.s1_blk[src][f]);
                }
            }
            DecodedOp::ExtractLaneToS1 {
                src,
                lane: req_lane,
                dst,
            } => {
                self.s1_blk[dst][f] = if req_lane == lane && !env.poly_sleeping {
                    self.v4_blk[src][f]
                } else {
                    self.regs_v4[src].lane(req_lane)
                };
            }
            DecodedOp::ReduceV4ToS1 { src, method, dst } => {
                let v0 = if env.poly_sleeping {
                    self.regs_v4[src].lane(lane)
                } else {
                    self.v4_blk[src][f]
                };
                self.s1_blk[dst][f] = reduce_single_lane_scalar(
                    v0,
                    self.regs_v4[src],
                    lane,
                    self.active_lanes,
                    method,
                );
            }
            DecodedOp::StateReadV4 { slot, offset, dst } => {
                let per_lane = self.state_slots[slot].group_stride >> 2;
                self.v4_blk[dst][f] = self.state_slots[slot].data[lane * per_lane + offset];
            }
            DecodedOp::StateWriteV4 { slot, offset, src } => {
                let per_lane = self.state_slots[slot].group_stride >> 2;
                self.state_slots[slot].data[lane * per_lane + offset] = self.v4_blk[src][f];
            }
            DecodedOp::StateReadS1 { slot, offset, dst } => {
                self.s1_blk[dst][f] = self.state_slots[slot].data[offset];
            }
            DecodedOp::StateWriteS1 { slot, offset, src } => {
                self.state_slots[slot].data[offset] = self.s1_blk[src][f];
            }
            DecodedOp::StateIndexReadV4 {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let k = (math::floor_s(self.v4_blk[idx][f]) as isize)
                    .clamp(0, (max_len - 1) as isize) as usize;
                self.v4_blk[dst][f] = self.state_slots[slot].data[base + k];
            }
            DecodedOp::StateIndexReadS1 {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let k = (math::floor_s(self.s1_blk[idx][f]) as isize)
                    .clamp(0, (max_len - 1) as isize) as usize;
                self.s1_blk[dst][f] = self.state_slots[slot].data[base + k];
            }
            DecodedOp::StateIndexWriteS1 {
                slot,
                base,
                max_len,
                idx,
                src,
            } => {
                let k = (math::floor_s(self.s1_blk[idx][f]) as isize)
                    .clamp(0, (max_len - 1) as isize) as usize;
                self.state_slots[slot].data[base + k] = self.s1_blk[src][f];
            }
            DecodedOp::NoiseBipolarV4 { slot, offset, dst } => {
                let off = offset + lane;
                let raw = self.state_slots[slot].data[off].to_bits();
                let mut seed = if raw == 0 {
                    0x9E37_79B9_7F4A_7C15_u64.wrapping_add((lane as u64) * 2) | 1
                } else {
                    raw
                };
                self.v4_blk[dst][f] = xorshift64_bipolar_s(&mut seed);
                self.state_slots[slot].data[off] = f64::from_bits(seed);
            }
            DecodedOp::NoiseBipolarS1 { slot, offset, dst } => {
                let raw = self.state_slots[slot].data[offset].to_bits();
                let mut seed = if raw == 0 { 0x9E37_79B9_7F4A_7C15 } else { raw };
                self.s1_blk[dst][f] = xorshift64_bipolar_s(&mut seed);
                self.state_slots[slot].data[offset] = f64::from_bits(seed);
            }
            DecodedOp::UnaryV4 { kind, src, dst } => {
                self.v4_blk[dst][f] = eval_unary_s1(kind, self.v4_blk[src][f]);
            }
            DecodedOp::UnaryS1 { kind, src, dst } => {
                self.s1_blk[dst][f] = eval_unary_s1(kind, self.s1_blk[src][f]);
            }
            DecodedOp::BinaryV4 {
                kind,
                lhs,
                rhs,
                dst,
            } => {
                self.v4_blk[dst][f] =
                    eval_binary_s1(kind, self.v4_blk[lhs][f], self.v4_blk[rhs][f]);
            }
            DecodedOp::BinaryS1 {
                kind,
                lhs,
                rhs,
                dst,
            } => {
                self.s1_blk[dst][f] =
                    eval_binary_s1(kind, self.s1_blk[lhs][f], self.s1_blk[rhs][f]);
            }
            DecodedOp::TernaryV4 { kind, a, b, c, dst } => {
                self.v4_blk[dst][f] = eval_ternary_s1(
                    kind,
                    self.v4_blk[a][f],
                    self.v4_blk[b][f],
                    self.v4_blk[c][f],
                );
            }
            DecodedOp::TernaryS1 { kind, a, b, c, dst } => {
                self.s1_blk[dst][f] = eval_ternary_s1(
                    kind,
                    self.s1_blk[a][f],
                    self.s1_blk[b][f],
                    self.s1_blk[c][f],
                );
            }
            DecodedOp::SelectV4 {
                cmp,
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                self.v4_blk[dst][f] = eval_select_s1(
                    cmp,
                    self.v4_blk[lhs][f],
                    self.v4_blk[rhs][f],
                    self.v4_blk[t][f],
                    self.v4_blk[fv][f],
                );
            }
            DecodedOp::SelectS1 {
                cmp,
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                self.s1_blk[dst][f] = eval_select_s1(
                    cmp,
                    self.s1_blk[lhs][f],
                    self.s1_blk[rhs][f],
                    self.s1_blk[t][f],
                    self.s1_blk[fv][f],
                );
            }
            DecodedOp::Solver(SolverOp::DelayReadV4 {
                slot,
                cap,
                lag,
                interp,
                dst,
            }) => {
                let stride = cap + 1;
                let off = lane * stride;
                self.v4_blk[dst][f] = delays::delay_read(
                    &self.state_slots[slot].data[off..off + stride],
                    cap,
                    self.v4_blk[lag][f],
                    interp,
                );
            }
            DecodedOp::Solver(SolverOp::DelayReadS1 {
                slot,
                cap,
                lag,
                interp,
                dst,
            }) => {
                let stride = cap + 1;
                self.s1_blk[dst][f] = delays::delay_read(
                    &self.state_slots[slot].data[..stride],
                    cap,
                    self.s1_blk[lag][f],
                    interp,
                );
            }
            DecodedOp::Solver(SolverOp::DelayWriteV4 { slot, cap, src }) => {
                let stride = cap + 1;
                let off = lane * stride;
                delays::delay_write(
                    &mut self.state_slots[slot].data[off..off + stride],
                    cap,
                    self.v4_blk[src][f],
                );
            }
            DecodedOp::Solver(SolverOp::DelayWriteS1 { slot, cap, src }) => {
                let stride = cap + 1;
                delays::delay_write(
                    &mut self.state_slots[slot].data[..stride],
                    cap,
                    self.s1_blk[src][f],
                );
            }
            DecodedOp::Solver(sop) => {
                let mut acc = OpAccess::default();
                inspect_op(DecodedOp::Solver(sop), &self.solver_arena, &mut acc);
                self.exec_marshaled_solver_frame(sop, &acc, lane, f, is_end, slab_store);
            }
            DecodedOp::JumpIfLeS1 { .. } | DecodedOp::Jump { .. } => {}
        }
    }
}

/// Executes a unified single-group (`num_groups == 1`) segment containing mixed `*S1` and `*V4` ops
/// in sample-major fallback mode (`active_mask`: `0` = all voices sleeping, `1` = lane 0, `2..=15` = SIMD group 0).
#[allow(clippy::too_many_arguments)]
pub(crate) fn run_unified_group0_segment(
    seg: &Segment,
    active_lanes: usize,
    num_v4: usize,
    idle_bits: u8,
    active_mask: u8,
    all_v4: &mut [F64x4],
    s1: &mut [f64],
    states: &mut [StateSlot],
    sctx: &mut SolverExecCtx<'_>,
) {
    let ops = &seg.ops;
    if active_mask == 0 {
        let mut pc = 0_usize;
        while pc < ops.len() {
            let op = ops[pc];
            pc += 1;
            match op {
                DecodedOp::JumpIfLeS1 { lhs, rhs, skip } => {
                    if should_jump_le(s1[lhs], s1[rhs]) {
                        pc += skip;
                    }
                }
                DecodedOp::Jump { skip } => pc += skip,
                _ if is_v4_domain_op(op) => {}
                _ => {
                    crate::vm::run_single_shared_op(
                        op,
                        active_lanes,
                        num_v4,
                        all_v4,
                        s1,
                        states,
                        sctx,
                    );
                }
            }
        }
        return;
    }
    if active_mask == 1 {
        let mut pc = 0_usize;
        while pc < ops.len() {
            let op = ops[pc];
            pc += 1;
            match op {
                DecodedOp::JumpIfLeS1 { lhs, rhs, skip } => {
                    if should_jump_le(s1[lhs], s1[rhs]) {
                        pc += skip;
                    }
                }
                DecodedOp::Jump { skip } => pc += skip,
                _ if is_v4_domain_op(op) => {
                    crate::vm::run_single_poly_lane0_op(op, 0, num_v4, all_v4, s1, states, sctx);
                }
                _ => {
                    crate::vm::run_single_shared_op(
                        op,
                        active_lanes,
                        num_v4,
                        all_v4,
                        s1,
                        states,
                        sctx,
                    );
                }
            }
        }
        return;
    }
    let idle_mask = (idle_bits != 0).then(|| idle_mask_to_simd(idle_bits));
    let mut pc = 0_usize;
    while pc < ops.len() {
        let op = ops[pc];
        pc += 1;
        match op {
            DecodedOp::JumpIfLeS1 { lhs, rhs, skip } => {
                if should_jump_le(s1[lhs], s1[rhs]) {
                    pc += skip;
                }
            }
            DecodedOp::Jump { skip } => pc += skip,
            _ if is_v4_domain_op(op) => {
                crate::vm::run_single_poly_group_op(
                    op,
                    0,
                    num_v4,
                    idle_mask,
                    active_mask,
                    all_v4,
                    s1,
                    states,
                    sctx,
                );
            }
            _ => {
                crate::vm::run_single_shared_op(op, active_lanes, num_v4, all_v4, s1, states, sctx);
            }
        }
    }
}

fn is_v4_domain_op(op: DecodedOp) -> bool {
    match op {
        DecodedOp::ConstV4 { .. }
        | DecodedOp::SplatS1ToV4 { .. }
        | DecodedOp::VoiceIndexV4 { .. }
        | DecodedOp::StateReadV4 { .. }
        | DecodedOp::StateWriteV4 { .. }
        | DecodedOp::NoiseBipolarV4 { .. }
        | DecodedOp::StateIndexReadV4 { .. }
        | DecodedOp::UnaryV4 { .. }
        | DecodedOp::BinaryV4 { .. }
        | DecodedOp::TernaryV4 { .. }
        | DecodedOp::SelectV4 { .. } => true,
        DecodedOp::Solver(sop) => is_poly_solver_op(sop),
        _ => false,
    }
}
