//! Load-time constant hoisting, `tick16` dependency bubble-hoisting, single-group segment
//! unification, and 64-sample superword block planner.

use alloc::boxed::Box;
use alloc::vec;
use alloc::vec::Vec;

use crate::fast_rec::{CompiledRec, FlatVecOp};
use crate::opt_peel::{
    analyze_slice_states, attach_compiled_recurrences, build_colored_execution,
    detect_multi_lane_split, peel_segment_ops, scan_liveness_slice, try_extract_delay_checks,
};
use crate::solvers::{SolverArena, SolverOp};
use crate::vm::{DecodedOp, ModulatedParam, ParamSpec, Segment};

pub const BLK: usize = 64;

#[derive(Clone, Copy, Debug)]
pub struct DelayLagCheck {
    pub poly: bool,
    pub lag_reg: usize,
    pub min_lag: f64,
    pub max_lag: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct ReduceSpec {
    pub src_v4: usize,
    pub method: u32,
    pub dst_s1: usize,
}

#[derive(Clone, Debug)]
pub struct MultiLaneSplit {
    pub pre_tick_shared: Box<[BlockStep]>,
    pub pre_tick_poly: Box<[BlockStep]>,
    pub tick_sync_v4: Box<[usize]>,
    pub tick_stages: Box<[PlanStage]>,
    pub tick_out_v4: Box<[usize]>,
    pub pre_shared: Box<[BlockStep]>,
    pub poly_steps: Box<[BlockStep]>,
    pub reduces: Vec<ReduceSpec>,
    pub post_shared: Box<[BlockStep]>,
}

#[derive(Clone, Debug)]
pub enum BlockStep {
    EvalModParam {
        mp_idx: usize,
        src_from_prev: Vec<bool>,
        side_from_prev: Vec<bool>,
    },
    SingleOp(DecodedOp),
    VecBatch(Box<[FlatVecOp]>),
    DelayRead16 {
        poly: bool,
        slot: usize,
        cap: usize,
        lag: usize,
        interp: u32,
        dst: usize,
    },
    DelayWrite16 {
        poly: bool,
        slot: usize,
        cap: usize,
        src: usize,
    },
    UniformBranch {
        lhs: usize,
        rhs: usize,
        start: usize,
        end: usize,
        then_steps: Vec<BlockStep>,
        else_steps: Vec<BlockStep>,
    },
    GuardedDelay {
        checks: Vec<DelayLagCheck>,
        fast_steps: Vec<BlockStep>,
        start: usize,
        end: usize,
    },
    Recurrence {
        start: usize,
        end: usize,
        compiled: Option<Box<CompiledRec>>,
    },
}

#[derive(Clone, Debug)]
pub enum PlanStage {
    Tick {
        seg_idx: usize,
        sync_s1: Vec<usize>,
        sync_v4: Vec<usize>,
        out_s1: Vec<usize>,
        out_v4: Vec<usize>,
    },
    Sample {
        steps: Vec<BlockStep>,
    },
}

#[derive(Clone, Debug)]
pub struct BlockPlan {
    pub sample_ops: Vec<DecodedOp>,
    pub raw_stages: Vec<PlanStage>,
    pub stages: Vec<PlanStage>,
    pub colored_ops: Vec<DecodedOp>,
    pub colored_stages: Vec<PlanStage>,
    pub end_colored_ops: Vec<DecodedOp>,
    pub end_colored_stages: Vec<PlanStage>,
    pub base_pin_s1: Vec<bool>,
    pub base_pin_v4: Vec<bool>,
    pub active_mid_pin_s1: Vec<bool>,
    pub active_mid_pin_v4: Vec<bool>,
    pub active_pin_s1: Vec<bool>,
    pub active_pin_v4: Vec<bool>,
    pub wrote_s1: Vec<bool>,
    pub wrote_v4: Vec<bool>,
    pub branch_arm_w_s1: Vec<bool>,
    pub branch_arm_w_v4: Vec<bool>,
    pub static_seed_s1: Vec<usize>,
    pub static_seed_v4: Vec<usize>,
    pub branch_seed_s1: Vec<usize>,
    pub branch_seed_v4: Vec<usize>,
    pub extra_seed_s1: Vec<usize>,
    pub extra_seed_v4: Vec<usize>,
    pub extra_cross_s1: Vec<usize>,
    pub extra_cross_v4: Vec<usize>,
    pub end_sync_s1: Vec<usize>,
    pub end_sync_v4: Vec<usize>,
    pub cross_block_s1: Vec<usize>,
    pub cross_block_v4: Vec<usize>,
    pub written_s1: Vec<usize>,
    pub written_v4: Vec<usize>,
    pub written_states: Vec<bool>,
    pub uncolored_multi: Option<MultiLaneSplit>,
    pub colored_multi: Option<MultiLaneSplit>,
    pub end_colored_multi: Option<MultiLaneSplit>,
}

fn mark_target_reg(
    r: usize,
    wrote: &[bool],
    branch_arm: &[bool],
    pin: &mut [bool],
    seed_mask: &mut [bool],
    cross_mask: &mut [bool],
) {
    if r >= pin.len() {
        return;
    }
    pin[r] = true;
    if !wrote[r] || branch_arm[r] {
        seed_mask[r] = true;
    }
    if branch_arm[r] {
        cross_mask[r] = true;
    }
}

#[allow(clippy::too_many_arguments)]
fn rebuild_colored_variant(
    sample_ops: &[DecodedOp],
    raw_stages: &[PlanStage],
    arena: &SolverArena,
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    written_states: &[bool],
    pin_s1: Vec<bool>,
    pin_v4: Vec<bool>,
) -> (Vec<DecodedOp>, Vec<PlanStage>, Option<MultiLaneSplit>) {
    let (c_ops, mut c_stages, fp_s1, fp_v4) =
        build_colored_execution(sample_ops, raw_stages, arena, pin_s1, pin_v4);
    attach_compiled_recurrences(&c_ops, &mut c_stages, arena, &fp_s1, &fp_v4);
    let c_multi = detect_multi_lane_split(
        &c_stages,
        &c_ops,
        arena,
        param_specs,
        modulated_params,
        written_states,
    );
    (c_ops, c_stages, c_multi)
}

impl BlockPlan {
    pub fn repin_for_targets(
        &mut self,
        watches: &[crate::vm::ExtStreamTarget],
        end_s1: &[usize],
        end_v4: &[usize],
        arena: &SolverArena,
        param_specs: &[ParamSpec],
        modulated_params: &[ModulatedParam],
    ) {
        let ns1 = self.base_pin_s1.len();
        let nv4 = self.base_pin_v4.len();
        let mut mid_pin_s1 = self.base_pin_s1.clone();
        let mut mid_pin_v4 = self.base_pin_v4.clone();
        let mut seed_s1 = vec![false; ns1];
        let mut seed_v4 = vec![false; nv4];
        let mut cross_s1 = vec![false; ns1];
        let mut cross_v4 = vec![false; nv4];

        for wt in watches {
            if wt.kind == 0 {
                mark_target_reg(
                    wt.target,
                    &self.wrote_s1,
                    &self.branch_arm_w_s1,
                    &mut mid_pin_s1,
                    &mut seed_s1,
                    &mut cross_s1,
                );
            } else if wt.kind == 1 {
                mark_target_reg(
                    wt.target,
                    &self.wrote_v4,
                    &self.branch_arm_w_v4,
                    &mut mid_pin_v4,
                    &mut seed_v4,
                    &mut cross_v4,
                );
            }
        }
        let mut end_pin_s1 = mid_pin_s1.clone();
        let mut end_pin_v4 = mid_pin_v4.clone();
        for &r in end_s1 {
            mark_target_reg(
                r,
                &self.wrote_s1,
                &self.branch_arm_w_s1,
                &mut end_pin_s1,
                &mut seed_s1,
                &mut cross_s1,
            );
            if r < ns1 && (!self.wrote_s1[r] || self.branch_arm_w_s1[r]) {
                mid_pin_s1[r] = true;
            }
        }
        for &r in end_v4 {
            mark_target_reg(
                r,
                &self.wrote_v4,
                &self.branch_arm_w_v4,
                &mut end_pin_v4,
                &mut seed_v4,
                &mut cross_v4,
            );
            if r < nv4 && (!self.wrote_v4[r] || self.branch_arm_w_v4[r]) {
                mid_pin_v4[r] = true;
            }
        }

        self.end_sync_s1 = end_s1.iter().copied().filter(|&r| r < ns1).collect();
        self.end_sync_v4 = end_v4.iter().copied().filter(|&r| r < nv4).collect();
        self.extra_seed_s1 = (0..ns1).filter(|&r| seed_s1[r]).collect();
        self.extra_seed_v4 = (0..nv4).filter(|&r| seed_v4[r]).collect();
        self.extra_cross_s1 = (0..ns1).filter(|&r| cross_s1[r]).collect();
        self.extra_cross_v4 = (0..nv4).filter(|&r| cross_v4[r]).collect();

        if mid_pin_s1 != self.active_mid_pin_s1 || mid_pin_v4 != self.active_mid_pin_v4 {
            self.active_mid_pin_s1 = mid_pin_s1.clone();
            self.active_mid_pin_v4 = mid_pin_v4.clone();
            let (c_ops, c_stages, c_multi) = rebuild_colored_variant(
                &self.sample_ops,
                &self.raw_stages,
                arena,
                param_specs,
                modulated_params,
                &self.written_states,
                mid_pin_s1,
                mid_pin_v4,
            );
            self.colored_ops = c_ops;
            self.colored_stages = c_stages;
            self.colored_multi = c_multi;
        }
        if end_pin_s1 != self.active_pin_s1 || end_pin_v4 != self.active_pin_v4 {
            self.active_pin_s1 = end_pin_s1.clone();
            self.active_pin_v4 = end_pin_v4.clone();
            if self.active_pin_s1 == self.active_mid_pin_s1
                && self.active_pin_v4 == self.active_mid_pin_v4
            {
                self.end_colored_ops = self.colored_ops.clone();
                self.end_colored_stages = self.colored_stages.clone();
                self.end_colored_multi = self.colored_multi.clone();
            } else {
                let (e_ops, e_stages, e_multi) = rebuild_colored_variant(
                    &self.sample_ops,
                    &self.raw_stages,
                    arena,
                    param_specs,
                    modulated_params,
                    &self.written_states,
                    end_pin_s1,
                    end_pin_v4,
                );
                self.end_colored_ops = e_ops;
                self.end_colored_stages = e_stages;
                self.end_colored_multi = e_multi;
            }
        }
    }
}

pub struct OptimizedProgram {
    pub segments: Vec<Segment>,
    pub init_s1: Vec<(usize, f64)>,
    pub init_v4: Vec<(usize, f64)>,
    pub block_plan: Option<BlockPlan>,
}

#[derive(Default)]
pub(crate) struct OpAccess {
    pub(crate) r_s1: Vec<usize>,
    pub(crate) w_s1: Vec<usize>,
    pub(crate) r_v4: Vec<usize>,
    pub(crate) w_v4: Vec<usize>,
    pub(crate) r_st: Vec<usize>,
    pub(crate) w_st: Vec<usize>,
    pub(crate) ext_effect: bool,
}

impl OpAccess {
    fn clear(&mut self) {
        self.r_s1.clear();
        self.w_s1.clear();
        self.r_v4.clear();
        self.w_v4.clear();
        self.r_st.clear();
        self.w_st.clear();
        self.ext_effect = false;
    }

    fn push_reg(&mut self, poly: bool, write: bool, reg: usize) {
        match (poly, write) {
            (false, false) => self.r_s1.push(reg),
            (false, true) => self.w_s1.push(reg),
            (true, false) => self.r_v4.push(reg),
            (true, true) => self.w_v4.push(reg),
        }
    }
}

fn record_solver_filter_delay(sop: SolverOp, arena: &SolverArena, acc: &mut OpAccess) -> bool {
    match sop {
        SolverOp::TableLerpV4 {
            table_slot,
            pos,
            dst,
            ..
        } => {
            acc.r_st.push(table_slot);
            acc.r_v4.push(pos);
            acc.w_v4.push(dst);
        }
        SolverOp::TableLerpS1 {
            table_slot,
            pos,
            dst,
            ..
        } => {
            acc.r_st.push(table_slot);
            acc.r_s1.push(pos);
            acc.w_s1.push(dst);
        }
        SolverOp::PiecewiseCurveV4 {
            table_slot, x, dst, ..
        } => {
            acc.r_st.push(table_slot);
            acc.r_v4.push(x);
            acc.w_v4.push(dst);
        }
        SolverOp::PiecewiseCurveS1 {
            table_slot, x, dst, ..
        } => {
            acc.r_st.push(table_slot);
            acc.r_s1.push(x);
            acc.w_s1.push(dst);
        }
        SolverOp::DelayReadV4 { slot, lag, dst, .. } => {
            acc.r_st.push(slot);
            acc.r_v4.push(lag);
            acc.w_v4.push(dst);
        }
        SolverOp::DelayReadS1 { slot, lag, dst, .. } => {
            acc.r_st.push(slot);
            acc.r_s1.push(lag);
            acc.w_s1.push(dst);
        }
        SolverOp::DelayWriteV4 { slot, src, .. } => {
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.r_v4.push(src);
        }
        SolverOp::DelayWriteS1 { slot, src, .. } => {
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.r_s1.push(src);
        }
        SolverOp::BiquadV4(idx) | SolverOp::BiquadS1(idx) => {
            let poly = matches!(sop, SolverOp::BiquadV4(_));
            let d = arena.biquads[idx];
            acc.r_st.push(d.slot);
            acc.w_st.push(d.slot);
            for r in [d.x, d.b0, d.b1, d.b2, d.a1, d.a2] {
                acc.push_reg(poly, false, r);
            }
            acc.push_reg(poly, true, d.dst);
        }
        SolverOp::Allpass1ChainV4 {
            slot, x, k, dst, ..
        }
        | SolverOp::Allpass1ChainS1 {
            slot, x, k, dst, ..
        } => {
            let poly = matches!(sop, SolverOp::Allpass1ChainV4 { .. });
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.push_reg(poly, false, x);
            acc.push_reg(poly, false, k);
            acc.push_reg(poly, true, dst);
        }
        SolverOp::Allpass2ChainV4 { slot, x, dst, .. }
        | SolverOp::Allpass2ChainS1 { slot, x, dst, .. } => {
            let poly = matches!(sop, SolverOp::Allpass2ChainV4 { .. });
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.push_reg(poly, false, x);
            acc.push_reg(poly, true, dst);
        }
        SolverOp::SvfZdfV4(idx) | SolverOp::SvfZdfS1(idx) => {
            let poly = matches!(sop, SolverOp::SvfZdfV4(_));
            let d = arena.svf_zdfs[idx];
            acc.r_st.push(d.slot);
            acc.w_st.push(d.slot);
            for r in [d.x, d.cut, d.res, d.mode, d.circuit, d.warmth] {
                acc.push_reg(poly, false, r);
            }
            for r in [d.dst_out, d.dst_high, d.dst_band, d.dst_notch] {
                acc.push_reg(poly, true, r);
            }
        }
        SolverOp::Fdn8V4(idx) | SolverOp::Fdn8S1(idx) => {
            let poly = matches!(sop, SolverOp::Fdn8V4(_));
            let d = arena.fdn8s[idx];
            acc.r_st.push(d.slot);
            acc.w_st.push(d.slot);
            for r in [d.in_l, d.in_r, d.pre_ms, d.decay_s, d.damp_alpha, d.width] {
                acc.push_reg(poly, false, r);
            }
            acc.push_reg(poly, true, d.out_l);
            acc.push_reg(poly, true, d.out_r);
        }
        _ => return false,
    }
    true
}

fn record_solver_modal_slab(sop: SolverOp, arena: &SolverArena, acc: &mut OpAccess) -> bool {
    match sop {
        SolverOp::ModalBankV4 {
            slot,
            drive,
            dst_im,
            dst_re,
            ..
        }
        | SolverOp::ModalBankS1 {
            slot,
            drive,
            dst_im,
            dst_re,
            ..
        } => {
            let poly = matches!(sop, SolverOp::ModalBankV4 { .. });
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.push_reg(poly, false, drive);
            acc.push_reg(poly, true, dst_im);
            acc.push_reg(poly, true, dst_re);
        }
        SolverOp::HarmonicBankV4 {
            slot,
            count,
            sync,
            dst,
            ..
        }
        | SolverOp::HarmonicBankS1 {
            slot,
            count,
            sync,
            dst,
            ..
        } => {
            let poly = matches!(sop, SolverOp::HarmonicBankV4 { .. });
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.push_reg(poly, false, count);
            acc.push_reg(poly, false, sync);
            acc.push_reg(poly, true, dst);
        }
        SolverOp::CoupledNetV4(idx) | SolverOp::CoupledNetS1(idx) => {
            let poly = matches!(sop, SolverOp::CoupledNetV4(_));
            let d = arena.coupled_nets[idx];
            acc.r_st.push(d.state_slot);
            acc.w_st.push(d.state_slot);
            acc.r_st.push(d.cfg_slot);
            if let Some(ex) = d.excite_slot {
                acc.r_st.push(ex);
            }
            for r in [d.base_hz, d.scatter, d.pull, d.couple, d.disturb, d.inject] {
                acc.push_reg(poly, false, r);
            }
            for r in [d.dst_sum, d.dst_tap, d.dst_east, d.dst_west, d.dst_order] {
                acc.push_reg(poly, true, r);
            }
        }
        SolverOp::FftConvolverV4 {
            slab_reg,
            in_l,
            in_r,
            dst_l,
            dst_r,
            ..
        }
        | SolverOp::FftConvolverS1 {
            slab_reg,
            in_l,
            in_r,
            dst_l,
            dst_r,
            ..
        } => {
            let poly = matches!(sop, SolverOp::FftConvolverV4 { .. });
            acc.ext_effect = true;
            acc.r_s1.push(slab_reg);
            acc.push_reg(poly, false, in_l);
            acc.push_reg(poly, false, in_r);
            acc.push_reg(poly, true, dst_l);
            acc.push_reg(poly, true, dst_r);
        }
        SolverOp::SamplePlayV4(idx) | SolverOp::SamplePlayS1(idx) => {
            let poly = matches!(sop, SolverOp::SamplePlayV4(_));
            let d = arena.sample_plays[idx];
            acc.ext_effect = true;
            acc.r_st.push(d.state_slot);
            acc.w_st.push(d.state_slot);
            acc.r_st.push(d.cfg_slot);
            acc.r_st.push(d.rr_slot);
            acc.w_st.push(d.rr_slot);
            for r in [
                d.trig,
                d.gate,
                d.attack,
                d.pitch,
                d.vel,
                d.start_cv,
                d.rate_cv,
                d.select_cv,
                d.lock_slab,
            ] {
                acc.push_reg(poly, false, r);
            }
            for r in d.params {
                acc.push_reg(poly, false, r);
            }
            for r in [d.dst_l, d.dst_r, d.dst_pos, d.dst_end] {
                acc.push_reg(poly, true, r);
            }
        }
        SolverOp::FramePushS1 { slot, src, dst } => {
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.r_s1.push(src);
            acc.w_s1.push(dst);
        }
        SolverOp::HannDft32S1 {
            frame_slot,
            spec_slot,
            dst,
        } => {
            acc.r_st.push(frame_slot);
            acc.r_st.push(spec_slot);
            acc.w_st.push(spec_slot);
            acc.w_s1.push(dst);
        }
        SolverOp::ShiftLfsrV4(idx) | SolverOp::ShiftLfsrS1(idx) => {
            let poly = matches!(sop, SolverOp::ShiftLfsrV4(_));
            let d = arena.shift_lfsrs[idx];
            acc.r_st.push(d.slot);
            acc.w_st.push(d.slot);
            for r in [
                d.clk,
                d.rst,
                d.rate_or_toggle,
                d.len_reg,
                d.change_or_prob,
                d.seed_reg,
            ] {
                acc.push_reg(poly, false, r);
            }
            for r in [d.dst0, d.dst1, d.dst2, d.dst3] {
                acc.push_reg(poly, true, r);
            }
        }
        _ => return false,
    }
    true
}

fn record_solver_routing(sop: SolverOp, arena: &SolverArena, acc: &mut OpAccess) {
    match sop {
        SolverOp::ReduceMaskedV4ToS1 {
            src,
            gate,
            key,
            dst_val,
            dst_sel,
            ..
        } => {
            acc.r_v4.extend_from_slice(&[src, gate, key]);
            acc.w_s1.extend_from_slice(&[dst_val, dst_sel]);
        }
        SolverOp::PackAllLanes {
            src,
            pkt_slot,
            dst_count,
        } => {
            acc.r_v4.push(src);
            acc.w_st.push(pkt_slot);
            acc.w_s1.push(dst_count);
        }
        SolverOp::PackHeldLanes {
            val,
            gate,
            vel,
            age,
            pkt_slot,
            dst_count,
            ..
        } => {
            acc.r_v4.extend_from_slice(&[val, gate, vel, age]);
            acc.w_st.push(pkt_slot);
            acc.w_s1.push(dst_count);
        }
        SolverOp::EventTransformS1 {
            in_slot,
            out_slot,
            transpose,
            gain,
            min_vel,
            dst_gate,
        } => {
            acc.r_st.push(in_slot);
            acc.w_st.push(out_slot);
            acc.r_s1.extend_from_slice(&[transpose, gain, min_vel]);
            acc.w_s1.push(dst_gate);
        }
        SolverOp::VoiceAllocateV4 {
            pool_slot,
            event_slot,
            dst_pitch,
            dst_vel,
            dst_gate,
            dst_trig,
            ..
        } => {
            acc.r_st.push(pool_slot);
            acc.w_st.push(pool_slot);
            acc.r_st.push(event_slot);
            acc.w_v4
                .extend_from_slice(&[dst_pitch, dst_vel, dst_gate, dst_trig]);
        }
        SolverOp::SeqTimerS1(idx) => {
            let d = arena.seq_timers[idx];
            acc.r_st.push(d.state_slot);
            acc.w_st.push(d.state_slot);
            acc.r_st.push(d.transport_slot);
            acc.r_s1
                .extend_from_slice(&[d.clk_in, d.clk_period, d.rst_in, d.launch_in]);
            acc.w_s1.extend_from_slice(&[
                d.dst_tick,
                d.dst_restart,
                d.dst_index,
                d.dst_phase,
                d.dst_samples,
            ]);
        }
        SolverOp::SeqAxisS1(idx) => {
            let d = arena.seq_axes[idx];
            acc.r_st.push(d.state_slot);
            acc.w_st.push(d.state_slot);
            if let Some(gs) = d.gate_slot {
                acc.r_st.push(gs);
            }
            acc.r_s1
                .extend_from_slice(&[d.row_offset_reg, d.addr_reg, d.advance_reg, d.reset_reg]);
            acc.w_s1
                .extend_from_slice(&[d.dst_moved, d.dst_index, d.dst_step, d.dst_end]);
        }
        SolverOp::ChordArpS1(idx) => {
            let d = arena.chord_arps[idx];
            acc.r_st.push(d.state_slot);
            acc.w_st.push(d.state_slot);
            acc.r_st.push(d.notes_slot);
            acc.w_st.push(d.event_slot);
            acc.r_s1.extend_from_slice(&[
                d.octaves_reg,
                d.repeats_reg,
                d.inherit_reg,
                d.tick_reg,
                d.reset_reg,
            ]);
            acc.w_s1
                .extend_from_slice(&[d.dst_res, d.dst_pitch, d.dst_vel]);
        }
        _ => {}
    }
}

pub(crate) fn inspect_op(op: DecodedOp, arena: &SolverArena, acc: &mut OpAccess) {
    acc.clear();
    match op {
        DecodedOp::ConstV4 { dst, .. } | DecodedOp::VoiceIndexV4 { dst } => acc.w_v4.push(dst),
        DecodedOp::ConstS1 { dst, .. } => acc.w_s1.push(dst),
        DecodedOp::JumpIfLeS1 { lhs, rhs, .. } => acc.r_s1.extend_from_slice(&[lhs, rhs]),
        DecodedOp::Jump { .. } => {}
        DecodedOp::SplatS1ToV4 { src, dst } | DecodedOp::WriteLaneFromS1 { src, dst, .. } => {
            acc.r_s1.push(src);
            acc.w_v4.push(dst);
        }
        DecodedOp::ExtractLaneToS1 { src, dst, .. } | DecodedOp::ReduceV4ToS1 { src, dst, .. } => {
            acc.r_v4.push(src);
            acc.w_s1.push(dst);
        }
        DecodedOp::StateReadV4 { slot, dst, .. } => {
            acc.r_st.push(slot);
            acc.w_v4.push(dst);
        }
        DecodedOp::StateWriteV4 { slot, src, .. } => {
            acc.w_st.push(slot);
            acc.r_v4.push(src);
        }
        DecodedOp::StateReadS1 { slot, dst, .. } => {
            acc.r_st.push(slot);
            acc.w_s1.push(dst);
        }
        DecodedOp::StateWriteS1 { slot, src, .. } => {
            acc.w_st.push(slot);
            acc.r_s1.push(src);
        }
        DecodedOp::NoiseBipolarV4 { slot, dst, .. } => {
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.w_v4.push(dst);
        }
        DecodedOp::NoiseBipolarS1 { slot, dst, .. } => {
            acc.r_st.push(slot);
            acc.w_st.push(slot);
            acc.w_s1.push(dst);
        }
        DecodedOp::StateIndexReadV4 { slot, idx, dst, .. } => {
            acc.r_st.push(slot);
            acc.r_v4.push(idx);
            acc.w_v4.push(dst);
        }
        DecodedOp::StateIndexReadS1 { slot, idx, dst, .. } => {
            acc.r_st.push(slot);
            acc.r_s1.push(idx);
            acc.w_s1.push(dst);
        }
        DecodedOp::StateIndexWriteS1 { slot, idx, src, .. } => {
            acc.w_st.push(slot);
            acc.r_s1.extend_from_slice(&[idx, src]);
        }
        DecodedOp::UnaryV4 { src, dst, .. } => {
            acc.r_v4.push(src);
            acc.w_v4.push(dst);
        }
        DecodedOp::UnaryS1 { src, dst, .. } => {
            acc.r_s1.push(src);
            acc.w_s1.push(dst);
        }
        DecodedOp::BinaryV4 { lhs, rhs, dst, .. } => {
            acc.r_v4.extend_from_slice(&[lhs, rhs]);
            acc.w_v4.push(dst);
        }
        DecodedOp::BinaryS1 { lhs, rhs, dst, .. } => {
            acc.r_s1.extend_from_slice(&[lhs, rhs]);
            acc.w_s1.push(dst);
        }
        DecodedOp::TernaryV4 { a, b, c, dst, .. } => {
            acc.r_v4.extend_from_slice(&[a, b, c]);
            acc.w_v4.push(dst);
        }
        DecodedOp::TernaryS1 { a, b, c, dst, .. } => {
            acc.r_s1.extend_from_slice(&[a, b, c]);
            acc.w_s1.push(dst);
        }
        DecodedOp::SelectV4 {
            lhs,
            rhs,
            t,
            f,
            dst,
            ..
        } => {
            acc.r_v4.extend_from_slice(&[lhs, rhs, t, f]);
            acc.w_v4.push(dst);
        }
        DecodedOp::SelectS1 {
            lhs,
            rhs,
            t,
            f,
            dst,
            ..
        } => {
            acc.r_s1.extend_from_slice(&[lhs, rhs, t, f]);
            acc.w_s1.push(dst);
        }
        DecodedOp::Solver(sop) => {
            if !record_solver_filter_delay(sop, arena, acc)
                && !record_solver_modal_slab(sop, arena, acc)
            {
                record_solver_routing(sop, arena, acc);
            }
        }
    }
}

struct SegSummary {
    r_s1: Vec<bool>,
    w_s1: Vec<bool>,
    r_v4: Vec<bool>,
    w_v4: Vec<bool>,
    st: Vec<bool>,
    w_st: Vec<bool>,
    ext_effect: bool,
}

fn summarize_segment(
    seg: &Segment,
    arena: &SolverArena,
    num_s1: usize,
    num_v4: usize,
    num_states: usize,
) -> SegSummary {
    let mut sum = SegSummary {
        r_s1: vec![false; num_s1],
        w_s1: vec![false; num_s1],
        r_v4: vec![false; num_v4],
        w_v4: vec![false; num_v4],
        st: vec![false; num_states],
        w_st: vec![false; num_states],
        ext_effect: false,
    };
    for &g in &seg.guard_s1 {
        sum.r_s1[g] = true;
    }
    for &g in &seg.guard_v4 {
        sum.r_v4[g] = true;
    }
    let mut acc = OpAccess::default();
    for &op in &seg.ops {
        inspect_op(op, arena, &mut acc);
        sum.ext_effect |= acc.ext_effect;
        for &r in &acc.r_s1 {
            sum.r_s1[r] = true;
        }
        for &r in &acc.w_s1 {
            sum.w_s1[r] = true;
        }
        for &r in &acc.r_v4 {
            sum.r_v4[r] = true;
        }
        for &r in &acc.w_v4 {
            sum.w_v4[r] = true;
        }
        for &s in acc.r_st.iter().chain(acc.w_st.iter()) {
            sum.st[s] = true;
        }
        for &s in &acc.w_st {
            sum.w_st[s] = true;
        }
    }
    sum
}

fn disjoint(a: &[bool], b: &[bool]) -> bool {
    a.iter().zip(b.iter()).all(|(&x, &y)| !(x && y))
}

fn can_hoist_tick_before_sample(sample: &SegSummary, tick: &SegSummary) -> bool {
    !tick.ext_effect
        && disjoint(&tick.r_s1, &sample.w_s1)
        && disjoint(&tick.r_v4, &sample.w_v4)
        && disjoint(&tick.w_s1, &sample.r_s1)
        && disjoint(&tick.w_s1, &sample.w_s1)
        && disjoint(&tick.w_v4, &sample.r_v4)
        && disjoint(&tick.w_v4, &sample.w_v4)
        && disjoint(&tick.st, &sample.st)
}

fn compute_jump_closures(ops: &[DecodedOp]) -> Vec<Option<(usize, usize)>> {
    let n = ops.len();
    let mut intervals: Vec<(usize, usize)> = Vec::new();
    for (idx, &op) in ops.iter().enumerate() {
        if let DecodedOp::JumpIfLeS1 { skip, .. } | DecodedOp::Jump { skip } = op {
            let end = (idx + skip).min(n.saturating_sub(1));
            if end > idx {
                intervals.push((idx, end));
            }
        }
    }
    let merged = merge_intervals(intervals);
    let mut out = vec![None; n];
    for (l, r) in merged {
        for slot in &mut out[l..=r] {
            *slot = Some((l, r));
        }
    }
    out
}

struct SplitNeeds {
    s1: Vec<bool>,
    v4: Vec<bool>,
    st: Vec<bool>,
}

fn mark_op_into_pre(acc: &OpAccess, forbidden_st: &[bool], needs: &mut SplitNeeds) -> bool {
    if acc.ext_effect
        || acc.r_st.iter().any(|&s| forbidden_st[s])
        || acc.w_st.iter().any(|&s| forbidden_st[s])
    {
        return false;
    }
    for &r in &acc.r_s1 {
        needs.s1[r] = true;
    }
    for &r in &acc.r_v4 {
        needs.v4[r] = true;
    }
    for &s in acc.r_st.iter().chain(acc.w_st.iter()) {
        needs.st[s] = true;
    }
    true
}

fn propagate_mod_param_needs(
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    needs: &mut SplitNeeds,
) -> bool {
    let mut added = false;
    for mp in modulated_params {
        let spec = param_specs[mp.param_idx];
        let param_needed = if spec.is_v4 {
            needs.v4[spec.out_reg]
        } else {
            needs.s1[spec.out_reg]
        };
        if !param_needed {
            continue;
        }
        for r in &mp.routes {
            if r.src_is_v4 && !needs.v4[r.src_reg] {
                needs.v4[r.src_reg] = true;
                added = true;
            } else if !r.src_is_v4 && !needs.s1[r.src_reg] {
                needs.s1[r.src_reg] = true;
                added = true;
            }
            if r.has_side {
                if r.side_is_v4 && !needs.v4[r.side_reg] {
                    needs.v4[r.side_reg] = true;
                    added = true;
                } else if !r.side_is_v4 && !needs.s1[r.side_reg] {
                    needs.s1[r.side_reg] = true;
                    added = true;
                }
            }
        }
    }
    added
}

fn expand_pre_slice(
    ops: &[DecodedOp],
    tick_sum: &SegSummary,
    forbidden_st: &[bool],
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    arena: &SolverArena,
    num_states: usize,
) -> Option<(Vec<bool>, usize)> {
    let n = ops.len();
    let jump_spans = compute_jump_closures(ops);
    let mut in_pre = vec![false; n];
    let mut needs = SplitNeeds {
        s1: tick_sum.r_s1.clone(),
        v4: tick_sum.r_v4.clone(),
        st: vec![false; num_states],
    };
    let mut acc = OpAccess::default();
    let mut changed = true;
    while changed {
        changed = propagate_mod_param_needs(param_specs, modulated_params, &mut needs);
        for k in (0..n).rev() {
            if in_pre[k] {
                continue;
            }
            inspect_op(ops[k], arena, &mut acc);
            let hit = acc.w_s1.iter().any(|&r| needs.s1[r])
                || acc.w_v4.iter().any(|&r| needs.v4[r])
                || acc.r_st.iter().any(|&s| needs.st[s])
                || acc.w_st.iter().any(|&s| needs.st[s]);
            if !hit {
                continue;
            }
            let (l, r) = jump_spans[k].unwrap_or((k, k));
            for idx in l..=r {
                if !in_pre[idx] {
                    inspect_op(ops[idx], arena, &mut acc);
                    if !mark_op_into_pre(&acc, forbidden_st, &mut needs) {
                        return None;
                    }
                    in_pre[idx] = true;
                    changed = true;
                }
            }
        }
    }
    let count = in_pre.iter().filter(|&&b| b).count();
    (count > 0 && count < n).then_some((in_pre, count))
}

fn verify_pre_post_partition(
    ops: &[DecodedOp],
    in_pre: &[bool],
    arena: &SolverArena,
    num_s1: usize,
    num_v4: usize,
    num_states: usize,
) -> bool {
    let mut pre_r_s1 = vec![false; num_s1];
    let mut pre_w_s1 = vec![false; num_s1];
    let mut pre_r_v4 = vec![false; num_v4];
    let mut pre_w_v4 = vec![false; num_v4];
    let mut pre_r_st = vec![false; num_states];
    let mut pre_w_st = vec![false; num_states];
    let mut acc = OpAccess::default();

    for (k, &op) in ops.iter().enumerate().rev() {
        inspect_op(op, arena, &mut acc);
        if in_pre[k] {
            for &r in &acc.r_s1 {
                pre_r_s1[r] = true;
            }
            for &r in &acc.w_s1 {
                pre_w_s1[r] = true;
            }
            for &r in &acc.r_v4 {
                pre_r_v4[r] = true;
            }
            for &r in &acc.w_v4 {
                pre_w_v4[r] = true;
            }
            for &s in &acc.r_st {
                pre_r_st[s] = true;
            }
            for &s in &acc.w_st {
                pre_w_st[s] = true;
            }
        } else {
            let hazard = acc.w_s1.iter().any(|&r| pre_r_s1[r] || pre_w_s1[r])
                || acc.r_s1.iter().any(|&r| pre_w_s1[r])
                || acc.w_v4.iter().any(|&r| pre_r_v4[r] || pre_w_v4[r])
                || acc.r_v4.iter().any(|&r| pre_w_v4[r])
                || acc.w_st.iter().any(|&s| pre_r_st[s] || pre_w_st[s])
                || acc.r_st.iter().any(|&s| pre_w_st[s]);
            if hazard {
                return false;
            }
        }
    }
    true
}

/// Partitions a `Sample` segment immediately preceding a `tick16` segment into `(pre_seg, post_seg)`
/// where `pre_seg` is the minimal closed slice computing `tick`'s inputs/guards and `post_seg` sinks
/// below `tick` into the post-tick sample stage.
#[allow(clippy::too_many_arguments)]
fn try_split_sample_for_tick(
    sample: &Segment,
    tick_sum: &SegSummary,
    later_written_st: &[bool],
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    arena: &SolverArena,
    num_s1: usize,
    num_v4: usize,
    num_states: usize,
) -> Option<(Segment, Segment)> {
    if tick_sum.ext_effect {
        return None;
    }
    let forbidden_st: Vec<bool> = (0..num_states)
        .map(|s| tick_sum.st[s] || later_written_st[s])
        .collect();
    let (in_pre, pre_count) = expand_pre_slice(
        &sample.ops,
        tick_sum,
        &forbidden_st,
        param_specs,
        modulated_params,
        arena,
        num_states,
    )?;
    if !verify_pre_post_partition(&sample.ops, &in_pre, arena, num_s1, num_v4, num_states) {
        return None;
    }
    let mut pre_ops = Vec::with_capacity(pre_count);
    let mut post_ops = Vec::with_capacity(sample.ops.len() - pre_count);
    for (k, &op) in sample.ops.iter().enumerate() {
        if in_pre[k] {
            pre_ops.push(op);
        } else {
            post_ops.push(op);
        }
    }
    let make_half = |ops: Vec<DecodedOp>| Segment {
        poly: sample.poly,
        unified: sample.unified,
        tick16: false,
        initialized: false,
        guard_s1: Vec::new(),
        guard_v4: Vec::new(),
        prev_s1: Vec::new(),
        prev_v4: Vec::new(),
        ops,
    };
    let pre_seg = make_half(pre_ops);
    let post_seg = make_half(post_ops);
    let post_sum = summarize_segment(&post_seg, arena, num_s1, num_v4, num_states);
    can_hoist_tick_before_sample(&post_sum, tick_sum).then_some((pre_seg, post_seg))
}

fn merge_compatible_segments(segments: Vec<Segment>, num_groups: usize) -> Vec<Segment> {
    let mut merged: Vec<Segment> = Vec::with_capacity(segments.len());
    for seg in segments {
        if let Some(prev) = merged.last_mut()
            && prev.tick16 == seg.tick16
            && prev.guard_s1 == seg.guard_s1
            && prev.guard_v4 == seg.guard_v4
            && ((prev.poly == seg.poly && prev.unified == seg.unified)
                || (!seg.tick16 && num_groups == 1))
        {
            if prev.poly != seg.poly || prev.unified || seg.unified {
                prev.unified = true;
                prev.poly = false;
            }
            prev.ops.extend_from_slice(&seg.ops);
        } else {
            merged.push(seg);
        }
    }
    merged
}

fn hoist_consts_from_ops(
    ops: &[DecodedOp],
    s1_writes: &[u32],
    v4_writes: &[u32],
    init_s1: &mut Vec<(usize, f64)>,
    init_v4: &mut Vec<(usize, f64)>,
) -> Vec<DecodedOp> {
    let mut keep = Vec::with_capacity(ops.len());
    let mut prefix = Vec::with_capacity(ops.len() + 1);
    prefix.push(0_usize);
    let mut count = 0_usize;
    for &op in ops {
        let hoisted = match op {
            DecodedOp::ConstS1 { dst, val } if s1_writes[dst] == 1 => {
                init_s1.push((dst, val));
                true
            }
            DecodedOp::ConstV4 { dst, val } if v4_writes[dst] == 1 => {
                init_v4.push((dst, val));
                true
            }
            _ => false,
        };
        keep.push(!hoisted);
        if !hoisted {
            count += 1;
        }
        prefix.push(count);
    }
    let mut out = Vec::with_capacity(count);
    for (i, &op) in ops.iter().enumerate() {
        if !keep[i] {
            continue;
        }
        let new_i = prefix[i];
        let patched = match op {
            DecodedOp::JumpIfLeS1 { lhs, rhs, skip } => DecodedOp::JumpIfLeS1 {
                lhs,
                rhs,
                skip: prefix[i + 1 + skip] - (new_i + 1),
            },
            DecodedOp::Jump { skip } => DecodedOp::Jump {
                skip: prefix[i + 1 + skip] - (new_i + 1),
            },
            other => other,
        };
        out.push(patched);
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn refine_svf_aux_usage(
    segments: &[Segment],
    arena: &mut SolverArena,
    modulated_params: &[ModulatedParam],
    out_l_reg: Option<usize>,
    out_r_reg: Option<usize>,
    num_s1: usize,
    num_v4: usize,
) {
    if arena.svf_zdfs.is_empty() {
        return;
    }
    let mut read_s1 = vec![false; num_s1];
    let mut read_v4 = vec![false; num_v4];
    if let Some(l) = out_l_reg {
        read_s1[l] = true;
    }
    if let Some(r) = out_r_reg {
        read_s1[r] = true;
    }
    for mp in modulated_params {
        for r in &mp.routes {
            if r.src_is_v4 {
                read_v4[r.src_reg] = true;
            } else {
                read_s1[r.src_reg] = true;
            }
            if r.has_side {
                if r.side_is_v4 {
                    read_v4[r.side_reg] = true;
                } else {
                    read_s1[r.side_reg] = true;
                }
            }
        }
    }
    let mut acc = OpAccess::default();
    for seg in segments {
        for &g in &seg.guard_s1 {
            read_s1[g] = true;
        }
        for &g in &seg.guard_v4 {
            read_v4[g] = true;
        }
        for &op in &seg.ops {
            inspect_op(op, arena, &mut acc);
            for &r in &acc.r_s1 {
                read_s1[r] = true;
            }
            for &r in &acc.r_v4 {
                read_v4[r] = true;
            }
        }
    }
    for seg in segments {
        for &op in &seg.ops {
            match op {
                DecodedOp::Solver(SolverOp::SvfZdfV4(idx)) => {
                    let d = &mut arena.svf_zdfs[idx];
                    d.aux_used = read_v4[d.dst_high] || read_v4[d.dst_band] || read_v4[d.dst_notch];
                }
                DecodedOp::Solver(SolverOp::SvfZdfS1(idx)) => {
                    let d = &mut arena.svf_zdfs[idx];
                    d.aux_used = read_s1[d.dst_high] || read_s1[d.dst_band] || read_s1[d.dst_notch];
                }
                _ => {}
            }
        }
    }
}

fn merge_intervals(mut spans: Vec<(usize, usize)>) -> Vec<(usize, usize)> {
    if spans.is_empty() {
        return spans;
    }
    spans.sort_unstable_by_key(|s| (s.0, s.1));
    let mut merged = Vec::with_capacity(spans.len());
    let mut cur = spans[0];
    for &(l, r) in &spans[1..] {
        if l <= cur.1 {
            cur.1 = cur.1.max(r);
        } else {
            merged.push(cur);
            cur = (l, r);
        }
    }
    merged.push(cur);
    merged
}

fn make_single_or_delay_step(op: DecodedOp, ignore_delays: &[bool]) -> BlockStep {
    match op {
        DecodedOp::Solver(SolverOp::DelayReadV4 {
            slot,
            cap,
            lag,
            interp,
            dst,
        }) if ignore_delays.get(slot).copied().unwrap_or(false) => BlockStep::DelayRead16 {
            poly: true,
            slot,
            cap,
            lag,
            interp,
            dst,
        },
        DecodedOp::Solver(SolverOp::DelayReadS1 {
            slot,
            cap,
            lag,
            interp,
            dst,
        }) if ignore_delays.get(slot).copied().unwrap_or(false) => BlockStep::DelayRead16 {
            poly: false,
            slot,
            cap,
            lag,
            interp,
            dst,
        },
        DecodedOp::Solver(SolverOp::DelayWriteV4 { slot, cap, src })
            if ignore_delays.get(slot).copied().unwrap_or(false) =>
        {
            BlockStep::DelayWrite16 {
                poly: true,
                slot,
                cap,
                src,
            }
        }
        DecodedOp::Solver(SolverOp::DelayWriteS1 { slot, cap, src })
            if ignore_delays.get(slot).copied().unwrap_or(false) =>
        {
            BlockStep::DelayWrite16 {
                poly: false,
                slot,
                cap,
                src,
            }
        }
        other => BlockStep::SingleOp(other),
    }
}

fn compile_slice_steps_ex(
    ops: &[DecodedOp],
    base_idx: usize,
    len: usize,
    arena: &SolverArena,
    num_states: usize,
    ignore_delays: &[bool],
) -> Vec<BlockStep> {
    if len == 0 {
        return Vec::new();
    }
    let end_excl = base_idx + len;
    let st_info = analyze_slice_states(ops, base_idx, end_excl, arena, num_states, ignore_delays);
    let mut spans = st_info.spans;

    for (idx, &op) in ops.iter().enumerate().take(end_excl).skip(base_idx) {
        match op {
            DecodedOp::JumpIfLeS1 { skip, .. } | DecodedOp::Jump { skip } if skip > 0 => {
                let target_end = (idx + skip).min(end_excl - 1);
                if target_end > idx {
                    spans.push((idx, target_end));
                }
            }
            _ => {}
        }
    }
    let merged = merge_intervals(spans);

    let mut steps = Vec::new();
    let mut cursor = base_idx;
    for (l, r) in merged {
        while cursor < l {
            steps.push(make_single_or_delay_step(ops[cursor], ignore_delays));
            cursor += 1;
        }
        if let DecodedOp::JumpIfLeS1 { lhs, rhs, skip: s1 } = ops[l]
            && l + s1 < r
            && let DecodedOp::Jump { skip: s2 } = ops[l + 1 + s1 - 1]
            && (l + s1) + s2 == r
        {
            let j_mid = l + s1;
            let then_steps = compile_slice_steps_ex(
                ops,
                l + 1,
                j_mid - (l + 1),
                arena,
                num_states,
                ignore_delays,
            );
            let else_steps =
                compile_slice_steps_ex(ops, j_mid + 1, r - j_mid, arena, num_states, ignore_delays);
            steps.push(BlockStep::UniformBranch {
                lhs,
                rhs,
                start: l,
                end: r,
                then_steps,
                else_steps,
            });
        } else if let Some((active_d, checks)) =
            try_extract_delay_checks(ops, l, r, arena, &st_info.delay_slots)
        {
            let mut next_ignore = vec![false; num_states];
            for s in 0..num_states {
                next_ignore[s] = ignore_delays.get(s).copied().unwrap_or(false) || active_d[s];
            }
            let fast_steps =
                compile_slice_steps_ex(ops, l, r - l + 1, arena, num_states, &next_ignore);
            steps.push(BlockStep::GuardedDelay {
                checks,
                fast_steps,
                start: l,
                end: r,
            });
        } else {
            steps.push(BlockStep::Recurrence {
                start: l,
                end: r,
                compiled: None,
            });
        }
        cursor = r + 1;
    }
    while cursor < end_excl {
        steps.push(make_single_or_delay_step(ops[cursor], ignore_delays));
        cursor += 1;
    }
    steps
}

fn compile_slice_steps(
    ops: &[DecodedOp],
    base_idx: usize,
    len: usize,
    arena: &SolverArena,
    num_states: usize,
) -> Vec<BlockStep> {
    compile_slice_steps_ex(ops, base_idx, len, arena, num_states, &[])
}

fn step_op_bounds(step: &BlockStep) -> Option<(usize, usize)> {
    match *step {
        BlockStep::EvalModParam { .. }
        | BlockStep::SingleOp(_)
        | BlockStep::VecBatch(_)
        | BlockStep::DelayRead16 { .. }
        | BlockStep::DelayWrite16 { .. } => None,
        BlockStep::UniformBranch { start, end, .. }
        | BlockStep::GuardedDelay { start, end, .. }
        | BlockStep::Recurrence { start, end, .. } => Some((start, end)),
    }
}

struct ArmBounds<'a> {
    lo: usize,
    hi: usize,
    first_s1: &'a [usize],
    last_s1: &'a [usize],
    first_v4: &'a [usize],
    last_v4: &'a [usize],
}

impl<'a> ArmBounds<'a> {
    fn mark(&self, poly: bool, r: usize, b_s1: &mut [bool], b_v4: &mut [bool]) {
        let (f, l) = if poly {
            (self.first_v4[r], self.last_v4[r])
        } else {
            (self.first_s1[r], self.last_s1[r])
        };
        if f < self.lo || l > self.hi {
            if poly {
                b_v4[r] = true;
            } else {
                b_s1[r] = true;
            }
        }
    }
}

fn mark_arm_writes(
    steps: &[BlockStep],
    ops: &[DecodedOp],
    arena: &SolverArena,
    arm: &ArmBounds<'_>,
    b_s1: &mut [bool],
    b_v4: &mut [bool],
) {
    let mut acc = OpAccess::default();
    for step in steps {
        match step {
            BlockStep::SingleOp(op) => {
                inspect_op(*op, arena, &mut acc);
                for &r in &acc.w_s1 {
                    arm.mark(false, r, b_s1, b_v4);
                }
                for &r in &acc.w_v4 {
                    arm.mark(true, r, b_s1, b_v4);
                }
            }
            BlockStep::DelayRead16 { poly, dst, .. } => arm.mark(*poly, *dst, b_s1, b_v4),
            BlockStep::Recurrence { start, end, .. }
            | BlockStep::GuardedDelay { start, end, .. } => {
                for &op in &ops[*start..=*end] {
                    inspect_op(op, arena, &mut acc);
                    for &r in &acc.w_s1 {
                        arm.mark(false, r, b_s1, b_v4);
                    }
                    for &r in &acc.w_v4 {
                        arm.mark(true, r, b_s1, b_v4);
                    }
                }
            }
            BlockStep::UniformBranch {
                then_steps,
                else_steps,
                ..
            } => {
                mark_arm_writes(then_steps, ops, arena, arm, b_s1, b_v4);
                mark_arm_writes(else_steps, ops, arena, arm, b_s1, b_v4);
            }
            _ => {}
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_escaped_branch_regs(
    steps: &[BlockStep],
    ops: &[DecodedOp],
    arena: &SolverArena,
    first_s1: &[usize],
    last_s1: &[usize],
    first_v4: &[usize],
    last_v4: &[usize],
    b_s1: &mut [bool],
    b_v4: &mut [bool],
) {
    for step in steps {
        match step {
            BlockStep::UniformBranch {
                start,
                end,
                then_steps,
                else_steps,
                ..
            } => {
                let j_mid = match ops[*start] {
                    DecodedOp::JumpIfLeS1 { skip, .. } => *start + skip,
                    _ => *start,
                };
                if j_mid > *start + 1 {
                    let arm = ArmBounds {
                        lo: *start + 1,
                        hi: j_mid - 1,
                        first_s1,
                        last_s1,
                        first_v4,
                        last_v4,
                    };
                    mark_arm_writes(then_steps, ops, arena, &arm, b_s1, b_v4);
                }
                if *end > j_mid {
                    let arm = ArmBounds {
                        lo: j_mid + 1,
                        hi: *end,
                        first_s1,
                        last_s1,
                        first_v4,
                        last_v4,
                    };
                    mark_arm_writes(else_steps, ops, arena, &arm, b_s1, b_v4);
                }
                collect_escaped_branch_regs(
                    then_steps, ops, arena, first_s1, last_s1, first_v4, last_v4, b_s1, b_v4,
                );
                collect_escaped_branch_regs(
                    else_steps, ops, arena, first_s1, last_s1, first_v4, last_v4, b_s1, b_v4,
                );
            }
            BlockStep::GuardedDelay { fast_steps, .. } => {
                collect_escaped_branch_regs(
                    fast_steps, ops, arena, first_s1, last_s1, first_v4, last_v4, b_s1, b_v4,
                );
            }
            _ => {}
        }
    }
}

fn collect_branch_arm_writes(
    steps: &[BlockStep],
    ops: &[DecodedOp],
    arena: &SolverArena,
    in_branch: bool,
    arm_s1: &mut [bool],
    arm_v4: &mut [bool],
) {
    let mut acc = OpAccess::default();
    for step in steps {
        match step {
            BlockStep::UniformBranch {
                then_steps,
                else_steps,
                ..
            } => {
                collect_branch_arm_writes(then_steps, ops, arena, true, arm_s1, arm_v4);
                collect_branch_arm_writes(else_steps, ops, arena, true, arm_s1, arm_v4);
            }
            BlockStep::GuardedDelay { fast_steps, .. } => {
                collect_branch_arm_writes(fast_steps, ops, arena, in_branch, arm_s1, arm_v4);
            }
            BlockStep::SingleOp(op) if in_branch => {
                inspect_op(*op, arena, &mut acc);
                for &r in &acc.w_s1 {
                    arm_s1[r] = true;
                }
                for &r in &acc.w_v4 {
                    arm_v4[r] = true;
                }
            }
            BlockStep::DelayRead16 { poly, dst, .. } if in_branch => {
                if *poly {
                    arm_v4[*dst] = true;
                } else {
                    arm_s1[*dst] = true;
                }
            }
            BlockStep::Recurrence { start, end, .. } if in_branch => {
                for &op in &ops[*start..=*end] {
                    inspect_op(op, arena, &mut acc);
                    for &r in &acc.w_s1 {
                        arm_s1[r] = true;
                    }
                    for &r in &acc.w_v4 {
                        arm_v4[r] = true;
                    }
                }
            }
            _ => {}
        }
    }
}

struct RegTimeline {
    last_write_s1: Vec<Option<usize>>,
    last_write_v4: Vec<Option<usize>>,
    first_write_s1: Vec<usize>,
    first_write_v4: Vec<usize>,
    first_read_s1: Vec<usize>,
    first_read_v4: Vec<usize>,
    wrote_s1: Vec<bool>,
    wrote_v4: Vec<bool>,
    read_any_s1: Vec<bool>,
    read_any_v4: Vec<bool>,
    written_states: Vec<bool>,
}

fn build_reg_timeline(
    sample_ops: &[DecodedOp],
    arena: &SolverArena,
    out_l_reg: Option<usize>,
    out_r_reg: Option<usize>,
    num_s1: usize,
    num_v4: usize,
    num_states: usize,
) -> RegTimeline {
    let mut tl = RegTimeline {
        last_write_s1: vec![None; num_s1],
        last_write_v4: vec![None; num_v4],
        first_write_s1: vec![usize::MAX; num_s1],
        first_write_v4: vec![usize::MAX; num_v4],
        first_read_s1: vec![usize::MAX; num_s1],
        first_read_v4: vec![usize::MAX; num_v4],
        wrote_s1: vec![false; num_s1],
        wrote_v4: vec![false; num_v4],
        read_any_s1: vec![false; num_s1],
        read_any_v4: vec![false; num_v4],
        written_states: vec![false; num_states],
    };
    let mut acc = OpAccess::default();
    for (idx, &op) in sample_ops.iter().enumerate() {
        inspect_op(op, arena, &mut acc);
        for &r in &acc.r_s1 {
            tl.read_any_s1[r] = true;
            tl.first_read_s1[r] = tl.first_read_s1[r].min(idx);
        }
        for &r in &acc.r_v4 {
            tl.read_any_v4[r] = true;
            tl.first_read_v4[r] = tl.first_read_v4[r].min(idx);
        }
        for &r in &acc.w_s1 {
            tl.wrote_s1[r] = true;
            tl.first_write_s1[r] = tl.first_write_s1[r].min(idx);
            tl.last_write_s1[r] = Some(idx);
        }
        for &r in &acc.w_v4 {
            tl.wrote_v4[r] = true;
            tl.first_write_v4[r] = tl.first_write_v4[r].min(idx);
            tl.last_write_v4[r] = Some(idx);
        }
        for &s in &acc.w_st {
            tl.written_states[s] = true;
        }
    }
    if let Some(l) = out_l_reg {
        tl.read_any_s1[l] = true;
    }
    if let Some(r) = out_r_reg {
        tl.read_any_s1[r] = true;
    }
    tl
}

fn schedule_mod_params(
    raw_steps: &[BlockStep],
    m: usize,
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    tl: &mut RegTimeline,
) -> Option<Vec<Vec<BlockStep>>> {
    let mut op_to_step = vec![0_usize; m + 1];
    let mut op_step_end = vec![0_usize; m];
    let mut cur_op = 0_usize;
    for (si, step) in raw_steps.iter().enumerate() {
        if let Some((s, e)) = step_op_bounds(step) {
            for k in s..=e {
                op_to_step[k] = si;
                op_step_end[k] = e;
            }
            cur_op = e + 1;
        } else {
            op_to_step[cur_op] = si;
            op_step_end[cur_op] = cur_op;
            cur_op += 1;
        }
    }
    op_to_step[m] = raw_steps.len();

    let mut mod_at_step: Vec<Vec<BlockStep>> = vec![Vec::new(); raw_steps.len() + 1];
    for (mp_idx, mp) in modulated_params.iter().enumerate() {
        let spec = param_specs[mp.param_idx];
        let first_read = if spec.is_v4 {
            tl.first_read_v4[spec.out_reg].min(m)
        } else {
            tl.first_read_s1[spec.out_reg].min(m)
        };
        let mut min_after_op = 0_usize;
        let mut src_from_prev = Vec::with_capacity(mp.routes.len());
        let mut side_from_prev = Vec::with_capacity(mp.routes.len());
        for r in &mp.routes {
            let sw = if r.src_is_v4 {
                tl.read_any_v4[r.src_reg] = true;
                tl.last_write_v4[r.src_reg]
            } else {
                tl.read_any_s1[r.src_reg] = true;
                tl.last_write_s1[r.src_reg]
            };
            src_from_prev.push(sw.is_some());
            if let Some(w) = sw {
                if op_step_end[w] >= first_read {
                    return None;
                }
                min_after_op = min_after_op.max(op_step_end[w] + 1);
            }
            let sdw = if !r.has_side {
                None
            } else if r.side_is_v4 {
                tl.read_any_v4[r.side_reg] = true;
                tl.last_write_v4[r.side_reg]
            } else {
                tl.read_any_s1[r.side_reg] = true;
                tl.last_write_s1[r.side_reg]
            };
            side_from_prev.push(sdw.is_some());
            if let Some(w) = sdw {
                if op_step_end[w] >= first_read {
                    return None;
                }
                min_after_op = min_after_op.max(op_step_end[w] + 1);
            }
        }
        let target_step = op_to_step[min_after_op];
        if target_step > op_to_step[first_read] {
            return None;
        }
        mod_at_step[target_step].push(BlockStep::EvalModParam {
            mp_idx,
            src_from_prev,
            side_from_prev,
        });
        if spec.is_v4 {
            tl.wrote_v4[spec.out_reg] = true;
        } else {
            tl.wrote_s1[spec.out_reg] = true;
        }
    }
    Some(mod_at_step)
}

enum RawStageDesc {
    Tick {
        seg_idx: usize,
        at_step: usize,
        sync_s1: Vec<usize>,
        sync_v4: Vec<usize>,
        out_s1: Vec<usize>,
        out_v4: Vec<usize>,
    },
    Sample {
        step_start: usize,
        step_end: usize,
    },
}

fn tick_writes_any(seg: &Segment, arena: &SolverArena, forbidden_st: &[bool]) -> bool {
    let mut acc = OpAccess::default();
    for &op in &seg.ops {
        inspect_op(op, arena, &mut acc);
        if acc.ext_effect || acc.w_st.iter().any(|&s| forbidden_st[s]) {
            return true;
        }
    }
    false
}

fn compute_op_touch_bounds(
    sample_ops: &[DecodedOp],
    arena: &SolverArena,
    num_s1: usize,
    num_v4: usize,
) -> (Vec<usize>, Vec<usize>, Vec<usize>, Vec<usize>) {
    let mut tf_s1 = vec![usize::MAX; num_s1];
    let mut tl_s1 = vec![0_usize; num_s1];
    let mut tf_v4 = vec![usize::MAX; num_v4];
    let mut tl_v4 = vec![0_usize; num_v4];
    let mut acc = OpAccess::default();
    for (idx, &op) in sample_ops.iter().enumerate() {
        inspect_op(op, arena, &mut acc);
        for &r in acc.r_s1.iter().chain(acc.w_s1.iter()) {
            tf_s1[r] = tf_s1[r].min(idx);
            tl_s1[r] = tl_s1[r].max(idx);
        }
        for &r in acc.r_v4.iter().chain(acc.w_v4.iter()) {
            tf_v4[r] = tf_v4[r].min(idx);
            tl_v4[r] = tl_v4[r].max(idx);
        }
    }
    (tf_s1, tl_s1, tf_v4, tl_v4)
}

#[allow(clippy::too_many_arguments)]
fn compute_pinned_and_cross_regs(
    sample_ops: &[DecodedOp],
    stages: &[PlanStage],
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    out_l_reg: Option<usize>,
    out_r_reg: Option<usize>,
    tl: &RegTimeline,
    static_seed_s1: &[usize],
    static_seed_v4: &[usize],
    branch_seed_s1: &[usize],
    branch_seed_v4: &[usize],
    num_s1: usize,
    num_v4: usize,
) -> (Vec<bool>, Vec<bool>, Vec<usize>, Vec<usize>) {
    let mut pin_s1 = vec![false; num_s1];
    let mut pin_v4 = vec![false; num_v4];
    for &r in static_seed_s1.iter().chain(branch_seed_s1.iter()) {
        pin_s1[r] = true;
    }
    for &r in static_seed_v4.iter().chain(branch_seed_v4.iter()) {
        pin_v4[r] = true;
    }
    for spec in param_specs {
        if spec.is_v4 && spec.out_reg < num_v4 {
            pin_v4[spec.out_reg] = true;
        } else if !spec.is_v4 && spec.out_reg < num_s1 {
            pin_s1[spec.out_reg] = true;
        }
    }
    let mut cross_s1_mask = vec![false; num_s1];
    let mut cross_v4_mask = vec![false; num_v4];
    for &r in branch_seed_s1 {
        cross_s1_mask[r] |= tl.wrote_s1[r];
    }
    for &r in branch_seed_v4 {
        cross_v4_mask[r] |= tl.wrote_v4[r];
    }
    for &op in sample_ops {
        match op {
            DecodedOp::ReduceV4ToS1 { src: r, .. }
            | DecodedOp::ExtractLaneToS1 { src: r, .. }
            | DecodedOp::WriteLaneFromS1 { dst: r, .. } => {
                pin_v4[r] = true;
                cross_v4_mask[r] |= tl.wrote_v4[r];
            }
            _ => {}
        }
    }
    for mp in modulated_params {
        for r in &mp.routes {
            if r.src_is_v4 {
                pin_v4[r.src_reg] = true;
                cross_v4_mask[r.src_reg] |= tl.wrote_v4[r.src_reg];
            } else {
                pin_s1[r.src_reg] = true;
                cross_s1_mask[r.src_reg] |= tl.wrote_s1[r.src_reg];
            }
            if r.has_side {
                if r.side_is_v4 {
                    pin_v4[r.side_reg] = true;
                    cross_v4_mask[r.side_reg] |= tl.wrote_v4[r.side_reg];
                } else {
                    pin_s1[r.side_reg] = true;
                    cross_s1_mask[r.side_reg] |= tl.wrote_s1[r.side_reg];
                }
            }
        }
    }
    for stg in stages {
        if let PlanStage::Tick {
            sync_s1,
            sync_v4,
            out_s1,
            out_v4,
            ..
        } = stg
        {
            for &r in sync_s1 {
                pin_s1[r] = true;
            }
            for &r in sync_v4 {
                pin_v4[r] = true;
            }
            for &r in out_s1 {
                if tl.read_any_s1[r] || tl.wrote_s1[r] {
                    pin_s1[r] = true;
                }
            }
            for &r in out_v4 {
                if tl.read_any_v4[r] || tl.wrote_v4[r] {
                    pin_v4[r] = true;
                }
            }
        }
    }
    if let Some(l) = out_l_reg {
        pin_s1[l] = true;
    }
    if let Some(r) = out_r_reg {
        pin_s1[r] = true;
    }
    let cross_s1 = (0..num_s1).filter(|&r| cross_s1_mask[r]).collect();
    let cross_v4 = (0..num_v4).filter(|&r| cross_v4_mask[r]).collect();
    (pin_s1, pin_v4, cross_s1, cross_v4)
}

fn assemble_plan_stages(
    stage_descs: Vec<RawStageDesc>,
    raw_steps: Vec<BlockStep>,
    mut mod_at_step: Vec<Vec<BlockStep>>,
) -> Vec<PlanStage> {
    let raw_len = raw_steps.len();
    let mut raw_opts: Vec<Option<BlockStep>> = raw_steps.into_iter().map(Some).collect();
    let mut stages: Vec<PlanStage> = Vec::with_capacity(stage_descs.len() + 1);
    for desc in stage_descs {
        match desc {
            RawStageDesc::Tick {
                seg_idx,
                at_step,
                sync_s1,
                sync_v4,
                out_s1,
                out_v4,
            } => {
                if !mod_at_step[at_step].is_empty() {
                    let mut pre = Vec::new();
                    pre.append(&mut mod_at_step[at_step]);
                    stages.push(PlanStage::Sample { steps: pre });
                }
                stages.push(PlanStage::Tick {
                    seg_idx,
                    sync_s1,
                    sync_v4,
                    out_s1,
                    out_v4,
                });
            }
            RawStageDesc::Sample {
                step_start,
                step_end,
            } => {
                let mut steps = Vec::with_capacity(step_end - step_start + 4);
                for si in step_start..step_end {
                    steps.append(&mut mod_at_step[si]);
                    if let Some(st) = raw_opts[si].take() {
                        steps.push(st);
                    }
                }
                if !steps.is_empty() {
                    stages.push(PlanStage::Sample { steps });
                }
            }
        }
    }
    if !mod_at_step[raw_len].is_empty() {
        let mut tail = Vec::new();
        tail.append(&mut mod_at_step[raw_len]);
        stages.push(PlanStage::Sample { steps: tail });
    }
    stages
}

#[allow(clippy::too_many_arguments)]
fn build_block_plan(
    segments: &[Segment],
    arena: &SolverArena,
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    out_l_reg: Option<usize>,
    out_r_reg: Option<usize>,
    num_s1: usize,
    num_v4: usize,
    num_states: usize,
) -> Option<BlockPlan> {
    let mut preceding_sample_st = vec![false; num_states];
    let mut frozen_pre_tick_st = vec![false; num_states];
    let mut sample_ops = Vec::new();
    let mut raw_steps = Vec::new();
    let mut stage_descs = Vec::with_capacity(segments.len());
    let mut tick_first_s1 = vec![usize::MAX; num_s1];
    let mut tick_first_v4 = vec![usize::MAX; num_v4];

    for (seg_idx, seg) in segments.iter().enumerate() {
        let sum = summarize_segment(seg, arena, num_s1, num_v4, num_states);
        if seg.tick16 {
            if tick_writes_any(seg, arena, &preceding_sample_st) {
                return None;
            }
            for s in 0..num_states {
                if preceding_sample_st[s] {
                    frozen_pre_tick_st[s] = true;
                }
            }
            let op_pos = sample_ops.len();
            let mut live_in_s1 = vec![false; num_s1];
            let mut live_in_v4 = vec![false; num_v4];
            let mut killed_s1 = vec![false; num_s1];
            let mut killed_v4 = vec![false; num_v4];
            for &g in &seg.guard_s1 {
                if g < num_s1 {
                    live_in_s1[g] = true;
                }
            }
            for &g in &seg.guard_v4 {
                if g < num_v4 {
                    live_in_v4[g] = true;
                }
            }
            scan_liveness_slice(
                &seg.ops,
                0,
                seg.ops.len(),
                arena,
                &mut live_in_s1,
                &mut live_in_v4,
                &mut killed_s1,
                &mut killed_v4,
            );
            let sync_s1: Vec<usize> = (0..num_s1).filter(|&r| live_in_s1[r]).collect();
            let sync_v4: Vec<usize> = (0..num_v4).filter(|&r| live_in_v4[r]).collect();
            let out_s1: Vec<usize> = (0..num_s1).filter(|&r| sum.w_s1[r]).collect();
            let out_v4: Vec<usize> = (0..num_v4).filter(|&r| sum.w_v4[r]).collect();
            for &r in &sync_s1 {
                tick_first_s1[r] = tick_first_s1[r].min(op_pos);
            }
            for &r in &sync_v4 {
                tick_first_v4[r] = tick_first_v4[r].min(op_pos);
            }
            stage_descs.push(RawStageDesc::Tick {
                seg_idx,
                at_step: raw_steps.len(),
                sync_s1,
                sync_v4,
                out_s1,
                out_v4,
            });
        } else {
            if (0..num_states).any(|s| frozen_pre_tick_st[s] && sum.w_st[s]) {
                return None;
            }
            let op_start = sample_ops.len();
            sample_ops.extend_from_slice(&seg.ops);
            for (s, &touched) in sum.st.iter().enumerate() {
                if touched {
                    preceding_sample_st[s] = true;
                }
            }
            let step_start = raw_steps.len();
            let mut sub =
                compile_slice_steps(&sample_ops, op_start, seg.ops.len(), arena, num_states);
            raw_steps.append(&mut sub);
            stage_descs.push(RawStageDesc::Sample {
                step_start,
                step_end: raw_steps.len(),
            });
        }
    }

    let m = sample_ops.len();
    let mut tl = build_reg_timeline(
        &sample_ops,
        arena,
        out_l_reg,
        out_r_reg,
        num_s1,
        num_v4,
        num_states,
    );
    for (r, first) in tick_first_s1.iter().copied().enumerate() {
        if first != usize::MAX {
            tl.read_any_s1[r] = true;
            tl.first_read_s1[r] = tl.first_read_s1[r].min(first);
        }
    }
    for (r, first) in tick_first_v4.iter().copied().enumerate() {
        if first != usize::MAX {
            tl.read_any_v4[r] = true;
            tl.first_read_v4[r] = tl.first_read_v4[r].min(first);
        }
    }

    let mod_at_step = schedule_mod_params(&raw_steps, m, param_specs, modulated_params, &mut tl)?;
    let stages = assemble_plan_stages(stage_descs, raw_steps, mod_at_step);

    let (touch_first_s1, touch_last_s1, touch_first_v4, touch_last_v4) =
        compute_op_touch_bounds(&sample_ops, arena, num_s1, num_v4);
    let mut branch_w_s1 = vec![false; num_s1];
    let mut branch_w_v4 = vec![false; num_v4];
    let mut branch_arm_w_s1 = vec![false; num_s1];
    let mut branch_arm_w_v4 = vec![false; num_v4];
    for stage in &stages {
        if let PlanStage::Sample { steps } = stage {
            collect_escaped_branch_regs(
                steps,
                &sample_ops,
                arena,
                &touch_first_s1,
                &touch_last_s1,
                &touch_first_v4,
                &touch_last_v4,
                &mut branch_w_s1,
                &mut branch_w_v4,
            );
            collect_branch_arm_writes(
                steps,
                &sample_ops,
                arena,
                false,
                &mut branch_arm_w_s1,
                &mut branch_arm_w_v4,
            );
        }
    }

    let static_seed_s1: Vec<usize> = (0..num_s1)
        .filter(|&r| tl.read_any_s1[r] && !tl.wrote_s1[r])
        .collect();
    let static_seed_v4: Vec<usize> = (0..num_v4)
        .filter(|&r| tl.read_any_v4[r] && !tl.wrote_v4[r])
        .collect();
    let branch_seed_s1: Vec<usize> = (0..num_s1)
        .filter(|&r| {
            branch_w_s1[r] || (tl.wrote_s1[r] && tl.first_read_s1[r] <= tl.first_write_s1[r])
        })
        .collect();
    let branch_seed_v4: Vec<usize> = (0..num_v4)
        .filter(|&r| {
            branch_w_v4[r] || (tl.wrote_v4[r] && tl.first_read_v4[r] <= tl.first_write_v4[r])
        })
        .collect();
    let written_s1: Vec<usize> = (0..num_s1).filter(|&r| tl.wrote_s1[r]).collect();
    let written_v4: Vec<usize> = (0..num_v4).filter(|&r| tl.wrote_v4[r]).collect();

    let (pin_s1, pin_v4, cross_block_s1, cross_block_v4) = compute_pinned_and_cross_regs(
        &sample_ops,
        &stages,
        param_specs,
        modulated_params,
        out_l_reg,
        out_r_reg,
        &tl,
        &static_seed_s1,
        &static_seed_v4,
        &branch_seed_s1,
        &branch_seed_v4,
        num_s1,
        num_v4,
    );
    let base_pin_s1 = pin_s1.clone();
    let base_pin_v4 = pin_v4.clone();
    let active_pin_s1 = pin_s1.clone();
    let active_pin_v4 = pin_v4.clone();
    let raw_stages = stages.clone();
    let (colored_ops, mut colored_stages, final_pin_s1, final_pin_v4) =
        build_colored_execution(&sample_ops, &raw_stages, arena, pin_s1, pin_v4);
    let mut stages = stages;
    let all_pin_s1 = vec![true; num_s1];
    let all_pin_v4 = vec![true; num_v4];
    attach_compiled_recurrences(&sample_ops, &mut stages, arena, &all_pin_s1, &all_pin_v4);
    attach_compiled_recurrences(
        &colored_ops,
        &mut colored_stages,
        arena,
        &final_pin_s1,
        &final_pin_v4,
    );
    let uncolored_multi = detect_multi_lane_split(
        &stages,
        &sample_ops,
        arena,
        param_specs,
        modulated_params,
        &tl.written_states,
    );
    let colored_multi = detect_multi_lane_split(
        &colored_stages,
        &colored_ops,
        arena,
        param_specs,
        modulated_params,
        &tl.written_states,
    );

    let end_colored_ops = colored_ops.clone();
    let end_colored_stages = colored_stages.clone();
    let end_colored_multi = colored_multi.clone();

    Some(BlockPlan {
        sample_ops,
        raw_stages,
        stages,
        colored_ops,
        colored_stages,
        end_colored_ops,
        end_colored_stages,
        base_pin_s1,
        base_pin_v4,
        active_mid_pin_s1: active_pin_s1.clone(),
        active_mid_pin_v4: active_pin_v4.clone(),
        active_pin_s1,
        active_pin_v4,
        wrote_s1: tl.wrote_s1,
        wrote_v4: tl.wrote_v4,
        branch_arm_w_s1,
        branch_arm_w_v4,
        static_seed_s1,
        static_seed_v4,
        branch_seed_s1,
        branch_seed_v4,
        extra_seed_s1: Vec::new(),
        extra_seed_v4: Vec::new(),
        extra_cross_s1: Vec::new(),
        extra_cross_v4: Vec::new(),
        end_sync_s1: Vec::new(),
        end_sync_v4: Vec::new(),
        cross_block_s1,
        cross_block_v4,
        written_s1,
        written_v4,
        written_states: tl.written_states,
        uncolored_multi,
        colored_multi,
        end_colored_multi,
    })
}

#[allow(clippy::too_many_arguments)]
pub fn optimize_program(
    segments: Vec<Segment>,
    arena: &mut SolverArena,
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    out_l_reg: Option<usize>,
    out_r_reg: Option<usize>,
    num_groups: usize,
    num_s1: usize,
    num_v4: usize,
    num_states: usize,
) -> OptimizedProgram {
    let mut s1_writes = vec![0_u32; num_s1];
    let mut v4_writes = vec![0_u32; num_v4];
    for p in param_specs {
        if p.is_v4 && p.out_reg < num_v4 {
            v4_writes[p.out_reg] = v4_writes[p.out_reg].saturating_add(1);
        } else if !p.is_v4 && p.out_reg < num_s1 {
            s1_writes[p.out_reg] = s1_writes[p.out_reg].saturating_add(1);
        }
    }
    let mut acc = OpAccess::default();
    for seg in &segments {
        for &op in &seg.ops {
            inspect_op(op, arena, &mut acc);
            for &r in &acc.w_s1 {
                s1_writes[r] = s1_writes[r].saturating_add(1);
            }
            for &r in &acc.w_v4 {
                v4_writes[r] = v4_writes[r].saturating_add(1);
            }
        }
    }

    let mut init_s1 = Vec::new();
    let mut init_v4 = Vec::new();
    let mut cleaned = Vec::with_capacity(segments.len());
    for mut seg in segments {
        seg.ops =
            hoist_consts_from_ops(&seg.ops, &s1_writes, &v4_writes, &mut init_s1, &mut init_v4);
        if !seg.ops.is_empty() {
            cleaned.push(seg);
        }
    }

    let mut cleaned = merge_compatible_segments(cleaned, num_groups);

    // Bubble-hoist independent `tick16` segments above preceding sample segments, splitting
    // closed guard-input slices out of preceding sample segments when needed.
    let mut sums: Vec<SegSummary> = cleaned
        .iter()
        .map(|s| summarize_segment(s, arena, num_s1, num_v4, num_states))
        .collect();
    let mut i = 1_usize;
    while i < cleaned.len() {
        let mut j = i;
        let mut inserted_split = false;
        while j > 0 && !cleaned[j - 1].tick16 && cleaned[j].tick16 {
            let mut later_w_st = vec![false; num_states];
            for later in &sums[(j + 1)..] {
                for (s, &w) in later.w_st.iter().enumerate() {
                    if w {
                        later_w_st[s] = true;
                    }
                }
            }
            if can_hoist_tick_before_sample(&sums[j - 1], &sums[j]) {
                cleaned.swap(j - 1, j);
                sums.swap(j - 1, j);
                j -= 1;
            } else if let Some((pre_seg, post_seg)) = try_split_sample_for_tick(
                &cleaned[j - 1],
                &sums[j],
                &later_w_st,
                param_specs,
                modulated_params,
                arena,
                num_s1,
                num_v4,
                num_states,
            ) {
                let pre_sum = summarize_segment(&pre_seg, arena, num_s1, num_v4, num_states);
                let post_sum = summarize_segment(&post_seg, arena, num_s1, num_v4, num_states);
                let tick_seg = cleaned[j].clone();
                let tick_sum = summarize_segment(&tick_seg, arena, num_s1, num_v4, num_states);
                cleaned[j - 1] = pre_seg;
                sums[j - 1] = pre_sum;
                cleaned[j] = tick_seg;
                sums[j] = tick_sum;
                cleaned.insert(j + 1, post_seg);
                sums.insert(j + 1, post_sum);
                inserted_split = true;
                break;
            } else {
                break;
            }
        }
        i += if inserted_split { 2 } else { 1 };
    }

    let mut merged = merge_compatible_segments(cleaned, num_groups);

    if num_groups == 1 {
        for seg in &mut merged {
            if !seg.tick16 {
                seg.ops = peel_segment_ops(&seg.ops, arena, num_states);
            }
        }
    }

    refine_svf_aux_usage(
        &merged,
        arena,
        modulated_params,
        out_l_reg,
        out_r_reg,
        num_s1,
        num_v4,
    );

    let block_plan = if num_groups == 1 {
        build_block_plan(
            &merged,
            arena,
            param_specs,
            modulated_params,
            out_l_reg,
            out_r_reg,
            num_s1,
            num_v4,
            num_states,
        )
    } else {
        None
    };

    OptimizedProgram {
        segments: merged,
        init_s1,
        init_v4,
        block_plan,
    }
}
