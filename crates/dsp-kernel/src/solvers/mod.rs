//! Load-time bounds-checked decoder and sample-rate dispatchers for domain-agnostic DSP solvers.

pub mod convolver;
pub mod delays;
pub mod filters;
pub mod modal;
pub mod routing;
pub mod sampler;
pub mod spectral_morph;
pub mod spectrum;

use std::collections::BTreeMap;

use crate::kernel::{Bounds, SampleSlab, StateSlot, WordCursor};
use crate::opcodes::*;
use crate::simd::F64x4;
use convolver::StereoConvolverInstance;
use sampler::{SAMPLER_CFG_HEADER, SAMPLER_RR_STRIDE, SAMPLER_STATE_STRIDE, SamplePlayInputs};

#[derive(Clone, Copy, Debug)]
pub struct BiquadOp {
    pub slot: usize,
    pub offset: usize,
    pub x: usize,
    pub b0: usize,
    pub b1: usize,
    pub b2: usize,
    pub a1: usize,
    pub a2: usize,
    pub dst: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct SvfZdfOp {
    pub slot: usize,
    pub offset: usize,
    pub x: usize,
    pub cut: usize,
    pub res: usize,
    pub mode: usize,
    pub circuit: usize,
    pub warmth: usize,
    pub dst_out: usize,
    pub dst_high: usize,
    pub dst_band: usize,
    pub dst_notch: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct Fdn8Op {
    pub slot: usize,
    pub in_l: usize,
    pub in_r: usize,
    pub pre_ms: usize,
    pub decay_s: usize,
    pub damp_alpha: usize,
    pub width: usize,
    pub out_l: usize,
    pub out_r: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct CoupledNetOp {
    pub state_slot: usize,
    pub cfg_slot: usize,
    pub excite_slot: Option<usize>,
    pub unison: usize,
    pub base_hz: usize,
    pub scatter: usize,
    pub pull: usize,
    pub couple: usize,
    pub disturb: usize,
    pub inject: usize,
    pub dst_sum: usize,
    pub dst_tap: usize,
    pub dst_east: usize,
    pub dst_west: usize,
    pub dst_order: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct SamplePlayOp {
    pub state_slot: usize,
    pub cfg_slot: usize,
    pub rr_slot: usize,
    pub unison: usize,
    pub trig: usize,
    pub gate: usize,
    pub attack: usize,
    pub pitch: usize,
    pub vel: usize,
    pub start_cv: usize,
    pub rate_cv: usize,
    pub select_cv: usize,
    pub lock_slab: usize,
    pub params: [usize; 17],
    pub dst_l: usize,
    pub dst_r: usize,
    pub dst_pos: usize,
    pub dst_end: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct ShiftLfsrOp {
    pub slot: usize,
    pub mode: u32,
    pub ext_clk: bool,
    pub clk: usize,
    pub rst: usize,
    pub rate_or_toggle: usize,
    pub len_reg: usize,
    pub change_or_prob: usize,
    pub seed_reg: usize,
    pub dst0: usize,
    pub dst1: usize,
    pub dst2: usize,
    pub dst3: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct SeqTimerOp {
    pub state_slot: usize,
    pub transport_slot: usize,
    pub fixed_span: f64,
    pub is_beat: bool,
    pub use_swing: bool,
    pub use_loop: bool,
    pub ext_connected: bool,
    pub clk_in: usize,
    pub clk_period: usize,
    pub rst_in: usize,
    pub launch_in: usize,
    pub dst_tick: usize,
    pub dst_restart: usize,
    pub dst_index: usize,
    pub dst_phase: usize,
    pub dst_samples: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct SeqAxisOp {
    pub state_slot: usize,
    pub gate_slot: Option<usize>,
    pub row_offset_reg: usize,
    pub len: usize,
    pub dir: u32,
    pub addr_mode: u32,
    pub clocked: bool,
    pub addr_reg: usize,
    pub advance_reg: usize,
    pub reset_reg: usize,
    pub dst_moved: usize,
    pub dst_index: usize,
    pub dst_step: usize,
    pub dst_end: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct ChordArpOp {
    pub state_slot: usize,
    pub notes_slot: usize,
    pub event_slot: usize,
    pub order_mode: u32,
    pub latch: bool,
    pub retrigger: bool,
    pub octaves_reg: usize,
    pub repeats_reg: usize,
    pub inherit_reg: usize,
    pub tick_reg: usize,
    pub reset_reg: usize,
    pub dst_res: usize,
    pub dst_pitch: usize,
    pub dst_vel: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct StftMorphOp {
    pub slot: usize,
    pub in_a: usize,
    pub in_b: usize,
    pub mode: usize,
    pub morph: usize,
    pub body: usize,
    pub tight: usize,
    pub smooth: usize,
    pub shift_st: usize,
    pub dst_out: usize,
    pub dst_peak: usize,
}

#[derive(Clone, Debug, Default)]
pub struct SolverArena {
    pub biquads: Vec<BiquadOp>,
    pub svf_zdfs: Vec<SvfZdfOp>,
    pub fdn8s: Vec<Fdn8Op>,
    pub stft_morphs: Vec<StftMorphOp>,
    pub coupled_nets: Vec<CoupledNetOp>,
    pub sample_plays: Vec<SamplePlayOp>,
    pub shift_lfsrs: Vec<ShiftLfsrOp>,
    pub seq_timers: Vec<SeqTimerOp>,
    pub seq_axes: Vec<SeqAxisOp>,
    pub chord_arps: Vec<ChordArpOp>,
}

#[derive(Clone, Copy, Debug)]
pub enum SolverOp {
    TableLerp {
        table_slot: usize,
        offset: usize,
        len: usize,
        pos: usize,
        dst: usize,
    },
    PiecewiseCurve {
        table_slot: usize,
        count: usize,
        x: usize,
        dst: usize,
    },
    DelayRead {
        slot: usize,
        cap: usize,
        lag: usize,
        interp: u32,
        dst: usize,
    },
    DelayWrite {
        slot: usize,
        cap: usize,
        src: usize,
    },
    Biquad(usize),
    Allpass1Chain {
        slot: usize,
        offset: usize,
        stages: usize,
        x: usize,
        k: usize,
        dst: usize,
    },
    Allpass2Chain {
        slot: usize,
        offset: usize,
        branch: u32,
        x: usize,
        dst: usize,
    },
    SvfZdf(usize),
    ModalBank {
        slot: usize,
        modes: usize,
        drive: usize,
        power_limit: f64,
        dst_im: usize,
        dst_re: usize,
    },
    HarmonicBank {
        slot: usize,
        max_partials: usize,
        count: usize,
        sync: usize,
        dst: usize,
    },
    CoupledNet(usize),
    Fdn8(usize),
    StftMorph(usize),
    FftConvolver {
        conv_idx: usize,
        slab_reg: usize,
        in_l: usize,
        in_r: usize,
        dst_l: usize,
        dst_r: usize,
    },
    SamplePlay(usize),
    ShiftLfsr(usize),
    FramePushS1 {
        slot: usize,
        src: usize,
        dst: usize,
    },
    SpectrumS1 {
        ring_slot: usize,
        spec_slot: usize,
        src: usize,
        dst: usize,
    },
    ReduceMaskedV4ToS1 {
        src: usize,
        gate: usize,
        key: usize,
        mode: u32,
        arg: usize,
        dst_val: usize,
        dst_sel: usize,
    },
    PackAllLanes {
        src: usize,
        pkt_slot: usize,
        dst_count: usize,
    },
    PackHeldLanes {
        unison: usize,
        val: usize,
        gate: usize,
        vel: usize,
        age: usize,
        pkt_slot: usize,
        dst_count: usize,
    },
    EventTransformS1 {
        in_slot: usize,
        out_slot: usize,
        transpose: usize,
        gain: usize,
        min_vel: usize,
        dst_gate: usize,
    },
    VoiceAllocateV4 {
        pool_slot: usize,
        event_slot: usize,
        capacity: usize,
        unison: usize,
        steal_mode: u32,
        dst_pitch: usize,
        dst_vel: usize,
        dst_gate: usize,
        dst_trig: usize,
    },
    SeqTimerS1(usize),
    SeqAxisS1(usize),
    ChordArpS1(usize),
}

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

fn check_reg(b: &Bounds, poly: bool, r: usize) -> Option<usize> {
    if poly { b.check_v4(r) } else { b.check_s1(r) }
}

fn require_domain(poly: bool, seg_poly: bool) -> Option<bool> {
    (poly == seg_poly).then_some(poly)
}

fn decode_biquad_op(
    poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let width = if poly { 8 } else { 2 };
    let (slot, offset) = b.check_state(cur.next_usize()?, cur.next_usize()?, width, poly)?;
    let desc = BiquadOp {
        slot,
        offset,
        x: check_reg(b, poly, cur.next_usize()?)?,
        b0: check_reg(b, poly, cur.next_usize()?)?,
        b1: check_reg(b, poly, cur.next_usize()?)?,
        b2: check_reg(b, poly, cur.next_usize()?)?,
        a1: check_reg(b, poly, cur.next_usize()?)?,
        a2: check_reg(b, poly, cur.next_usize()?)?,
        dst: check_reg(b, poly, cur.next_usize()?)?,
    };
    let idx = arena.biquads.len();
    arena.biquads.push(desc);
    Some(SolverOp::Biquad(idx))
}

fn decode_allpass_op(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
) -> Option<SolverOp> {
    match op {
        OP_ALLPASS1_CHAIN_V4 | OP_ALLPASS1_CHAIN_S1 => {
            let poly = require_domain(op == OP_ALLPASS1_CHAIN_V4, seg_poly)?;
            let slot_in = cur.next_usize()?;
            let off_in = cur.next_usize()?;
            let stages = cur.next_usize()?.clamp(1, 16);
            let width = if poly { stages * 4 } else { stages };
            let (slot, offset) = b.check_state(slot_in, off_in, width, poly)?;
            Some(SolverOp::Allpass1Chain {
                slot,
                offset,
                stages,
                x: check_reg(b, poly, cur.next_usize()?)?,
                k: check_reg(b, poly, cur.next_usize()?)?,
                dst: check_reg(b, poly, cur.next_usize()?)?,
            })
        }
        OP_ALLPASS2_CHAIN_V4 | OP_ALLPASS2_CHAIN_S1 => {
            let poly = require_domain(op == OP_ALLPASS2_CHAIN_V4, seg_poly)?;
            let width = if poly { 64 } else { 16 };
            let (slot, offset) =
                b.check_state(cur.next_usize()?, cur.next_usize()?, width, poly)?;
            Some(SolverOp::Allpass2Chain {
                slot,
                offset,
                branch: cur.next_u32()?,
                x: check_reg(b, poly, cur.next_usize()?)?,
                dst: check_reg(b, poly, cur.next_usize()?)?,
            })
        }
        _ => None,
    }
}

fn decode_svf_zdf_op(
    poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let width = if poly {
        filters::SVF_ZDF_STRIDE * 4
    } else {
        filters::SVF_ZDF_STRIDE
    };
    let (slot, offset) = b.check_state(cur.next_usize()?, cur.next_usize()?, width, poly)?;
    let desc = SvfZdfOp {
        slot,
        offset,
        x: check_reg(b, poly, cur.next_usize()?)?,
        cut: check_reg(b, poly, cur.next_usize()?)?,
        res: check_reg(b, poly, cur.next_usize()?)?,
        mode: check_reg(b, poly, cur.next_usize()?)?,
        circuit: check_reg(b, poly, cur.next_usize()?)?,
        warmth: check_reg(b, poly, cur.next_usize()?)?,
        dst_out: check_reg(b, poly, cur.next_usize()?)?,
        dst_high: check_reg(b, poly, cur.next_usize()?)?,
        dst_band: check_reg(b, poly, cur.next_usize()?)?,
        dst_notch: check_reg(b, poly, cur.next_usize()?)?,
    };
    let idx = arena.svf_zdfs.len();
    arena.svf_zdfs.push(desc);
    Some(SolverOp::SvfZdf(idx))
}

fn decode_filter_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    match op {
        OP_BIQUAD_V4 | OP_BIQUAD_S1 => {
            decode_biquad_op(require_domain(op == OP_BIQUAD_V4, seg_poly)?, cur, b, arena)
        }
        OP_ALLPASS1_CHAIN_V4 | OP_ALLPASS1_CHAIN_S1 | OP_ALLPASS2_CHAIN_V4
        | OP_ALLPASS2_CHAIN_S1 => decode_allpass_op(op, seg_poly, cur, b),
        OP_SVF_ZDF_V4 | OP_SVF_ZDF_S1 => decode_svf_zdf_op(
            require_domain(op == OP_SVF_ZDF_V4, seg_poly)?,
            cur,
            b,
            arena,
        ),
        _ => None,
    }
}

fn decode_table_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
) -> Option<SolverOp> {
    match op {
        OP_TABLE_LERP_V4 | OP_TABLE_LERP_S1 => {
            let poly = require_domain(op == OP_TABLE_LERP_V4, seg_poly)?;
            let slot_in = cur.next_usize()?;
            let offset_in = cur.next_usize()?;
            let len = cur.next_usize()?.max(1);
            let (table_slot, offset) = b.check_state(slot_in, offset_in, len, false)?;
            Some(SolverOp::TableLerp {
                table_slot,
                offset,
                len,
                pos: check_reg(b, poly, cur.next_usize()?)?,
                dst: check_reg(b, poly, cur.next_usize()?)?,
            })
        }
        OP_PIECEWISE_CURVE_V4 | OP_PIECEWISE_CURVE_S1 => {
            let poly = require_domain(op == OP_PIECEWISE_CURVE_V4, seg_poly)?;
            let slot_in = cur.next_usize()?;
            let count = cur.next_usize()?.max(2);
            let (table_slot, _) = b.check_state(slot_in, 0, count * 3, false)?;
            Some(SolverOp::PiecewiseCurve {
                table_slot,
                count,
                x: check_reg(b, poly, cur.next_usize()?)?,
                dst: check_reg(b, poly, cur.next_usize()?)?,
            })
        }
        _ => None,
    }
}

fn decode_delay_ring_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
) -> Option<SolverOp> {
    match op {
        OP_DELAY_READ_V4 | OP_DELAY_READ_S1 => {
            let poly = require_domain(op == OP_DELAY_READ_V4, seg_poly)?;
            let slot_in = cur.next_usize()?;
            let cap = cur.next_usize()?.max(2);
            let width = if poly { (cap + 1) * 4 } else { cap + 1 };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            let lag = check_reg(b, poly, cur.next_usize()?)?;
            let interp = cur.next_u32()?;
            let dst = check_reg(b, poly, cur.next_usize()?)?;
            Some(SolverOp::DelayRead {
                slot,
                cap,
                lag,
                interp,
                dst,
            })
        }
        OP_DELAY_WRITE_V4 | OP_DELAY_WRITE_S1 => {
            let poly = require_domain(op == OP_DELAY_WRITE_V4, seg_poly)?;
            let slot_in = cur.next_usize()?;
            let cap = cur.next_usize()?.max(2);
            let width = if poly { (cap + 1) * 4 } else { cap + 1 };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            let src = check_reg(b, poly, cur.next_usize()?)?;
            Some(SolverOp::DelayWrite { slot, cap, src })
        }
        _ => None,
    }
}

fn decode_delay_table_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_table_solver(op, seg_poly, cur, b) {
        return Some(res);
    }
    if let Some(res) = decode_delay_ring_solver(op, seg_poly, cur, b) {
        return Some(res);
    }
    if matches!(op, OP_FDN8_V4 | OP_FDN8_S1) {
        let poly = require_domain(op == OP_FDN8_V4, seg_poly)?;
        let (slot, _) = b.check_state(cur.next_usize()?, 0, 32, poly)?;
        let desc = Fdn8Op {
            slot,
            in_l: check_reg(b, poly, cur.next_usize()?)?,
            in_r: check_reg(b, poly, cur.next_usize()?)?,
            pre_ms: check_reg(b, poly, cur.next_usize()?)?,
            decay_s: check_reg(b, poly, cur.next_usize()?)?,
            damp_alpha: check_reg(b, poly, cur.next_usize()?)?,
            width: check_reg(b, poly, cur.next_usize()?)?,
            out_l: check_reg(b, poly, cur.next_usize()?)?,
            out_r: check_reg(b, poly, cur.next_usize()?)?,
        };
        let idx = arena.fdn8s.len();
        arena.fdn8s.push(desc);
        return Some(SolverOp::Fdn8(idx));
    }
    None
}

fn decode_bank_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
) -> Option<SolverOp> {
    match op {
        OP_MODAL_BANK_V4 | OP_MODAL_BANK_S1 => {
            let poly = require_domain(op == OP_MODAL_BANK_V4, seg_poly)?;
            let slot_in = cur.next_usize()?;
            let modes = cur.next_usize()?.clamp(1, 32);
            let width = if poly { modes * 6 * 4 } else { modes * 6 };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            Some(SolverOp::ModalBank {
                slot,
                modes,
                drive: check_reg(b, poly, cur.next_usize()?)?,
                power_limit: consts[b.check_const(cur.next_usize()?)?],
                dst_im: check_reg(b, poly, cur.next_usize()?)?,
                dst_re: check_reg(b, poly, cur.next_usize()?)?,
            })
        }
        OP_HARMONIC_BANK_V4 | OP_HARMONIC_BANK_S1 => {
            let poly = require_domain(op == OP_HARMONIC_BANK_V4, seg_poly)?;
            let slot_in = cur.next_usize()?;
            let max_partials = cur.next_usize()?.clamp(1, 128);
            let per_lane = max_partials * 3 + 1;
            let width = if poly { per_lane * 4 } else { per_lane };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            Some(SolverOp::HarmonicBank {
                slot,
                max_partials,
                count: check_reg(b, poly, cur.next_usize()?)?,
                sync: check_reg(b, poly, cur.next_usize()?)?,
                dst: check_reg(b, poly, cur.next_usize()?)?,
            })
        }
        _ => None,
    }
}

fn decode_coupled_net_op(
    poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let width = if poly { 100 * 4 } else { 100 };
    let (state_slot, _) = b.check_state(cur.next_usize()?, 0, width, poly)?;
    let (cfg_slot, _) = b.check_state(cur.next_usize()?, 0, 70, false)?;
    let ex_raw = cur.next_u32()?;
    let excite_slot = if ex_raw == u32::MAX {
        None
    } else {
        Some(b.check_state(ex_raw as usize, 0, 33, false)?.0)
    };
    if state_slot == cfg_slot || excite_slot == Some(state_slot) || excite_slot == Some(cfg_slot) {
        return None;
    }
    let unison = cur.next_usize()?.max(1);
    let desc = CoupledNetOp {
        state_slot,
        cfg_slot,
        excite_slot,
        unison,
        base_hz: check_reg(b, poly, cur.next_usize()?)?,
        scatter: check_reg(b, poly, cur.next_usize()?)?,
        pull: check_reg(b, poly, cur.next_usize()?)?,
        couple: check_reg(b, poly, cur.next_usize()?)?,
        disturb: check_reg(b, poly, cur.next_usize()?)?,
        inject: check_reg(b, poly, cur.next_usize()?)?,
        dst_sum: check_reg(b, poly, cur.next_usize()?)?,
        dst_tap: check_reg(b, poly, cur.next_usize()?)?,
        dst_east: check_reg(b, poly, cur.next_usize()?)?,
        dst_west: check_reg(b, poly, cur.next_usize()?)?,
        dst_order: check_reg(b, poly, cur.next_usize()?)?,
    };
    let idx = arena.coupled_nets.len();
    arena.coupled_nets.push(desc);
    Some(SolverOp::CoupledNet(idx))
}

fn decode_shift_lfsr_op(
    poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let width = if poly { 32 } else { 8 };
    let (slot, _) = b.check_state(cur.next_usize()?, 0, width, poly)?;
    let mode = cur.next_u32()?;
    let ext_clk = cur.next_u32()? != 0;
    let desc = ShiftLfsrOp {
        slot,
        mode,
        ext_clk,
        clk: check_reg(b, poly, cur.next_usize()?)?,
        rst: check_reg(b, poly, cur.next_usize()?)?,
        rate_or_toggle: check_reg(b, poly, cur.next_usize()?)?,
        len_reg: check_reg(b, poly, cur.next_usize()?)?,
        change_or_prob: check_reg(b, poly, cur.next_usize()?)?,
        seed_reg: check_reg(b, poly, cur.next_usize()?)?,
        dst0: check_reg(b, poly, cur.next_usize()?)?,
        dst1: check_reg(b, poly, cur.next_usize()?)?,
        dst2: check_reg(b, poly, cur.next_usize()?)?,
        dst3: check_reg(b, poly, cur.next_usize()?)?,
    };
    let idx = arena.shift_lfsrs.len();
    arena.shift_lfsrs.push(desc);
    Some(SolverOp::ShiftLfsr(idx))
}

fn decode_modal_acoustic_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_bank_solver(op, seg_poly, cur, b, consts) {
        return Some(res);
    }
    match op {
        OP_COUPLED_NET_V4 | OP_COUPLED_NET_S1 => decode_coupled_net_op(
            require_domain(op == OP_COUPLED_NET_V4, seg_poly)?,
            cur,
            b,
            arena,
        ),
        OP_FRAME_PUSH_S1 => {
            require_domain(false, seg_poly)?;
            let (slot, _) = b.check_state(cur.next_usize()?, 0, 258, false)?;
            Some(SolverOp::FramePushS1 {
                slot,
                src: b.check_s1(cur.next_usize()?)?,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_SPECTRUM_S1 => {
            require_domain(false, seg_poly)?;
            let (ring_slot, _) = b.check_state(cur.next_usize()?, 0, spectrum::SIZE + 1, false)?;
            let (spec_slot, _) =
                b.check_state(cur.next_usize()?, 0, spectrum::PACKET_LEN, false)?;
            if ring_slot == spec_slot {
                return None;
            }
            Some(SolverOp::SpectrumS1 {
                ring_slot,
                spec_slot,
                src: b.check_s1(cur.next_usize()?)?,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_SHIFT_LFSR_V4 | OP_SHIFT_LFSR_S1 => decode_shift_lfsr_op(
            require_domain(op == OP_SHIFT_LFSR_V4, seg_poly)?,
            cur,
            b,
            arena,
        ),
        OP_STFT_MORPH_V4 | OP_STFT_MORPH_S1 => decode_stft_morph_op(
            require_domain(op == OP_STFT_MORPH_V4, seg_poly)?,
            cur,
            b,
            arena,
        ),
        _ => None,
    }
}

fn decode_stft_morph_op(
    poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let width = if poly {
        spectral_morph::STFT_MORPH_STRIDE * 4
    } else {
        spectral_morph::STFT_MORPH_STRIDE
    };
    let (slot, _) = b.check_state(cur.next_usize()?, 0, width, poly)?;
    let desc = StftMorphOp {
        slot,
        in_a: check_reg(b, poly, cur.next_usize()?)?,
        in_b: check_reg(b, poly, cur.next_usize()?)?,
        mode: check_reg(b, poly, cur.next_usize()?)?,
        morph: check_reg(b, poly, cur.next_usize()?)?,
        body: check_reg(b, poly, cur.next_usize()?)?,
        tight: check_reg(b, poly, cur.next_usize()?)?,
        smooth: check_reg(b, poly, cur.next_usize()?)?,
        shift_st: check_reg(b, poly, cur.next_usize()?)?,
        dst_out: check_reg(b, poly, cur.next_usize()?)?,
        dst_peak: check_reg(b, poly, cur.next_usize()?)?,
    };
    let idx = arena.stft_morphs.len();
    arena.stft_morphs.push(desc);
    Some(SolverOp::StftMorph(idx))
}

fn decode_sample_play_op(
    poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let width = if poly {
        SAMPLER_STATE_STRIDE * 4
    } else {
        SAMPLER_STATE_STRIDE
    };
    let (state_slot, _) = b.check_state(cur.next_usize()?, 0, width, poly)?;
    let (cfg_slot, _) = b.check_state(cur.next_usize()?, 0, SAMPLER_CFG_HEADER, false)?;
    let (rr_slot, _) = b.check_state(cur.next_usize()?, 0, SAMPLER_RR_STRIDE, false)?;
    if state_slot == cfg_slot || state_slot == rr_slot || cfg_slot == rr_slot {
        return None;
    }
    let unison = cur.next_usize()?.max(1);
    let trig = check_reg(b, poly, cur.next_usize()?)?;
    let gate = check_reg(b, poly, cur.next_usize()?)?;
    let attack = check_reg(b, poly, cur.next_usize()?)?;
    let pitch = check_reg(b, poly, cur.next_usize()?)?;
    let vel = check_reg(b, poly, cur.next_usize()?)?;
    let start_cv = check_reg(b, poly, cur.next_usize()?)?;
    let rate_cv = check_reg(b, poly, cur.next_usize()?)?;
    let select_cv = check_reg(b, poly, cur.next_usize()?)?;
    let lock_slab = check_reg(b, poly, cur.next_usize()?)?;
    let mut params = [0_usize; 17];
    for slot in &mut params {
        *slot = check_reg(b, poly, cur.next_usize()?)?;
    }
    let dst_l = check_reg(b, poly, cur.next_usize()?)?;
    let dst_r = check_reg(b, poly, cur.next_usize()?)?;
    let dst_pos = check_reg(b, poly, cur.next_usize()?)?;
    let dst_end = check_reg(b, poly, cur.next_usize()?)?;
    let idx = arena.sample_plays.len();
    arena.sample_plays.push(SamplePlayOp {
        state_slot,
        cfg_slot,
        rr_slot,
        unison,
        trig,
        gate,
        attack,
        pitch,
        vel,
        start_cv,
        rate_cv,
        select_cv,
        lock_slab,
        params,
        dst_l,
        dst_r,
        dst_pos,
        dst_end,
    });
    Some(SolverOp::SamplePlay(idx))
}

fn decode_slab_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    num_convolvers: usize,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    match op {
        OP_FFT_CONVOLVER_V4 | OP_FFT_CONVOLVER_S1 => {
            let poly = require_domain(op == OP_FFT_CONVOLVER_V4, seg_poly)?;
            let conv_idx = cur.next_usize()?;
            let needed = if poly {
                conv_idx.checked_add(b.active_lanes.div_ceil(4) * 4)?
            } else {
                conv_idx.checked_add(1)?
            };
            if needed > num_convolvers {
                return None;
            }
            Some(SolverOp::FftConvolver {
                conv_idx,
                slab_reg: b.check_s1(cur.next_usize()?)?,
                in_l: check_reg(b, poly, cur.next_usize()?)?,
                in_r: check_reg(b, poly, cur.next_usize()?)?,
                dst_l: check_reg(b, poly, cur.next_usize()?)?,
                dst_r: check_reg(b, poly, cur.next_usize()?)?,
            })
        }
        OP_SAMPLE_PLAY_V4 | OP_SAMPLE_PLAY_S1 => decode_sample_play_op(
            require_domain(op == OP_SAMPLE_PLAY_V4, seg_poly)?,
            cur,
            b,
            arena,
        ),
        _ => None,
    }
}

fn decode_lane_reduce_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
) -> Option<SolverOp> {
    match op {
        OP_REDUCE_MASKED_V4_TO_S1 => {
            require_domain(false, seg_poly)?;
            Some(SolverOp::ReduceMaskedV4ToS1 {
                src: b.check_v4(cur.next_usize()?)?,
                gate: b.check_v4(cur.next_usize()?)?,
                key: b.check_v4(cur.next_usize()?)?,
                mode: cur.next_u32()?,
                arg: cur.next_usize()?,
                dst_val: b.check_s1(cur.next_usize()?)?,
                dst_sel: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_PACK_ALL_LANES => {
            require_domain(false, seg_poly)?;
            Some(SolverOp::PackAllLanes {
                src: b.check_v4(cur.next_usize()?)?,
                pkt_slot: b.check_state(cur.next_usize()?, 0, 33, false)?.0,
                dst_count: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_PACK_HELD_LANES => {
            require_domain(false, seg_poly)?;
            Some(SolverOp::PackHeldLanes {
                unison: cur.next_usize()?.max(1),
                val: b.check_v4(cur.next_usize()?)?,
                gate: b.check_v4(cur.next_usize()?)?,
                vel: b.check_v4(cur.next_usize()?)?,
                age: b.check_v4(cur.next_usize()?)?,
                pkt_slot: b.check_state(cur.next_usize()?, 0, 97, false)?.0,
                dst_count: b.check_s1(cur.next_usize()?)?,
            })
        }
        _ => None,
    }
}

fn decode_event_voice_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
) -> Option<SolverOp> {
    match op {
        OP_EVENT_TRANSFORM_S1 => {
            require_domain(false, seg_poly)?;
            let in_slot = b.check_state(cur.next_usize()?, 0, 70, false)?.0;
            let out_slot = b.check_state(cur.next_usize()?, 0, 70, false)?.0;
            if in_slot == out_slot {
                return None;
            }
            Some(SolverOp::EventTransformS1 {
                in_slot,
                out_slot,
                transpose: b.check_s1(cur.next_usize()?)?,
                gain: b.check_s1(cur.next_usize()?)?,
                min_vel: b.check_s1(cur.next_usize()?)?,
                dst_gate: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_VOICE_ALLOCATE_V4 => {
            require_domain(true, seg_poly)?;
            let capacity = cur.next_usize()?.clamp(1, 32);
            let unison = cur.next_usize()?.max(1);
            let steal_mode = cur.next_u32()?;
            let pool_slot = b
                .check_state(cur.next_usize()?, 0, 4 + capacity * 5, false)?
                .0;
            let event_slot = b.check_state(cur.next_usize()?, 0, 70, false)?.0;
            if pool_slot == event_slot {
                return None;
            }
            Some(SolverOp::VoiceAllocateV4 {
                pool_slot,
                event_slot,
                capacity,
                unison,
                steal_mode,
                dst_pitch: b.check_v4(cur.next_usize()?)?,
                dst_vel: b.check_v4(cur.next_usize()?)?,
                dst_gate: b.check_v4(cur.next_usize()?)?,
                dst_trig: b.check_v4(cur.next_usize()?)?,
            })
        }
        _ => None,
    }
}

fn decode_seq_timer_op(
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let state_slot = b.check_state(cur.next_usize()?, 0, 10, false)?.0;
    let transport_slot = b.check_state(cur.next_usize()?, 0, 9, false)?.0;
    if state_slot == transport_slot {
        return None;
    }
    let fixed_span = consts[b.check_const(cur.next_usize()?)?];
    let flags = cur.next_u32()?;
    let desc = SeqTimerOp {
        state_slot,
        transport_slot,
        fixed_span,
        is_beat: (flags & 1) != 0,
        use_swing: (flags & 2) != 0,
        use_loop: (flags & 4) != 0,
        ext_connected: (flags & 8) != 0,
        clk_in: b.check_s1(cur.next_usize()?)?,
        clk_period: b.check_s1(cur.next_usize()?)?,
        rst_in: b.check_s1(cur.next_usize()?)?,
        launch_in: b.check_s1(cur.next_usize()?)?,
        dst_tick: b.check_s1(cur.next_usize()?)?,
        dst_restart: b.check_s1(cur.next_usize()?)?,
        dst_index: b.check_s1(cur.next_usize()?)?,
        dst_phase: b.check_s1(cur.next_usize()?)?,
        dst_samples: b.check_s1(cur.next_usize()?)?,
    };
    let idx = arena.seq_timers.len();
    arena.seq_timers.push(desc);
    Some(SolverOp::SeqTimerS1(idx))
}

fn decode_seq_axis_op(
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let state_slot = b.check_state(cur.next_usize()?, 0, 6, false)?.0;
    let gate_raw = cur.next_u32()?;
    let len = cur.next_usize()?.clamp(1, 64);
    let gate_slot = if gate_raw == u32::MAX {
        None
    } else {
        Some(b.check_state(gate_raw as usize, 0, len, false)?.0)
    };
    if gate_slot == Some(state_slot) {
        return None;
    }
    let row_offset_reg = b.check_s1(cur.next_usize()?)?;
    let dir = cur.next_u32()?;
    let addr_mode = cur.next_u32()?;
    let clocked = cur.next_u32()? != 0;
    let desc = SeqAxisOp {
        state_slot,
        gate_slot,
        row_offset_reg,
        len,
        dir,
        addr_mode,
        clocked,
        addr_reg: b.check_s1(cur.next_usize()?)?,
        advance_reg: b.check_s1(cur.next_usize()?)?,
        reset_reg: b.check_s1(cur.next_usize()?)?,
        dst_moved: b.check_s1(cur.next_usize()?)?,
        dst_index: b.check_s1(cur.next_usize()?)?,
        dst_step: b.check_s1(cur.next_usize()?)?,
        dst_end: b.check_s1(cur.next_usize()?)?,
    };
    let idx = arena.seq_axes.len();
    arena.seq_axes.push(desc);
    Some(SolverOp::SeqAxisS1(idx))
}

fn decode_chord_arp_op(
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    let state_slot = b.check_state(cur.next_usize()?, 0, 104, false)?.0;
    let notes_slot = b.check_state(cur.next_usize()?, 0, 97, false)?.0;
    let event_slot = b.check_state(cur.next_usize()?, 0, 70, false)?.0;
    if state_slot == notes_slot || state_slot == event_slot || notes_slot == event_slot {
        return None;
    }
    let order_mode = cur.next_u32()?;
    let flags = cur.next_u32()?;
    let desc = ChordArpOp {
        state_slot,
        notes_slot,
        event_slot,
        order_mode,
        latch: (flags & 1) != 0,
        retrigger: (flags & 2) != 0,
        octaves_reg: b.check_s1(cur.next_usize()?)?,
        repeats_reg: b.check_s1(cur.next_usize()?)?,
        inherit_reg: b.check_s1(cur.next_usize()?)?,
        tick_reg: b.check_s1(cur.next_usize()?)?,
        reset_reg: b.check_s1(cur.next_usize()?)?,
        dst_res: b.check_s1(cur.next_usize()?)?,
        dst_pitch: b.check_s1(cur.next_usize()?)?,
        dst_vel: b.check_s1(cur.next_usize()?)?,
    };
    let idx = arena.chord_arps.len();
    arena.chord_arps.push(desc);
    Some(SolverOp::ChordArpS1(idx))
}

fn decode_routing_solver(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_lane_reduce_solver(op, seg_poly, cur, b) {
        return Some(res);
    }
    if let Some(res) = decode_event_voice_solver(op, seg_poly, cur, b) {
        return Some(res);
    }
    match op {
        OP_SEQ_TIMER_S1 => {
            require_domain(false, seg_poly)?;
            decode_seq_timer_op(cur, b, consts, arena)
        }
        OP_SEQ_AXIS_S1 => {
            require_domain(false, seg_poly)?;
            decode_seq_axis_op(cur, b, arena)
        }
        OP_CHORD_ARP_S1 => {
            require_domain(false, seg_poly)?;
            decode_chord_arp_op(cur, b, arena)
        }
        _ => None,
    }
}

pub fn decode_solver_op(
    op: u32,
    seg_poly: bool,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    num_convolvers: usize,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_delay_table_solver(op, seg_poly, cur, b, arena) {
        return Some(res);
    }
    if let Some(res) = decode_filter_solver(op, seg_poly, cur, b, arena) {
        return Some(res);
    }
    if let Some(res) = decode_modal_acoustic_solver(op, seg_poly, cur, b, consts, arena) {
        return Some(res);
    }
    if let Some(res) = decode_slab_solver(op, seg_poly, cur, b, num_convolvers, arena) {
        return Some(res);
    }
    decode_routing_solver(op, seg_poly, cur, b, consts, arena)
}

pub struct SolverExecCtx<'a> {
    pub sr: f64,
    pub frame_counter: u64,
    pub active_lanes: usize,
    pub fdn8_layout: &'a delays::Fdn8Layout,
    pub arena: &'a SolverArena,
    pub slabs: &'a BTreeMap<u32, SampleSlab>,
    pub slab_gens: &'a BTreeMap<u32, u32>,
    pub convolvers: &'a mut [StereoConvolverInstance],
}

fn split_mut_and_mut(states: &mut [StateSlot], a: usize, b: usize) -> (&mut [f64], &mut [f64]) {
    if a < b {
        let (left, right) = states.split_at_mut(b);
        (&mut left[a].data, &mut right[0].data)
    } else {
        let (left, right) = states.split_at_mut(a);
        (&mut right[0].data, &mut left[b].data)
    }
}

pub(crate) fn split_two_mut(states: &mut [StateSlot], a: usize, b: usize) -> (&mut [f64], &[f64]) {
    assert_ne!(a, b);
    if a < b {
        let (left, right) = states.split_at_mut(b);
        (&mut left[a].data, &right[0].data)
    } else {
        let (left, right) = states.split_at_mut(a);
        (&mut right[0].data, &left[b].data)
    }
}

fn split_mut_and_two_refs(
    states: &mut [StateSlot],
    mut_idx: usize,
    ref_a: usize,
    ref_b: Option<usize>,
) -> (&mut [f64], &[f64], Option<&[f64]>) {
    let (before, from_mut) = states.split_at_mut(mut_idx);
    let (mut_elem, after) = from_mut
        .split_first_mut()
        .expect("mut_idx bounds checked at decode");
    let get_ref = |idx: usize| -> &[f64] {
        if idx < mut_idx {
            &before[idx].data
        } else {
            &after[idx - mut_idx - 1].data
        }
    };
    (&mut mut_elem.data, get_ref(ref_a), ref_b.map(get_ref))
}

pub(crate) fn split_two_mut_and_ref(
    states: &mut [StateSlot],
    mut_a: usize,
    mut_b: usize,
    ref_c: usize,
) -> (&mut [f64], &mut [f64], &[f64]) {
    let (lo, hi) = if mut_a < mut_b {
        (mut_a, mut_b)
    } else {
        (mut_b, mut_a)
    };
    let (head, from_hi) = states.split_at_mut(hi);
    let (hi_elem, tail) = from_hi
        .split_first_mut()
        .expect("hi bounds checked at decode");
    let (before_lo, from_lo) = head.split_at_mut(lo);
    let (lo_elem, mid) = from_lo
        .split_first_mut()
        .expect("lo bounds checked at decode");
    let c_ref = if ref_c < lo {
        &before_lo[ref_c].data[..]
    } else if ref_c < hi {
        &mid[ref_c - lo - 1].data[..]
    } else {
        &tail[ref_c - hi - 1].data[..]
    };
    if mut_a < mut_b {
        (&mut lo_elem.data, &mut hi_elem.data, c_ref)
    } else {
        (&mut hi_elem.data, &mut lo_elem.data, c_ref)
    }
}

/// Uniform lane-register view for executing dual-domain solvers across 4 poly lanes or 1 shared lane.
enum LaneRegs<'a> {
    Poly {
        v4: &'a mut [F64x4],
        group: usize,
        active_mask: u8,
    },
    Shared {
        s1: &'a mut [f64],
    },
}

impl LaneRegs<'_> {
    #[inline(always)]
    fn is_poly(&self) -> bool {
        matches!(self, Self::Poly { .. })
    }

    #[inline(always)]
    fn group(&self) -> usize {
        match *self {
            Self::Poly { group, .. } => group,
            Self::Shared { .. } => 0,
        }
    }

    #[inline(always)]
    fn lane_count(&self) -> usize {
        match *self {
            Self::Poly { .. } => 4,
            Self::Shared { .. } => 1,
        }
    }

    #[inline(always)]
    fn lane_active(&self, sub: usize) -> bool {
        match *self {
            Self::Poly { active_mask, .. } => (active_mask >> sub) & 1 != 0,
            Self::Shared { .. } => sub == 0,
        }
    }

    #[inline(always)]
    fn read(&self, reg: usize, sub: usize) -> f64 {
        match self {
            Self::Poly { v4, .. } => v4[reg].lane(sub),
            Self::Shared { s1 } => s1[reg],
        }
    }

    #[inline(always)]
    fn write_all(&mut self, reg: usize, vals: [f64; 4]) {
        match self {
            Self::Poly { v4, .. } => v4[reg] = F64x4::from_array(vals),
            Self::Shared { s1 } => s1[reg] = vals[0],
        }
    }
}

fn run_biquad(d: BiquadOp, regs: &mut LaneRegs<'_>, states: &mut [StateSlot]) {
    match regs {
        LaneRegs::Poly { v4, group, .. } => {
            let base = *group * states[d.slot].group_stride + d.offset;
            v4[d.dst] = filters::biquad_v4(
                &mut states[d.slot].data[base..base + 8],
                v4[d.x],
                v4[d.b0],
                v4[d.b1],
                v4[d.b2],
                v4[d.a1],
                v4[d.a2],
            );
        }
        LaneRegs::Shared { s1 } => {
            s1[d.dst] = filters::biquad_s1(
                &mut states[d.slot].data[d.offset..d.offset + 2],
                s1[d.x],
                s1[d.b0],
                s1[d.b1],
                s1[d.b2],
                s1[d.a1],
                s1[d.a2],
            );
        }
    }
}

fn run_svf_zdf(d: SvfZdfOp, regs: &mut LaneRegs<'_>, states: &mut [StateSlot], sr: f64) {
    let base = regs.group() * states[d.slot].group_stride + d.offset;
    let mut o_out = [0.0; 4];
    let mut o_hi = [0.0; 4];
    let mut o_bp = [0.0; 4];
    let mut o_nt = [0.0; 4];
    for sub in 0..regs.lane_count() {
        if !regs.lane_active(sub) {
            continue;
        }
        let off = base + sub * filters::SVF_ZDF_STRIDE;
        let (out, hi, bp, nt) = filters::eval_svf_zdf_lane(
            &mut states[d.slot].data[off..off + filters::SVF_ZDF_STRIDE],
            sr,
            filters::SvfZdfInputs {
                x: regs.read(d.x, sub),
                cut_hz: regs.read(d.cut, sub),
                res_raw: regs.read(d.res, sub),
                mode_f: regs.read(d.mode, sub),
                circuit_f: regs.read(d.circuit, sub),
                warmth_f: regs.read(d.warmth, sub),
            },
        );
        o_out[sub] = out;
        o_hi[sub] = hi;
        o_bp[sub] = bp;
        o_nt[sub] = nt;
    }
    regs.write_all(d.dst_out, o_out);
    regs.write_all(d.dst_high, o_hi);
    regs.write_all(d.dst_band, o_bp);
    regs.write_all(d.dst_notch, o_nt);
}

fn run_stft_morph(d: StftMorphOp, regs: &mut LaneRegs<'_>, states: &mut [StateSlot], sr: f64) {
    let stride = states[d.slot].group_stride;
    let per_lane = if regs.is_poly() { stride / 4 } else { stride };
    let base = regs.group() * stride;
    let mut outs = [0.0; 4];
    let mut peaks = [440.0; 4];
    for sub in 0..regs.lane_count() {
        if !regs.lane_active(sub) {
            continue;
        }
        let off = base + sub * per_lane;
        let (y, pk) = spectral_morph::step_stft_morph_lane(
            &mut states[d.slot].data[off..off + per_lane],
            sr,
            spectral_morph::StftMorphInputs {
                a: regs.read(d.in_a, sub),
                b: regs.read(d.in_b, sub),
                mode: regs.read(d.mode, sub),
                morph: regs.read(d.morph, sub),
                body: regs.read(d.body, sub),
                tight: regs.read(d.tight, sub),
                smooth: regs.read(d.smooth, sub),
                shift_st: regs.read(d.shift_st, sub),
            },
        );
        outs[sub] = y;
        peaks[sub] = pk;
    }
    regs.write_all(d.dst_out, outs);
    regs.write_all(d.dst_peak, peaks);
}

fn run_fdn8(
    d: Fdn8Op,
    regs: &mut LaneRegs<'_>,
    states: &mut [StateSlot],
    sr: f64,
    layout: &delays::Fdn8Layout,
) {
    let stride = states[d.slot].group_stride;
    let per_lane = if regs.is_poly() { stride / 4 } else { stride };
    let base = regs.group() * stride;
    let mut ol = [0.0; 4];
    let mut or_arr = [0.0; 4];
    for sub in 0..regs.lane_count() {
        if !regs.lane_active(sub) {
            continue;
        }
        let off = base + sub * per_lane;
        let (wl, wr) = delays::step_fdn8_lane(
            &mut states[d.slot].data[off..off + per_lane],
            sr,
            layout,
            regs.read(d.in_l, sub),
            regs.read(d.in_r, sub),
            regs.read(d.pre_ms, sub),
            regs.read(d.decay_s, sub),
            regs.read(d.damp_alpha, sub),
            regs.read(d.width, sub),
        );
        ol[sub] = wl;
        or_arr[sub] = wr;
    }
    regs.write_all(d.out_l, ol);
    regs.write_all(d.out_r, or_arr);
}

fn run_coupled_net(d: CoupledNetOp, regs: &mut LaneRegs<'_>, states: &mut [StateSlot], sr: f64) {
    let base = regs.group() * states[d.state_slot].group_stride;
    let (st_data, cfg, ex_slice) =
        split_mut_and_two_refs(states, d.state_slot, d.cfg_slot, d.excite_slot);
    let mut o_sum = [0.0; 4];
    let mut o_tap = [0.0; 4];
    let mut o_east = [0.0; 4];
    let mut o_west = [0.0; 4];
    let mut o_ord = [0.0; 4];
    for sub in 0..regs.lane_count() {
        if !regs.lane_active(sub) {
            continue;
        }
        let off = base + sub * 100;
        let lane_slot = (regs.group() * 4 + sub) / d.unison.max(1);
        let (s, t, e, w, ord) = modal::step_coupled_net_lane(
            &mut st_data[off..off + 100],
            cfg,
            ex_slice,
            lane_slot,
            sr,
            modal::CoupledNetInputs {
                base_hz: regs.read(d.base_hz, sub),
                scatter: regs.read(d.scatter, sub),
                pull: regs.read(d.pull, sub),
                couple: regs.read(d.couple, sub),
                disturb: regs.read(d.disturb, sub),
                inject: regs.read(d.inject, sub),
            },
        );
        o_sum[sub] = s;
        o_tap[sub] = t;
        o_east[sub] = e;
        o_west[sub] = w;
        o_ord[sub] = ord;
    }
    regs.write_all(d.dst_sum, o_sum);
    regs.write_all(d.dst_tap, o_tap);
    regs.write_all(d.dst_east, o_east);
    regs.write_all(d.dst_west, o_west);
    regs.write_all(d.dst_order, o_ord);
}

fn run_sample_play(
    d: SamplePlayOp,
    regs: &mut LaneRegs<'_>,
    states: &mut [StateSlot],
    ctx: &SolverExecCtx<'_>,
) {
    let mut rr = [0.0_f64; SAMPLER_RR_STRIDE];
    rr.copy_from_slice(&states[d.rr_slot].data[..SAMPLER_RR_STRIDE]);
    let base = regs.group() * states[d.state_slot].group_stride;
    let (st_data, cfg) = split_two_mut(states, d.state_slot, d.cfg_slot);
    if regs.group() == 0 {
        sampler::decay_shared_retrig_state(&mut rr, ctx.sr);
    }
    let mut ol = [0.0; 4];
    let mut or_arr = [0.0; 4];
    let mut op = [0.0; 4];
    let mut oe = [0.0; 4];
    for sub in 0..regs.lane_count() {
        if !regs.lane_active(sub) {
            continue;
        }
        let lane = regs.group() * 4 + sub;
        if lane >= ctx.active_lanes {
            break;
        }
        let is_primary = lane.is_multiple_of(d.unison.max(1));
        let inp = SamplePlayInputs {
            trig: regs.read(d.trig, sub),
            gate: regs.read(d.gate, sub),
            attack: regs.read(d.attack, sub),
            pitch: regs.read(d.pitch, sub),
            vel: regs.read(d.vel, sub),
            start_cv: regs.read(d.start_cv, sub),
            rate_cv: regs.read(d.rate_cv, sub),
            select_cv: regs.read(d.select_cv, sub),
            sample_lock_slab: regs.read(d.lock_slab, sub),
            p_start: regs.read(d.params[0], sub),
            p_end: regs.read(d.params[1], sub),
            p_root: regs.read(d.params[2], sub),
            p_fine: regs.read(d.params[3], sub),
            p_attack: regs.read(d.params[4], sub),
            p_release: regs.read(d.params[5], sub),
            p_gain: regs.read(d.params[6], sub),
            p_pan: regs.read(d.params[7], sub),
            p_mode: regs.read(d.params[8], sub),
            p_reverse: regs.read(d.params[9], sub),
            p_tracking: regs.read(d.params[10], sub),
            p_dynamics: regs.read(d.params[11], sub),
            p_blend: regs.read(d.params[12], sub),
            p_crossfade: regs.read(d.params[13], sub),
            p_damper: regs.read(d.params[14], sub),
            p_drive: regs.read(d.params[15], sub),
            p_roll: regs.read(d.params[16], sub),
        };
        let off = base + sub * SAMPLER_STATE_STRIDE;
        let (l, r, pos, end) = sampler::step_sample_play_lane(
            &mut st_data[off..off + SAMPLER_STATE_STRIDE],
            cfg,
            &mut rr,
            ctx.slabs,
            ctx.sr,
            is_primary,
            &inp,
        );
        ol[sub] = l;
        or_arr[sub] = r;
        op[sub] = pos;
        oe[sub] = end;
    }
    states[d.rr_slot].data[..SAMPLER_RR_STRIDE].copy_from_slice(&rr);
    regs.write_all(d.dst_l, ol);
    regs.write_all(d.dst_r, or_arr);
    regs.write_all(d.dst_pos, op);
    regs.write_all(d.dst_end, oe);
}

fn run_shift_lfsr(d: ShiftLfsrOp, regs: &mut LaneRegs<'_>, states: &mut [StateSlot], sr: f64) {
    let base = regs.group() * states[d.slot].group_stride;
    let mut o0 = [0.0; 4];
    let mut o1 = [0.0; 4];
    let mut o2 = [0.0; 4];
    let mut o3 = [0.0; 4];
    for sub in 0..regs.lane_count() {
        if !regs.lane_active(sub) {
            continue;
        }
        let off = base + sub * 8;
        let (a, b, c, w) = modal::step_shift_lfsr_lane(
            &mut states[d.slot].data[off..off + 8],
            d.mode,
            sr,
            regs.read(d.clk, sub),
            regs.read(d.rst, sub),
            d.ext_clk,
            regs.read(d.rate_or_toggle, sub),
            regs.read(d.len_reg, sub),
            regs.read(d.change_or_prob, sub),
            regs.read(d.seed_reg, sub),
        );
        o0[sub] = a;
        o1[sub] = b;
        o2[sub] = c;
        o3[sub] = w;
    }
    regs.write_all(d.dst0, o0);
    regs.write_all(d.dst1, o1);
    regs.write_all(d.dst2, o2);
    regs.write_all(d.dst3, o3);
}

#[allow(clippy::too_many_arguments)]
fn run_fft_convolver(
    conv_idx: usize,
    slab_reg: usize,
    in_l: usize,
    in_r: usize,
    dst_l: usize,
    dst_r: usize,
    regs: &mut LaneRegs<'_>,
    s1_ro: &[f64],
    ctx: &mut SolverExecCtx<'_>,
) {
    let slab_val = match regs {
        LaneRegs::Poly { .. } => s1_ro[slab_reg],
        LaneRegs::Shared { s1 } => s1[slab_reg],
    };
    let slab_id = crate::math::round_js_s(slab_val) as u32;
    let sgen = ctx.slab_gens.get(&slab_id).copied().unwrap_or(0);
    let slab = ctx.slabs.get(&slab_id);
    let mut ol = [0.0; 4];
    let mut or_arr = [0.0; 4];
    for sub in 0..regs.lane_count() {
        if !regs.lane_active(sub) {
            continue;
        }
        let lane = regs.group() * 4 + sub;
        if lane >= ctx.active_lanes {
            break;
        }
        let conv = &mut ctx.convolvers[conv_idx + lane];
        conv.sync_slab(slab_id, sgen, slab);
        let (wl, wr) = conv.step(regs.read(in_l, sub), regs.read(in_r, sub));
        ol[sub] = wl;
        or_arr[sub] = wr;
    }
    regs.write_all(dst_l, ol);
    regs.write_all(dst_r, or_arr);
}

#[allow(clippy::too_many_arguments)]
fn run_table_or_delay_op(sop: SolverOp, regs: &mut LaneRegs<'_>, states: &mut [StateSlot]) -> bool {
    match sop {
        SolverOp::TableLerp {
            table_slot,
            offset,
            len,
            pos,
            dst,
        } => {
            let tbl = &states[table_slot].data[offset..offset + len];
            let mut outs = [0.0; 4];
            for (sub, out) in outs.iter_mut().take(regs.lane_count()).enumerate() {
                if regs.lane_active(sub) {
                    *out = delays::table_lerp(tbl, regs.read(pos, sub));
                }
            }
            regs.write_all(dst, outs);
            true
        }
        SolverOp::PiecewiseCurve {
            table_slot,
            count,
            x,
            dst,
        } => {
            let tbl = &states[table_slot].data[..count * 3];
            let mut outs = [0.0; 4];
            for (sub, out) in outs.iter_mut().take(regs.lane_count()).enumerate() {
                if regs.lane_active(sub) {
                    *out = delays::piecewise_curve(tbl, count, regs.read(x, sub));
                }
            }
            regs.write_all(dst, outs);
            true
        }
        SolverOp::DelayRead {
            slot,
            cap,
            lag,
            interp,
            dst,
        } => {
            let stride = cap + 1;
            let base = regs.group() * states[slot].group_stride;
            let mut outs = [0.0; 4];
            for (sub, out) in outs.iter_mut().take(regs.lane_count()).enumerate() {
                if regs.lane_active(sub) {
                    let off = base + sub * stride;
                    *out = delays::delay_read(
                        &states[slot].data[off..off + stride],
                        cap,
                        regs.read(lag, sub),
                        interp,
                    );
                }
            }
            regs.write_all(dst, outs);
            true
        }
        SolverOp::DelayWrite { slot, cap, src } => {
            let stride = cap + 1;
            let base = regs.group() * states[slot].group_stride;
            for sub in 0..regs.lane_count() {
                if regs.lane_active(sub) {
                    let off = base + sub * stride;
                    delays::delay_write(
                        &mut states[slot].data[off..off + stride],
                        cap,
                        regs.read(src, sub),
                    );
                }
            }
            true
        }
        _ => false,
    }
}

fn run_bank_op(sop: SolverOp, regs: &mut LaneRegs<'_>, states: &mut [StateSlot]) -> bool {
    match sop {
        SolverOp::ModalBank {
            slot,
            modes,
            drive,
            power_limit,
            dst_im,
            dst_re,
        } => {
            let per_lane = modes * 6;
            let base = regs.group() * states[slot].group_stride;
            let mut out_im = [0.0; 4];
            let mut out_re = [0.0; 4];
            for sub in 0..regs.lane_count() {
                if !regs.lane_active(sub) {
                    continue;
                }
                let off = base + sub * per_lane;
                let (im, re) = modal::step_modal_bank_lane(
                    &mut states[slot].data[off..off + per_lane],
                    modes,
                    regs.read(drive, sub),
                    power_limit,
                );
                out_im[sub] = im;
                out_re[sub] = re;
            }
            regs.write_all(dst_im, out_im);
            regs.write_all(dst_re, out_re);
            true
        }
        SolverOp::HarmonicBank {
            slot,
            max_partials,
            count,
            sync,
            dst,
        } => {
            let per_lane = max_partials * 3 + 1;
            let base = regs.group() * states[slot].group_stride;
            let mut outs = [0.0; 4];
            for (sub, out) in outs.iter_mut().take(regs.lane_count()).enumerate() {
                if regs.lane_active(sub) {
                    let off = base + sub * per_lane;
                    *out = modal::step_harmonic_bank_lane(
                        &mut states[slot].data[off..off + per_lane],
                        max_partials,
                        regs.read(count, sub),
                        regs.read(sync, sub),
                    );
                }
            }
            regs.write_all(dst, outs);
            true
        }
        _ => false,
    }
}

fn run_dual_solver(
    sop: SolverOp,
    regs: &mut LaneRegs<'_>,
    s1_ro: &[f64],
    states: &mut [StateSlot],
    ctx: &mut SolverExecCtx<'_>,
) {
    if run_table_or_delay_op(sop, regs, states) || run_bank_op(sop, regs, states) {
        return;
    }
    match sop {
        SolverOp::Biquad(idx) => run_biquad(ctx.arena.biquads[idx], regs, states),
        SolverOp::Allpass1Chain {
            slot,
            offset,
            stages,
            x,
            k,
            dst,
        } => match regs {
            LaneRegs::Poly { v4, group, .. } => {
                let base = *group * states[slot].group_stride + offset;
                v4[dst] = filters::allpass1_chain_v4(
                    &mut states[slot].data[base..base + stages * 4],
                    stages,
                    v4[x],
                    v4[k],
                );
            }
            LaneRegs::Shared { s1 } => {
                s1[dst] = filters::allpass1_chain_s1(
                    &mut states[slot].data[offset..offset + stages],
                    stages,
                    s1[x],
                    s1[k],
                );
            }
        },
        SolverOp::Allpass2Chain {
            slot,
            offset,
            branch,
            x,
            dst,
        } => {
            let coeffs = if branch == 0 { &HILB_A } else { &HILB_B };
            match regs {
                LaneRegs::Poly { v4, group, .. } => {
                    let base = *group * states[slot].group_stride + offset;
                    v4[dst] = filters::allpass2_chain_v4(
                        &mut states[slot].data[base..base + 64],
                        v4[x],
                        coeffs,
                    );
                }
                LaneRegs::Shared { s1 } => {
                    s1[dst] = filters::allpass2_chain_s1(
                        &mut states[slot].data[offset..offset + 16],
                        s1[x],
                        coeffs,
                    );
                }
            }
        }
        SolverOp::SvfZdf(idx) => run_svf_zdf(ctx.arena.svf_zdfs[idx], regs, states, ctx.sr),
        SolverOp::CoupledNet(idx) => {
            run_coupled_net(ctx.arena.coupled_nets[idx], regs, states, ctx.sr)
        }
        SolverOp::Fdn8(idx) => {
            run_fdn8(ctx.arena.fdn8s[idx], regs, states, ctx.sr, ctx.fdn8_layout)
        }
        SolverOp::StftMorph(idx) => {
            run_stft_morph(ctx.arena.stft_morphs[idx], regs, states, ctx.sr)
        }
        SolverOp::FftConvolver {
            conv_idx,
            slab_reg,
            in_l,
            in_r,
            dst_l,
            dst_r,
        } => run_fft_convolver(
            conv_idx, slab_reg, in_l, in_r, dst_l, dst_r, regs, s1_ro, ctx,
        ),
        SolverOp::SamplePlay(idx) => {
            run_sample_play(ctx.arena.sample_plays[idx], regs, states, ctx)
        }
        SolverOp::ShiftLfsr(idx) => {
            run_shift_lfsr(ctx.arena.shift_lfsrs[idx], regs, states, ctx.sr)
        }
        _ => {}
    }
}

pub fn run_poly_solver(
    sop: SolverOp,
    group: usize,
    active_mask: u8,
    v4: &mut [F64x4],
    s1: &[f64],
    states: &mut [StateSlot],
    ctx: &mut SolverExecCtx<'_>,
) {
    if active_mask == 0 {
        return;
    }
    if let SolverOp::VoiceAllocateV4 {
        pool_slot,
        event_slot,
        capacity,
        unison,
        steal_mode,
        dst_pitch,
        dst_vel,
        dst_gate,
        dst_trig,
    } = sop
    {
        if group == 0 {
            let (pool, ev) = split_two_mut(states, pool_slot, event_slot);
            routing::update_voice_allocator_pool(pool, ev, ctx.frame_counter, capacity, steal_mode);
        }
        let pool = &states[pool_slot].data;
        let mut p_out = [60.0; 4];
        let mut v_out = [0.0; 4];
        let mut g_out = [0.0; 4];
        let mut t_out = [0.0; 4];
        for sub in 0..4 {
            let lane = group * 4 + sub;
            let slot = (lane / unison.max(1)).min(capacity - 1);
            let b = 4 + slot * 5;
            p_out[sub] = pool[b];
            v_out[sub] = pool[b + 1];
            g_out[sub] = pool[b + 3];
            t_out[sub] = pool[b + 4];
        }
        v4[dst_pitch] = F64x4::from_array(p_out);
        v4[dst_vel] = F64x4::from_array(v_out);
        v4[dst_gate] = F64x4::from_array(g_out);
        v4[dst_trig] = F64x4::from_array(t_out);
        return;
    }
    let mut regs = LaneRegs::Poly {
        v4,
        group,
        active_mask,
    };
    run_dual_solver(sop, &mut regs, s1, states, ctx);
}

pub fn run_shared_solver(
    sop: SolverOp,
    num_v4: usize,
    all_v4: &[F64x4],
    s1: &mut [f64],
    states: &mut [StateSlot],
    ctx: &mut SolverExecCtx<'_>,
) {
    match sop {
        SolverOp::FramePushS1 { slot, src, dst } => {
            s1[dst] = modal::step_frame_push_s1(&mut states[slot].data, s1[src]);
        }
        SolverOp::SpectrumS1 {
            ring_slot,
            spec_slot,
            src,
            dst,
        } => {
            let (ring, spec) = split_mut_and_mut(states, ring_slot, spec_slot);
            s1[dst] = spectrum::push_sample(ring, spec, s1[src]);
        }
        SolverOp::ReduceMaskedV4ToS1 {
            src,
            gate,
            key,
            mode,
            arg,
            dst_val,
            dst_sel,
        } => {
            let (val, sel) = routing::reduce_masked_lanes(
                all_v4,
                num_v4,
                ctx.active_lanes,
                routing::ReduceMaskedSpec {
                    src_reg: src,
                    gate_reg: gate,
                    key_reg: key,
                    mode,
                    arg,
                },
            );
            s1[dst_val] = val;
            s1[dst_sel] = sel;
        }
        SolverOp::PackAllLanes {
            src,
            pkt_slot,
            dst_count,
        } => {
            s1[dst_count] = routing::pack_all_lanes(
                all_v4,
                num_v4,
                ctx.active_lanes,
                src,
                &mut states[pkt_slot].data,
            );
        }
        SolverOp::PackHeldLanes {
            unison,
            val,
            gate,
            vel,
            age,
            pkt_slot,
            dst_count,
        } => {
            s1[dst_count] = routing::pack_held_lanes(
                all_v4,
                num_v4,
                ctx.active_lanes,
                unison,
                val,
                gate,
                vel,
                age,
                &mut states[pkt_slot].data,
            );
        }
        SolverOp::EventTransformS1 {
            in_slot,
            out_slot,
            transpose,
            gain,
            min_vel,
            dst_gate,
        } => {
            let (out_pkt, in_pkt) = split_two_mut(states, out_slot, in_slot);
            s1[dst_gate] = routing::step_event_transform(
                in_pkt,
                out_pkt,
                s1[transpose],
                s1[gain],
                s1[min_vel],
            );
        }
        SolverOp::SeqTimerS1(idx) => {
            let d = ctx.arena.seq_timers[idx];
            let (st, tr) = split_two_mut(states, d.state_slot, d.transport_slot);
            let (tick, rst, index, phase, samples) = routing::step_seq_timer(
                st,
                tr,
                d.fixed_span,
                d.is_beat,
                d.use_swing,
                d.use_loop,
                d.ext_connected,
                s1[d.clk_in],
                s1[d.clk_period],
                s1[d.rst_in],
                s1[d.launch_in],
            );
            s1[d.dst_tick] = tick;
            s1[d.dst_restart] = rst;
            s1[d.dst_index] = index;
            s1[d.dst_phase] = phase;
            s1[d.dst_samples] = samples;
        }
        SolverOp::SeqAxisS1(idx) => {
            let d = ctx.arena.seq_axes[idx];
            let row_off = s1[d.row_offset_reg].max(0.0) as usize;
            let (moved, index, step, end) = if let Some(gs) = d.gate_slot {
                let (st, gates) = split_two_mut(states, d.state_slot, gs);
                routing::step_seq_axis(
                    st,
                    Some(gates),
                    row_off,
                    d.len,
                    d.dir,
                    d.addr_mode,
                    s1[d.addr_reg],
                    d.clocked,
                    s1[d.advance_reg] > 0.5,
                    s1[d.reset_reg] > 0.5,
                )
            } else {
                routing::step_seq_axis(
                    &mut states[d.state_slot].data,
                    None,
                    row_off,
                    d.len,
                    d.dir,
                    d.addr_mode,
                    s1[d.addr_reg],
                    d.clocked,
                    s1[d.advance_reg] > 0.5,
                    s1[d.reset_reg] > 0.5,
                )
            };
            s1[d.dst_moved] = moved;
            s1[d.dst_index] = index;
            s1[d.dst_step] = step;
            s1[d.dst_end] = end;
        }
        SolverOp::ChordArpS1(idx) => {
            let d = ctx.arena.chord_arps[idx];
            let (st, ev_pkt, notes) =
                split_two_mut_and_ref(states, d.state_slot, d.event_slot, d.notes_slot);
            let (res, pitch, vel) = routing::step_chord_arp(
                st,
                notes,
                ev_pkt,
                d.order_mode,
                d.latch,
                d.retrigger,
                s1[d.octaves_reg],
                s1[d.repeats_reg],
                s1[d.inherit_reg],
                s1[d.tick_reg] > 0.5,
                s1[d.reset_reg] > 0.5,
            );
            s1[d.dst_res] = res;
            s1[d.dst_pitch] = pitch;
            s1[d.dst_vel] = vel;
        }
        other => {
            let mut regs = LaneRegs::Shared { s1 };
            run_dual_solver(other, &mut regs, &[], states, ctx);
        }
    }
}
