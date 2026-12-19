//! Load-time bounds-checked decoder and sample-rate dispatchers for domain-agnostic DSP solvers.

pub mod convolver;
pub mod delays;
pub mod filters;
pub mod modal;
pub mod routing;
pub mod sampler;

use alloc::collections::BTreeMap;
use alloc::vec::Vec;

use crate::opcodes::*;
use crate::simd::F64x4;
use crate::vm::{Bounds, SampleSlab, StateSlot, WordCursor};
use convolver::StereoConvolverInstance;
use sampler::{SAMPLER_STATE_STRIDE, SamplePlayInputs};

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
    pub is_poly: bool,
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
    pub aux_used: bool,
    pub aux_watched: bool,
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
    pub params: [usize; 15],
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

#[derive(Clone, Debug, Default)]
pub struct SolverArena {
    pub biquads: Vec<BiquadOp>,
    pub svf_zdfs: Vec<SvfZdfOp>,
    pub fdn8s: Vec<Fdn8Op>,
    pub coupled_nets: Vec<CoupledNetOp>,
    pub sample_plays: Vec<SamplePlayOp>,
    pub shift_lfsrs: Vec<ShiftLfsrOp>,
    pub seq_timers: Vec<SeqTimerOp>,
    pub seq_axes: Vec<SeqAxisOp>,
    pub chord_arps: Vec<ChordArpOp>,
}

#[derive(Clone, Copy, Debug)]
pub enum SolverOp {
    TableLerpV4 {
        table_slot: usize,
        offset: usize,
        len: usize,
        pos: usize,
        dst: usize,
    },
    TableLerpS1 {
        table_slot: usize,
        offset: usize,
        len: usize,
        pos: usize,
        dst: usize,
    },
    PiecewiseCurveV4 {
        table_slot: usize,
        count: usize,
        x: usize,
        dst: usize,
    },
    PiecewiseCurveS1 {
        table_slot: usize,
        count: usize,
        x: usize,
        dst: usize,
    },
    DelayReadV4 {
        slot: usize,
        cap: usize,
        lag: usize,
        interp: u32,
        dst: usize,
    },
    DelayReadS1 {
        slot: usize,
        cap: usize,
        lag: usize,
        interp: u32,
        dst: usize,
    },
    DelayWriteV4 {
        slot: usize,
        cap: usize,
        src: usize,
    },
    DelayWriteS1 {
        slot: usize,
        cap: usize,
        src: usize,
    },
    BiquadV4(usize),
    BiquadS1(usize),
    Allpass1ChainV4 {
        slot: usize,
        offset: usize,
        stages: usize,
        x: usize,
        k: usize,
        dst: usize,
    },
    Allpass1ChainS1 {
        slot: usize,
        offset: usize,
        stages: usize,
        x: usize,
        k: usize,
        dst: usize,
    },
    Allpass2ChainV4 {
        slot: usize,
        offset: usize,
        branch: u32,
        x: usize,
        dst: usize,
    },
    Allpass2ChainS1 {
        slot: usize,
        offset: usize,
        branch: u32,
        x: usize,
        dst: usize,
    },
    SvfZdfV4(usize),
    SvfZdfS1(usize),
    ModalBankV4 {
        slot: usize,
        modes: usize,
        drive: usize,
        power_limit: f64,
        dst_im: usize,
        dst_re: usize,
    },
    ModalBankS1 {
        slot: usize,
        modes: usize,
        drive: usize,
        power_limit: f64,
        dst_im: usize,
        dst_re: usize,
    },
    HarmonicBankV4 {
        slot: usize,
        max_partials: usize,
        count: usize,
        sync: usize,
        dst: usize,
    },
    HarmonicBankS1 {
        slot: usize,
        max_partials: usize,
        count: usize,
        sync: usize,
        dst: usize,
    },
    CoupledNetV4(usize),
    CoupledNetS1(usize),
    Fdn8V4(usize),
    Fdn8S1(usize),
    FftConvolverV4 {
        conv_idx: usize,
        slab_reg: usize,
        in_l: usize,
        in_r: usize,
        dst_l: usize,
        dst_r: usize,
    },
    FftConvolverS1 {
        conv_idx: usize,
        slab_reg: usize,
        in_l: usize,
        in_r: usize,
        dst_l: usize,
        dst_r: usize,
    },
    SamplePlayV4(usize),
    SamplePlayS1(usize),
    FramePushS1 {
        slot: usize,
        src: usize,
        dst: usize,
    },
    HannDft32S1 {
        frame_slot: usize,
        spec_slot: usize,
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
    ShiftLfsrV4(usize),
    ShiftLfsrS1(usize),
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
    Some(if poly {
        SolverOp::BiquadV4(idx)
    } else {
        SolverOp::BiquadS1(idx)
    })
}

fn decode_allpass_op(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<SolverOp> {
    match op {
        OP_ALLPASS1_CHAIN_V4 | OP_ALLPASS1_CHAIN_S1 => {
            let poly = op == OP_ALLPASS1_CHAIN_V4;
            let slot_in = cur.next_usize()?;
            let off_in = cur.next_usize()?;
            let stages = cur.next_usize()?.clamp(1, 16);
            let width = if poly { stages * 4 } else { stages };
            let (slot, offset) = b.check_state(slot_in, off_in, width, poly)?;
            let x = check_reg(b, poly, cur.next_usize()?)?;
            let k = check_reg(b, poly, cur.next_usize()?)?;
            let dst = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::Allpass1ChainV4 {
                    slot,
                    offset,
                    stages,
                    x,
                    k,
                    dst,
                }
            } else {
                SolverOp::Allpass1ChainS1 {
                    slot,
                    offset,
                    stages,
                    x,
                    k,
                    dst,
                }
            })
        }
        OP_ALLPASS2_CHAIN_V4 | OP_ALLPASS2_CHAIN_S1 => {
            let poly = op == OP_ALLPASS2_CHAIN_V4;
            let width = if poly { 64 } else { 16 };
            let (slot, offset) =
                b.check_state(cur.next_usize()?, cur.next_usize()?, width, poly)?;
            let branch = cur.next_u32()?;
            let x = check_reg(b, poly, cur.next_usize()?)?;
            let dst = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::Allpass2ChainV4 {
                    slot,
                    offset,
                    branch,
                    x,
                    dst,
                }
            } else {
                SolverOp::Allpass2ChainS1 {
                    slot,
                    offset,
                    branch,
                    x,
                    dst,
                }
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
        is_poly: poly,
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
        aux_used: true,
        aux_watched: false,
    };
    let idx = arena.svf_zdfs.len();
    arena.svf_zdfs.push(desc);
    Some(if poly {
        SolverOp::SvfZdfV4(idx)
    } else {
        SolverOp::SvfZdfS1(idx)
    })
}

fn decode_filter_solver(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    match op {
        OP_BIQUAD_V4 | OP_BIQUAD_S1 => decode_biquad_op(op == OP_BIQUAD_V4, cur, b, arena),
        OP_ALLPASS1_CHAIN_V4 | OP_ALLPASS1_CHAIN_S1 | OP_ALLPASS2_CHAIN_V4
        | OP_ALLPASS2_CHAIN_S1 => decode_allpass_op(op, cur, b),
        OP_SVF_ZDF_V4 | OP_SVF_ZDF_S1 => decode_svf_zdf_op(op == OP_SVF_ZDF_V4, cur, b, arena),
        _ => None,
    }
}

fn decode_table_solver(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<SolverOp> {
    match op {
        OP_TABLE_LERP_V4 | OP_TABLE_LERP_S1 => {
            let poly = op == OP_TABLE_LERP_V4;
            let slot_in = cur.next_usize()?;
            let offset_in = cur.next_usize()?;
            let len = cur.next_usize()?.max(1);
            let (table_slot, offset) = b.check_state(slot_in, offset_in, len, false)?;
            let pos = check_reg(b, poly, cur.next_usize()?)?;
            let dst = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::TableLerpV4 {
                    table_slot,
                    offset,
                    len,
                    pos,
                    dst,
                }
            } else {
                SolverOp::TableLerpS1 {
                    table_slot,
                    offset,
                    len,
                    pos,
                    dst,
                }
            })
        }
        OP_PIECEWISE_CURVE_V4 | OP_PIECEWISE_CURVE_S1 => {
            let poly = op == OP_PIECEWISE_CURVE_V4;
            let slot_in = cur.next_usize()?;
            let count = cur.next_usize()?.max(2);
            let (table_slot, _) = b.check_state(slot_in, 0, count * 3, false)?;
            let x = check_reg(b, poly, cur.next_usize()?)?;
            let dst = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::PiecewiseCurveV4 {
                    table_slot,
                    count,
                    x,
                    dst,
                }
            } else {
                SolverOp::PiecewiseCurveS1 {
                    table_slot,
                    count,
                    x,
                    dst,
                }
            })
        }
        _ => None,
    }
}

fn decode_delay_ring_solver(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<SolverOp> {
    match op {
        OP_DELAY_READ_V4 | OP_DELAY_READ_S1 => {
            let poly = op == OP_DELAY_READ_V4;
            let slot_in = cur.next_usize()?;
            let cap = cur.next_usize()?.max(2);
            let width = if poly { (cap + 1) * 4 } else { cap + 1 };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            let lag = check_reg(b, poly, cur.next_usize()?)?;
            let interp = cur.next_u32()?;
            let dst = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::DelayReadV4 {
                    slot,
                    cap,
                    lag,
                    interp,
                    dst,
                }
            } else {
                SolverOp::DelayReadS1 {
                    slot,
                    cap,
                    lag,
                    interp,
                    dst,
                }
            })
        }
        OP_DELAY_WRITE_V4 | OP_DELAY_WRITE_S1 => {
            let poly = op == OP_DELAY_WRITE_V4;
            let slot_in = cur.next_usize()?;
            let cap = cur.next_usize()?.max(2);
            let width = if poly { (cap + 1) * 4 } else { cap + 1 };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            let src = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::DelayWriteV4 { slot, cap, src }
            } else {
                SolverOp::DelayWriteS1 { slot, cap, src }
            })
        }
        _ => None,
    }
}

fn decode_delay_table_solver(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_table_solver(op, cur, b) {
        return Some(res);
    }
    if let Some(res) = decode_delay_ring_solver(op, cur, b) {
        return Some(res);
    }
    if matches!(op, OP_FDN8_V4 | OP_FDN8_S1) {
        let poly = op == OP_FDN8_V4;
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
        return Some(if poly {
            SolverOp::Fdn8V4(idx)
        } else {
            SolverOp::Fdn8S1(idx)
        });
    }
    None
}

fn decode_bank_solver(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
) -> Option<SolverOp> {
    match op {
        OP_MODAL_BANK_V4 | OP_MODAL_BANK_S1 => {
            let poly = op == OP_MODAL_BANK_V4;
            let slot_in = cur.next_usize()?;
            let modes = cur.next_usize()?.clamp(1, 32);
            let width = if poly { modes * 6 * 4 } else { modes * 6 };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            let drive = check_reg(b, poly, cur.next_usize()?)?;
            let power_limit = consts[b.check_const(cur.next_usize()?)?];
            let dst_im = check_reg(b, poly, cur.next_usize()?)?;
            let dst_re = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::ModalBankV4 {
                    slot,
                    modes,
                    drive,
                    power_limit,
                    dst_im,
                    dst_re,
                }
            } else {
                SolverOp::ModalBankS1 {
                    slot,
                    modes,
                    drive,
                    power_limit,
                    dst_im,
                    dst_re,
                }
            })
        }
        OP_HARMONIC_BANK_V4 | OP_HARMONIC_BANK_S1 => {
            let poly = op == OP_HARMONIC_BANK_V4;
            let slot_in = cur.next_usize()?;
            let max_partials = cur.next_usize()?.clamp(1, 128);
            let per_lane = max_partials * 3 + 1;
            let width = if poly { per_lane * 4 } else { per_lane };
            let (slot, _) = b.check_state(slot_in, 0, width, poly)?;
            let count = check_reg(b, poly, cur.next_usize()?)?;
            let sync = check_reg(b, poly, cur.next_usize()?)?;
            let dst = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::HarmonicBankV4 {
                    slot,
                    max_partials,
                    count,
                    sync,
                    dst,
                }
            } else {
                SolverOp::HarmonicBankS1 {
                    slot,
                    max_partials,
                    count,
                    sync,
                    dst,
                }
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
    Some(if poly {
        SolverOp::CoupledNetV4(idx)
    } else {
        SolverOp::CoupledNetS1(idx)
    })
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
    Some(if poly {
        SolverOp::ShiftLfsrV4(idx)
    } else {
        SolverOp::ShiftLfsrS1(idx)
    })
}

fn decode_modal_acoustic_solver(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_bank_solver(op, cur, b, consts) {
        return Some(res);
    }
    match op {
        OP_COUPLED_NET_V4 | OP_COUPLED_NET_S1 => {
            decode_coupled_net_op(op == OP_COUPLED_NET_V4, cur, b, arena)
        }
        OP_FRAME_PUSH_S1 => {
            let (slot, _) = b.check_state(cur.next_usize()?, 0, 258, false)?;
            Some(SolverOp::FramePushS1 {
                slot,
                src: b.check_s1(cur.next_usize()?)?,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_HANN_DFT32_S1 => {
            let (frame_slot, _) = b.check_state(cur.next_usize()?, 0, 258, false)?;
            let (spec_slot, _) = b.check_state(cur.next_usize()?, 0, 33, false)?;
            if frame_slot == spec_slot {
                return None;
            }
            Some(SolverOp::HannDft32S1 {
                frame_slot,
                spec_slot,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_SHIFT_LFSR_V4 | OP_SHIFT_LFSR_S1 => {
            decode_shift_lfsr_op(op == OP_SHIFT_LFSR_V4, cur, b, arena)
        }
        _ => None,
    }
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
    let (cfg_slot, _) = b.check_state(cur.next_usize()?, 0, 14, false)?;
    let (rr_slot, _) = b.check_state(cur.next_usize()?, 0, 1, false)?;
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
    let mut params = [0_usize; 15];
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
    Some(if poly {
        SolverOp::SamplePlayV4(idx)
    } else {
        SolverOp::SamplePlayS1(idx)
    })
}

fn decode_slab_solver(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    num_convolvers: usize,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    match op {
        OP_FFT_CONVOLVER_V4 | OP_FFT_CONVOLVER_S1 => {
            let poly = op == OP_FFT_CONVOLVER_V4;
            let conv_idx = cur.next_usize()?;
            let needed = if poly {
                conv_idx.checked_add(b.active_lanes.div_ceil(4) * 4)?
            } else {
                conv_idx.checked_add(1)?
            };
            if needed > num_convolvers {
                return None;
            }
            let slab_reg = b.check_s1(cur.next_usize()?)?;
            let in_l = check_reg(b, poly, cur.next_usize()?)?;
            let in_r = check_reg(b, poly, cur.next_usize()?)?;
            let dst_l = check_reg(b, poly, cur.next_usize()?)?;
            let dst_r = check_reg(b, poly, cur.next_usize()?)?;
            Some(if poly {
                SolverOp::FftConvolverV4 {
                    conv_idx,
                    slab_reg,
                    in_l,
                    in_r,
                    dst_l,
                    dst_r,
                }
            } else {
                SolverOp::FftConvolverS1 {
                    conv_idx,
                    slab_reg,
                    in_l,
                    in_r,
                    dst_l,
                    dst_r,
                }
            })
        }
        OP_SAMPLE_PLAY_V4 | OP_SAMPLE_PLAY_S1 => {
            decode_sample_play_op(op == OP_SAMPLE_PLAY_V4, cur, b, arena)
        }
        _ => None,
    }
}

fn decode_lane_reduce_solver(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<SolverOp> {
    match op {
        OP_REDUCE_MASKED_V4_TO_S1 => Some(SolverOp::ReduceMaskedV4ToS1 {
            src: b.check_v4(cur.next_usize()?)?,
            gate: b.check_v4(cur.next_usize()?)?,
            key: b.check_v4(cur.next_usize()?)?,
            mode: cur.next_u32()?,
            arg: cur.next_usize()?,
            dst_val: b.check_s1(cur.next_usize()?)?,
            dst_sel: b.check_s1(cur.next_usize()?)?,
        }),
        OP_PACK_ALL_LANES => Some(SolverOp::PackAllLanes {
            src: b.check_v4(cur.next_usize()?)?,
            pkt_slot: b.check_state(cur.next_usize()?, 0, 33, false)?.0,
            dst_count: b.check_s1(cur.next_usize()?)?,
        }),
        OP_PACK_HELD_LANES => Some(SolverOp::PackHeldLanes {
            unison: cur.next_usize()?.max(1),
            val: b.check_v4(cur.next_usize()?)?,
            gate: b.check_v4(cur.next_usize()?)?,
            vel: b.check_v4(cur.next_usize()?)?,
            age: b.check_v4(cur.next_usize()?)?,
            pkt_slot: b.check_state(cur.next_usize()?, 0, 97, false)?.0,
            dst_count: b.check_s1(cur.next_usize()?)?,
        }),
        _ => None,
    }
}

fn decode_event_voice_solver(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<SolverOp> {
    match op {
        OP_EVENT_TRANSFORM_S1 => {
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
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_lane_reduce_solver(op, cur, b) {
        return Some(res);
    }
    if let Some(res) = decode_event_voice_solver(op, cur, b) {
        return Some(res);
    }
    match op {
        OP_SEQ_TIMER_S1 => decode_seq_timer_op(cur, b, consts, arena),
        OP_SEQ_AXIS_S1 => decode_seq_axis_op(cur, b, arena),
        OP_CHORD_ARP_S1 => decode_chord_arp_op(cur, b, arena),
        _ => None,
    }
}

pub fn decode_solver_op(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    num_convolvers: usize,
    arena: &mut SolverArena,
) -> Option<SolverOp> {
    if let Some(res) = decode_delay_table_solver(op, cur, b, arena) {
        return Some(res);
    }
    if let Some(res) = decode_filter_solver(op, cur, b, arena) {
        return Some(res);
    }
    if let Some(res) = decode_modal_acoustic_solver(op, cur, b, consts, arena) {
        return Some(res);
    }
    if let Some(res) = decode_slab_solver(op, cur, b, num_convolvers, arena) {
        return Some(res);
    }
    decode_routing_solver(op, cur, b, consts, arena)
}

pub struct SolverExecCtx<'a> {
    pub sr: f64,
    pub frame_counter: u64,
    pub active_lanes: usize,
    pub need_all_outputs: bool,
    pub fdn8_layout: &'a delays::Fdn8Layout,
    pub arena: &'a SolverArena,
    pub slabs: &'a BTreeMap<u32, SampleSlab>,
    pub slab_gens: &'a BTreeMap<u32, u32>,
    pub convolvers: &'a mut [StereoConvolverInstance],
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

#[allow(clippy::too_many_arguments)]
fn run_poly_delay_read(
    slot: usize,
    cap: usize,
    lag: usize,
    interp: u32,
    dst: usize,
    group: usize,
    active_mask: u8,
    v4: &mut [F64x4],
    states: &mut [StateSlot],
) {
    let stride = cap + 1;
    let base = group * states[slot].group_stride;
    if active_mask.count_ones() == 1 {
        let sub = active_mask.trailing_zeros() as usize;
        let off = base + sub * stride;
        let val = delays::delay_read(
            &states[slot].data[off..off + stride],
            cap,
            v4[lag].lane(sub),
            interp,
        );
        v4[dst] = F64x4::zero().with_lane(sub, val);
        return;
    }
    let lags = v4[lag].to_array();
    let mut outs = [0.0; 4];
    for sub in 0..4 {
        if (active_mask >> sub) & 1 != 0 {
            let off = base + sub * stride;
            outs[sub] = delays::delay_read(
                &states[slot].data[off..off + stride],
                cap,
                lags[sub],
                interp,
            );
        }
    }
    v4[dst] = F64x4::from_array(outs);
}

fn run_poly_delay_write(
    slot: usize,
    cap: usize,
    src: usize,
    group: usize,
    active_mask: u8,
    v4: &[F64x4],
    states: &mut [StateSlot],
) {
    let stride = cap + 1;
    let base = group * states[slot].group_stride;
    if active_mask.count_ones() == 1 {
        let sub = active_mask.trailing_zeros() as usize;
        let off = base + sub * stride;
        delays::delay_write(
            &mut states[slot].data[off..off + stride],
            cap,
            v4[src].lane(sub),
        );
        return;
    }
    let vals = v4[src].to_array();
    for (sub, &val) in vals.iter().enumerate() {
        if (active_mask >> sub) & 1 != 0 {
            let off = base + sub * stride;
            delays::delay_write(&mut states[slot].data[off..off + stride], cap, val);
        }
    }
}

fn run_poly_biquad(
    d: BiquadOp,
    group: usize,
    active_mask: u8,
    v4: &mut [F64x4],
    states: &mut [StateSlot],
) {
    let base = group * states[d.slot].group_stride + d.offset;
    if active_mask.count_ones() == 1 {
        let sub = active_mask.trailing_zeros() as usize;
        let z = &mut states[d.slot].data[base..base + 8];
        let x = v4[d.x].lane(sub);
        let y = v4[d.b0].lane(sub) * x + z[sub];
        z[sub] = v4[d.b1].lane(sub) * x - v4[d.a1].lane(sub) * y + z[4 + sub];
        z[4 + sub] = v4[d.b2].lane(sub) * x - v4[d.a2].lane(sub) * y;
        v4[d.dst] = F64x4::zero().with_lane(sub, y);
    } else {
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
    match sop {
        SolverOp::TableLerpV4 {
            table_slot,
            offset,
            len,
            pos,
            dst,
        } => {
            let tbl = &states[table_slot].data[offset..offset + len];
            if active_mask == 1 {
                v4[dst].set_lane0(delays::table_lerp(tbl, v4[pos].lane0()));
            } else {
                let p = v4[pos].to_array();
                v4[dst] = F64x4::from_array(p.map(|x| delays::table_lerp(tbl, x)));
            }
        }
        SolverOp::PiecewiseCurveV4 {
            table_slot,
            count,
            x,
            dst,
        } => {
            let tbl = &states[table_slot].data[..count * 3];
            if active_mask == 1 {
                v4[dst].set_lane0(delays::piecewise_curve(tbl, count, v4[x].lane0()));
            } else {
                let xs = v4[x].to_array();
                v4[dst] = F64x4::from_array(xs.map(|u| delays::piecewise_curve(tbl, count, u)));
            }
        }
        SolverOp::DelayReadV4 {
            slot,
            cap,
            lag,
            interp,
            dst,
        } => run_poly_delay_read(slot, cap, lag, interp, dst, group, active_mask, v4, states),
        SolverOp::DelayWriteV4 { slot, cap, src } => {
            run_poly_delay_write(slot, cap, src, group, active_mask, v4, states)
        }
        SolverOp::BiquadV4(idx) => {
            run_poly_biquad(ctx.arena.biquads[idx], group, active_mask, v4, states)
        }
        SolverOp::Allpass1ChainV4 {
            slot,
            offset,
            stages,
            x,
            k,
            dst,
        } => {
            let base = group * states[slot].group_stride + offset;
            v4[dst] = filters::allpass1_chain_v4(
                &mut states[slot].data[base..base + stages * 4],
                stages,
                v4[x],
                v4[k],
            );
        }
        SolverOp::Allpass2ChainV4 {
            slot,
            offset,
            branch,
            x,
            dst,
        } => {
            let base = group * states[slot].group_stride + offset;
            let coeffs = if branch == 0 { &HILB_A } else { &HILB_B };
            v4[dst] =
                filters::allpass2_chain_v4(&mut states[slot].data[base..base + 64], v4[x], coeffs);
        }
        SolverOp::SvfZdfV4(idx) => {
            let d = ctx.arena.svf_zdfs[idx];
            run_poly_svf_zdf(
                d,
                group,
                active_mask,
                d.aux_used || ctx.need_all_outputs,
                v4,
                states,
                ctx.sr,
            );
        }
        SolverOp::ModalBankV4 {
            slot,
            modes,
            drive,
            power_limit,
            dst_im,
            dst_re,
        } => {
            let per_lane = modes * 6;
            let base = group * states[slot].group_stride;
            let dr = v4[drive].to_array();
            let mut out_im = [0.0; 4];
            let mut out_re = [0.0; 4];
            for sub in 0..4 {
                if (active_mask >> sub) & 1 == 0 {
                    continue;
                }
                let off = base + sub * per_lane;
                let (im, re) = modal::step_modal_bank_lane(
                    &mut states[slot].data[off..off + per_lane],
                    modes,
                    dr[sub],
                    power_limit,
                );
                out_im[sub] = im;
                out_re[sub] = re;
            }
            v4[dst_im] = F64x4::from_array(out_im);
            v4[dst_re] = F64x4::from_array(out_re);
        }
        SolverOp::HarmonicBankV4 {
            slot,
            max_partials,
            count,
            sync,
            dst,
        } => {
            let per_lane = max_partials * 3 + 1;
            let base = group * states[slot].group_stride;
            let cs = v4[count].to_array();
            let ss = v4[sync].to_array();
            let mut outs = [0.0; 4];
            for sub in 0..4 {
                if (active_mask >> sub) & 1 == 0 {
                    continue;
                }
                let off = base + sub * per_lane;
                outs[sub] = modal::step_harmonic_bank_lane(
                    &mut states[slot].data[off..off + per_lane],
                    max_partials,
                    cs[sub],
                    ss[sub],
                );
            }
            v4[dst] = F64x4::from_array(outs);
        }
        SolverOp::CoupledNetV4(idx) => {
            run_poly_coupled_net(
                ctx.arena.coupled_nets[idx],
                group,
                active_mask,
                v4,
                states,
                ctx.sr,
            );
        }
        SolverOp::Fdn8V4(idx) => run_poly_fdn8(
            ctx.arena.fdn8s[idx],
            group,
            active_mask,
            v4,
            states,
            ctx.sr,
            ctx.fdn8_layout,
        ),
        SolverOp::FftConvolverV4 {
            conv_idx,
            slab_reg,
            in_l,
            in_r,
            dst_l,
            dst_r,
        } => {
            let slab_id = crate::math::round_js_s(s1[slab_reg]) as u32;
            let sgen = ctx.slab_gens.get(&slab_id).copied().unwrap_or(0);
            let slab = ctx.slabs.get(&slab_id);
            let ls = v4[in_l].to_array();
            let rs = v4[in_r].to_array();
            let mut ol = [0.0; 4];
            let mut or_arr = [0.0; 4];
            for sub in 0..4 {
                if (active_mask >> sub) & 1 == 0 {
                    continue;
                }
                let lane = group * 4 + sub;
                if lane >= ctx.active_lanes {
                    break;
                }
                let conv = &mut ctx.convolvers[conv_idx + lane];
                conv.sync_slab(slab_id, sgen, slab);
                let (wl, wr) = conv.step(ls[sub], rs[sub]);
                ol[sub] = wl;
                or_arr[sub] = wr;
            }
            v4[dst_l] = F64x4::from_array(ol);
            v4[dst_r] = F64x4::from_array(or_arr);
        }
        SolverOp::SamplePlayV4(idx) => {
            run_poly_sample_play(
                ctx.arena.sample_plays[idx],
                group,
                active_mask,
                v4,
                states,
                ctx,
            );
        }
        SolverOp::VoiceAllocateV4 {
            pool_slot,
            event_slot,
            capacity,
            unison,
            steal_mode,
            dst_pitch,
            dst_vel,
            dst_gate,
            dst_trig,
        } => {
            if group == 0 {
                let (pool, ev) = split_two_mut(states, pool_slot, event_slot);
                routing::update_voice_allocator_pool(
                    pool,
                    ev,
                    ctx.frame_counter,
                    capacity,
                    steal_mode,
                );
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
        }
        SolverOp::ShiftLfsrV4(idx) => {
            run_poly_shift_lfsr(
                ctx.arena.shift_lfsrs[idx],
                group,
                active_mask,
                v4,
                states,
                ctx.sr,
            );
        }
        _ => {}
    }
}

fn run_poly_svf_zdf(
    d: SvfZdfOp,
    group: usize,
    active_mask: u8,
    need_aux: bool,
    v4: &mut [F64x4],
    states: &mut [StateSlot],
    sr: f64,
) {
    let base = group * states[d.slot].group_stride + d.offset;
    if active_mask.count_ones() == 1 {
        let sub = active_mask.trailing_zeros() as usize;
        let off = base + sub * filters::SVF_ZDF_STRIDE;
        let (out, hi, bp, nt) = filters::eval_svf_zdf_lane(
            &mut states[d.slot].data[off..off + filters::SVF_ZDF_STRIDE],
            sr,
            filters::SvfZdfInputs {
                x: v4[d.x].lane(sub),
                cut_hz: v4[d.cut].lane(sub),
                res_raw: v4[d.res].lane(sub),
                mode_f: v4[d.mode].lane(sub),
                circuit_f: v4[d.circuit].lane(sub),
                warmth_f: v4[d.warmth].lane(sub),
            },
            need_aux,
        );
        v4[d.dst_out] = F64x4::zero().with_lane(sub, out);
        if need_aux {
            v4[d.dst_high] = F64x4::zero().with_lane(sub, hi);
            v4[d.dst_band] = F64x4::zero().with_lane(sub, bp);
            v4[d.dst_notch] = F64x4::zero().with_lane(sub, nt);
        }
        return;
    }
    let xs = v4[d.x].to_array();
    let cs = v4[d.cut].to_array();
    let rs = v4[d.res].to_array();
    let ms = v4[d.mode].to_array();
    let cir = v4[d.circuit].to_array();
    let ws = v4[d.warmth].to_array();
    let mut o_out = [0.0; 4];
    let mut o_hi = [0.0; 4];
    let mut o_bp = [0.0; 4];
    let mut o_nt = [0.0; 4];
    for sub in 0..4 {
        if (active_mask >> sub) & 1 == 0 {
            continue;
        }
        let off = base + sub * filters::SVF_ZDF_STRIDE;
        let (out, hi, bp, nt) = filters::eval_svf_zdf_lane(
            &mut states[d.slot].data[off..off + filters::SVF_ZDF_STRIDE],
            sr,
            filters::SvfZdfInputs {
                x: xs[sub],
                cut_hz: cs[sub],
                res_raw: rs[sub],
                mode_f: ms[sub],
                circuit_f: cir[sub],
                warmth_f: ws[sub],
            },
            need_aux,
        );
        o_out[sub] = out;
        o_hi[sub] = hi;
        o_bp[sub] = bp;
        o_nt[sub] = nt;
    }
    v4[d.dst_out] = F64x4::from_array(o_out);
    if need_aux {
        v4[d.dst_high] = F64x4::from_array(o_hi);
        v4[d.dst_band] = F64x4::from_array(o_bp);
        v4[d.dst_notch] = F64x4::from_array(o_nt);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_poly_fdn8(
    d: Fdn8Op,
    group: usize,
    active_mask: u8,
    v4: &mut [F64x4],
    states: &mut [StateSlot],
    sr: f64,
    layout: &delays::Fdn8Layout,
) {
    let per_lane = states[d.slot].group_stride / 4;
    let base = group * states[d.slot].group_stride;
    if active_mask.count_ones() == 1 {
        let sub = active_mask.trailing_zeros() as usize;
        let off = base + sub * per_lane;
        let (wl, wr) = delays::step_fdn8_lane(
            &mut states[d.slot].data[off..off + per_lane],
            sr,
            layout,
            v4[d.in_l].lane(sub),
            v4[d.in_r].lane(sub),
            v4[d.pre_ms].lane(sub),
            v4[d.decay_s].lane(sub),
            v4[d.damp_alpha].lane(sub),
            v4[d.width].lane(sub),
        );
        v4[d.out_l] = F64x4::zero().with_lane(sub, wl);
        v4[d.out_r] = F64x4::zero().with_lane(sub, wr);
        return;
    }
    let ls = v4[d.in_l].to_array();
    let rs = v4[d.in_r].to_array();
    let ps = v4[d.pre_ms].to_array();
    let ds = v4[d.decay_s].to_array();
    let as_arr = v4[d.damp_alpha].to_array();
    let ws = v4[d.width].to_array();
    let mut ol = [0.0; 4];
    let mut or_arr = [0.0; 4];
    for sub in 0..4 {
        if (active_mask >> sub) & 1 == 0 {
            continue;
        }
        let off = base + sub * per_lane;
        let (wl, wr) = delays::step_fdn8_lane(
            &mut states[d.slot].data[off..off + per_lane],
            sr,
            layout,
            ls[sub],
            rs[sub],
            ps[sub],
            ds[sub],
            as_arr[sub],
            ws[sub],
        );
        ol[sub] = wl;
        or_arr[sub] = wr;
    }
    v4[d.out_l] = F64x4::from_array(ol);
    v4[d.out_r] = F64x4::from_array(or_arr);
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

fn run_poly_coupled_net(
    d: CoupledNetOp,
    group: usize,
    active_mask: u8,
    v4: &mut [F64x4],
    states: &mut [StateSlot],
    sr: f64,
) {
    let group_stride = states[d.state_slot].group_stride;
    let base = group * group_stride;
    let (st_data, cfg, ex_slice) =
        split_mut_and_two_refs(states, d.state_slot, d.cfg_slot, d.excite_slot);
    let hzs = v4[d.base_hz].to_array();
    let scs = v4[d.scatter].to_array();
    let pls = v4[d.pull].to_array();
    let cps = v4[d.couple].to_array();
    let dss = v4[d.disturb].to_array();
    let ins = v4[d.inject].to_array();
    let mut o_sum = [0.0; 4];
    let mut o_tap = [0.0; 4];
    let mut o_east = [0.0; 4];
    let mut o_west = [0.0; 4];
    let mut o_ord = [0.0; 4];
    for sub in 0..4 {
        if (active_mask >> sub) & 1 == 0 {
            continue;
        }
        let off = base + sub * 100;
        let lane_slot = (group * 4 + sub) / d.unison.max(1);
        let (s, t, e, w, ord) = modal::step_coupled_net_lane(
            &mut st_data[off..off + 100],
            cfg,
            ex_slice,
            lane_slot,
            sr,
            modal::CoupledNetInputs {
                base_hz: hzs[sub],
                scatter: scs[sub],
                pull: pls[sub],
                couple: cps[sub],
                disturb: dss[sub],
                inject: ins[sub],
            },
        );
        o_sum[sub] = s;
        o_tap[sub] = t;
        o_east[sub] = e;
        o_west[sub] = w;
        o_ord[sub] = ord;
    }
    v4[d.dst_sum] = F64x4::from_array(o_sum);
    v4[d.dst_tap] = F64x4::from_array(o_tap);
    v4[d.dst_east] = F64x4::from_array(o_east);
    v4[d.dst_west] = F64x4::from_array(o_west);
    v4[d.dst_order] = F64x4::from_array(o_ord);
}

fn run_poly_sample_play(
    d: SamplePlayOp,
    group: usize,
    active_mask: u8,
    v4: &mut [F64x4],
    states: &mut [StateSlot],
    ctx: &SolverExecCtx<'_>,
) {
    let mut rr_val = states[d.rr_slot].data[0];
    let base = group * states[d.state_slot].group_stride;
    let (st_data, cfg) = split_two_mut(states, d.state_slot, d.cfg_slot);
    let mut ol = [0.0; 4];
    let mut or_arr = [0.0; 4];
    let mut op = [0.0; 4];
    let mut oe = [0.0; 4];
    for sub in 0..4 {
        if (active_mask >> sub) & 1 == 0 {
            continue;
        }
        let lane = group * 4 + sub;
        if lane >= ctx.active_lanes {
            break;
        }
        let is_primary = lane.is_multiple_of(d.unison.max(1));
        let inp = SamplePlayInputs {
            trig: v4[d.trig].lane(sub),
            gate: v4[d.gate].lane(sub),
            attack: v4[d.attack].lane(sub),
            pitch: v4[d.pitch].lane(sub),
            vel: v4[d.vel].lane(sub),
            start_cv: v4[d.start_cv].lane(sub),
            rate_cv: v4[d.rate_cv].lane(sub),
            select_cv: v4[d.select_cv].lane(sub),
            sample_lock_slab: v4[d.lock_slab].lane(sub),
            p_start: v4[d.params[0]].lane(sub),
            p_end: v4[d.params[1]].lane(sub),
            p_root: v4[d.params[2]].lane(sub),
            p_fine: v4[d.params[3]].lane(sub),
            p_attack: v4[d.params[4]].lane(sub),
            p_release: v4[d.params[5]].lane(sub),
            p_gain: v4[d.params[6]].lane(sub),
            p_pan: v4[d.params[7]].lane(sub),
            p_mode: v4[d.params[8]].lane(sub),
            p_reverse: v4[d.params[9]].lane(sub),
            p_tracking: v4[d.params[10]].lane(sub),
            p_dynamics: v4[d.params[11]].lane(sub),
            p_blend: v4[d.params[12]].lane(sub),
            p_crossfade: v4[d.params[13]].lane(sub),
            p_damper: v4[d.params[14]].lane(sub),
        };
        let off = base + sub * SAMPLER_STATE_STRIDE;
        let (l, r, pos, end) = sampler::step_sample_play_lane(
            &mut st_data[off..off + SAMPLER_STATE_STRIDE],
            cfg,
            &mut rr_val,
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
    states[d.rr_slot].data[0] = rr_val;
    v4[d.dst_l] = F64x4::from_array(ol);
    v4[d.dst_r] = F64x4::from_array(or_arr);
    v4[d.dst_pos] = F64x4::from_array(op);
    v4[d.dst_end] = F64x4::from_array(oe);
}

fn run_poly_shift_lfsr(
    d: ShiftLfsrOp,
    group: usize,
    active_mask: u8,
    v4: &mut [F64x4],
    states: &mut [StateSlot],
    sr: f64,
) {
    let base = group * states[d.slot].group_stride;
    let mut o0 = [0.0; 4];
    let mut o1 = [0.0; 4];
    let mut o2 = [0.0; 4];
    let mut o3 = [0.0; 4];
    for sub in 0..4 {
        if (active_mask >> sub) & 1 == 0 {
            continue;
        }
        let off = base + sub * 8;
        let (a, b, c, w) = modal::step_shift_lfsr_lane(
            &mut states[d.slot].data[off..off + 8],
            d.mode,
            sr,
            v4[d.clk].lane(sub),
            v4[d.rst].lane(sub),
            d.ext_clk,
            v4[d.rate_or_toggle].lane(sub),
            v4[d.len_reg].lane(sub),
            v4[d.change_or_prob].lane(sub),
            v4[d.seed_reg].lane(sub),
        );
        o0[sub] = a;
        o1[sub] = b;
        o2[sub] = c;
        o3[sub] = w;
    }
    v4[d.dst0] = F64x4::from_array(o0);
    v4[d.dst1] = F64x4::from_array(o1);
    v4[d.dst2] = F64x4::from_array(o2);
    v4[d.dst3] = F64x4::from_array(o3);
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
        SolverOp::TableLerpS1 {
            table_slot,
            offset,
            len,
            pos,
            dst,
        } => {
            s1[dst] = delays::table_lerp(&states[table_slot].data[offset..offset + len], s1[pos]);
        }
        SolverOp::PiecewiseCurveS1 {
            table_slot,
            count,
            x,
            dst,
        } => {
            s1[dst] = delays::piecewise_curve(&states[table_slot].data[..count * 3], count, s1[x]);
        }
        SolverOp::DelayReadS1 {
            slot,
            cap,
            lag,
            interp,
            dst,
        } => {
            s1[dst] = delays::delay_read(&states[slot].data[..=cap], cap, s1[lag], interp);
        }
        SolverOp::DelayWriteS1 { slot, cap, src } => {
            delays::delay_write(&mut states[slot].data[..=cap], cap, s1[src]);
        }
        SolverOp::BiquadS1(idx) => {
            let d = ctx.arena.biquads[idx];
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
        SolverOp::Allpass1ChainS1 {
            slot,
            offset,
            stages,
            x,
            k,
            dst,
        } => {
            s1[dst] = filters::allpass1_chain_s1(
                &mut states[slot].data[offset..offset + stages],
                stages,
                s1[x],
                s1[k],
            );
        }
        SolverOp::Allpass2ChainS1 {
            slot,
            offset,
            branch,
            x,
            dst,
        } => {
            let coeffs = if branch == 0 { &HILB_A } else { &HILB_B };
            s1[dst] = filters::allpass2_chain_s1(
                &mut states[slot].data[offset..offset + 16],
                s1[x],
                coeffs,
            );
        }
        SolverOp::SvfZdfS1(idx) => {
            let d = ctx.arena.svf_zdfs[idx];
            let need_aux = d.aux_used || ctx.need_all_outputs;
            let (out, hi, bp, nt) = filters::eval_svf_zdf_lane(
                &mut states[d.slot].data[d.offset..d.offset + filters::SVF_ZDF_STRIDE],
                ctx.sr,
                filters::SvfZdfInputs {
                    x: s1[d.x],
                    cut_hz: s1[d.cut],
                    res_raw: s1[d.res],
                    mode_f: s1[d.mode],
                    circuit_f: s1[d.circuit],
                    warmth_f: s1[d.warmth],
                },
                need_aux,
            );
            s1[d.dst_out] = out;
            if need_aux {
                s1[d.dst_high] = hi;
                s1[d.dst_band] = bp;
                s1[d.dst_notch] = nt;
            }
        }
        SolverOp::ModalBankS1 {
            slot,
            modes,
            drive,
            power_limit,
            dst_im,
            dst_re,
        } => {
            let (im, re) = modal::step_modal_bank_lane(
                &mut states[slot].data[..modes * 6],
                modes,
                s1[drive],
                power_limit,
            );
            s1[dst_im] = im;
            s1[dst_re] = re;
        }
        SolverOp::HarmonicBankS1 {
            slot,
            max_partials,
            count,
            sync,
            dst,
        } => {
            s1[dst] = modal::step_harmonic_bank_lane(
                &mut states[slot].data[..max_partials * 3 + 1],
                max_partials,
                s1[count],
                s1[sync],
            );
        }
        SolverOp::CoupledNetS1(idx) => {
            run_shared_coupled_net(ctx.arena.coupled_nets[idx], s1, states, ctx.sr)
        }
        SolverOp::Fdn8S1(idx) => {
            let d = ctx.arena.fdn8s[idx];
            let (wl, wr) = delays::step_fdn8_lane(
                &mut states[d.slot].data,
                ctx.sr,
                ctx.fdn8_layout,
                s1[d.in_l],
                s1[d.in_r],
                s1[d.pre_ms],
                s1[d.decay_s],
                s1[d.damp_alpha],
                s1[d.width],
            );
            s1[d.out_l] = wl;
            s1[d.out_r] = wr;
        }
        SolverOp::FftConvolverS1 {
            conv_idx,
            slab_reg,
            in_l,
            in_r,
            dst_l,
            dst_r,
        } => {
            let slab_id = crate::math::round_js_s(s1[slab_reg]) as u32;
            let sgen = ctx.slab_gens.get(&slab_id).copied().unwrap_or(0);
            let slab = ctx.slabs.get(&slab_id);
            let conv = &mut ctx.convolvers[conv_idx];
            conv.sync_slab(slab_id, sgen, slab);
            let (wl, wr) = conv.step(s1[in_l], s1[in_r]);
            s1[dst_l] = wl;
            s1[dst_r] = wr;
        }
        SolverOp::SamplePlayS1(idx) => {
            run_shared_sample_play(ctx.arena.sample_plays[idx], s1, states, ctx)
        }
        SolverOp::FramePushS1 { slot, src, dst } => {
            s1[dst] = modal::step_frame_push_s1(&mut states[slot].data, s1[src]);
        }
        SolverOp::HannDft32S1 {
            frame_slot,
            spec_slot,
            dst,
        } => {
            let (spec, frame) = split_two_mut(states, spec_slot, frame_slot);
            s1[dst] = modal::step_hann_dft32_s1(frame, spec);
        }
        SolverOp::ShiftLfsrS1(idx) => {
            let d = ctx.arena.shift_lfsrs[idx];
            let (a, b, c, w) = modal::step_shift_lfsr_lane(
                &mut states[d.slot].data[..8],
                d.mode,
                ctx.sr,
                s1[d.clk],
                s1[d.rst],
                d.ext_clk,
                s1[d.rate_or_toggle],
                s1[d.len_reg],
                s1[d.change_or_prob],
                s1[d.seed_reg],
            );
            s1[d.dst0] = a;
            s1[d.dst1] = b;
            s1[d.dst2] = c;
            s1[d.dst3] = w;
        }
        _ => run_shared_routing_solver(sop, num_v4, all_v4, s1, states, ctx),
    }
}

fn run_shared_coupled_net(d: CoupledNetOp, s1: &mut [f64], states: &mut [StateSlot], sr: f64) {
    let (st_data, cfg, ex_slice) =
        split_mut_and_two_refs(states, d.state_slot, d.cfg_slot, d.excite_slot);
    let (sum, tap, east, west, ord) = modal::step_coupled_net_lane(
        &mut st_data[..100],
        cfg,
        ex_slice,
        0,
        sr,
        modal::CoupledNetInputs {
            base_hz: s1[d.base_hz],
            scatter: s1[d.scatter],
            pull: s1[d.pull],
            couple: s1[d.couple],
            disturb: s1[d.disturb],
            inject: s1[d.inject],
        },
    );
    s1[d.dst_sum] = sum;
    s1[d.dst_tap] = tap;
    s1[d.dst_east] = east;
    s1[d.dst_west] = west;
    s1[d.dst_order] = ord;
}

fn run_shared_sample_play(
    d: SamplePlayOp,
    s1: &mut [f64],
    states: &mut [StateSlot],
    ctx: &SolverExecCtx<'_>,
) {
    let mut rr_val = states[d.rr_slot].data[0];
    let (st_data, cfg) = split_two_mut(states, d.state_slot, d.cfg_slot);
    let inp = SamplePlayInputs {
        trig: s1[d.trig],
        gate: s1[d.gate],
        attack: s1[d.attack],
        pitch: s1[d.pitch],
        vel: s1[d.vel],
        start_cv: s1[d.start_cv],
        rate_cv: s1[d.rate_cv],
        select_cv: s1[d.select_cv],
        sample_lock_slab: s1[d.lock_slab],
        p_start: s1[d.params[0]],
        p_end: s1[d.params[1]],
        p_root: s1[d.params[2]],
        p_fine: s1[d.params[3]],
        p_attack: s1[d.params[4]],
        p_release: s1[d.params[5]],
        p_gain: s1[d.params[6]],
        p_pan: s1[d.params[7]],
        p_mode: s1[d.params[8]],
        p_reverse: s1[d.params[9]],
        p_tracking: s1[d.params[10]],
        p_dynamics: s1[d.params[11]],
        p_blend: s1[d.params[12]],
        p_crossfade: s1[d.params[13]],
        p_damper: s1[d.params[14]],
    };
    let (l, r, pos, end) = sampler::step_sample_play_lane(
        &mut st_data[..SAMPLER_STATE_STRIDE],
        cfg,
        &mut rr_val,
        ctx.slabs,
        ctx.sr,
        true,
        &inp,
    );
    states[d.rr_slot].data[0] = rr_val;
    s1[d.dst_l] = l;
    s1[d.dst_r] = r;
    s1[d.dst_pos] = pos;
    s1[d.dst_end] = end;
}

fn run_shared_routing_solver(
    sop: SolverOp,
    num_v4: usize,
    all_v4: &[F64x4],
    s1: &mut [f64],
    states: &mut [StateSlot],
    ctx: &SolverExecCtx<'_>,
) {
    match sop {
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
        _ => {}
    }
}
