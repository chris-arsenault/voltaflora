//! Domain-agnostic multi-group (`1..=32` voice) SIMD expression, modulation, state-pool, and block VM.

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use crate::math;
use crate::opcodes::*;
use crate::simd::{F64x4, Mask4, U64x4, xorshift64_bipolar, xorshift64_bipolar_s};
use crate::solvers::convolver::StereoConvolverInstance;
use crate::solvers::{
    SolverArena, SolverExecCtx, SolverOp, decode_solver_op, run_poly_solver, run_shared_solver,
};

#[derive(Clone, Copy, Debug)]
pub struct ParamSpec {
    pub taper: u8,
    pub round_int: bool,
    pub is_v4: bool,
    pub min: f64,
    pub max: f64,
    pub out_reg: usize,
}

#[derive(Clone, Debug)]
pub struct ModRoute {
    pub mod_idx: usize,
    pub src_is_v4: bool,
    pub src_reg: usize,
    pub has_side: bool,
    pub side_is_v4: bool,
    pub side_pitched: bool,
    pub side_reg: usize,
    pub src_kind: u8,
    pub polarity: u8,
    pub curve: f64,
    pub alpha: f64,
    pub param_a: f64,
    pub param_b: f64,
}

#[derive(Clone, Debug)]
pub struct ModulatedParam {
    pub param_idx: usize,
    pub routes: Vec<ModRoute>,
}

#[derive(Clone, Copy, Debug)]
pub enum UnaryKind {
    Move,
    Neg,
    Abs,
    Sqrt,
    Floor,
    Round,
    SinTurns,
    CosTurns,
    SinRad,
    CosRad,
    TanHalfPi,
    TanRad,
    Atan,
    Tanh,
    Exp2,
    Exp,
    Log2,
    Ln,
    Log10,
}

#[derive(Clone, Copy, Debug)]
pub enum BinaryKind {
    Add,
    Sub,
    Mul,
    Div,
    Min,
    Max,
    Pow,
    RemEuclid,
}

#[derive(Clone, Copy, Debug)]
pub enum TernaryKind {
    Fma,
    Clamp,
    Lerp,
}

#[derive(Clone, Copy, Debug)]
pub enum CmpKind {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

#[derive(Clone, Copy, Debug)]
pub enum DecodedOp {
    ConstV4 {
        dst: usize,
        val: f64,
    },
    ConstS1 {
        dst: usize,
        val: f64,
    },
    JumpIfLeS1 {
        lhs: usize,
        rhs: usize,
        skip: usize,
    },
    Jump {
        skip: usize,
    },
    SplatS1ToV4 {
        src: usize,
        dst: usize,
    },
    ExtractLaneToS1 {
        src: usize,
        lane: usize,
        dst: usize,
    },
    ReduceV4ToS1 {
        src: usize,
        method: u32,
        dst: usize,
    },
    WriteLaneFromS1 {
        src: usize,
        lane: usize,
        dst: usize,
    },
    VoiceIndexV4 {
        dst: usize,
    },
    StateReadV4 {
        slot: usize,
        offset: usize,
        dst: usize,
    },
    StateWriteV4 {
        slot: usize,
        offset: usize,
        src: usize,
    },
    StateReadS1 {
        slot: usize,
        offset: usize,
        dst: usize,
    },
    StateWriteS1 {
        slot: usize,
        offset: usize,
        src: usize,
    },
    NoiseBipolarV4 {
        slot: usize,
        offset: usize,
        dst: usize,
    },
    NoiseBipolarS1 {
        slot: usize,
        offset: usize,
        dst: usize,
    },
    StateIndexReadV4 {
        slot: usize,
        base: usize,
        max_len: usize,
        idx: usize,
        dst: usize,
    },
    StateIndexReadS1 {
        slot: usize,
        base: usize,
        max_len: usize,
        idx: usize,
        dst: usize,
    },
    StateIndexWriteS1 {
        slot: usize,
        base: usize,
        max_len: usize,
        idx: usize,
        src: usize,
    },
    UnaryV4 {
        kind: UnaryKind,
        src: usize,
        dst: usize,
    },
    UnaryS1 {
        kind: UnaryKind,
        src: usize,
        dst: usize,
    },
    BinaryV4 {
        kind: BinaryKind,
        lhs: usize,
        rhs: usize,
        dst: usize,
    },
    BinaryS1 {
        kind: BinaryKind,
        lhs: usize,
        rhs: usize,
        dst: usize,
    },
    TernaryV4 {
        kind: TernaryKind,
        a: usize,
        b: usize,
        c: usize,
        dst: usize,
    },
    TernaryS1 {
        kind: TernaryKind,
        a: usize,
        b: usize,
        c: usize,
        dst: usize,
    },
    SelectV4 {
        cmp: CmpKind,
        lhs: usize,
        rhs: usize,
        t: usize,
        f: usize,
        dst: usize,
    },
    SelectS1 {
        cmp: CmpKind,
        lhs: usize,
        rhs: usize,
        t: usize,
        f: usize,
        dst: usize,
    },
    Solver(SolverOp),
}

#[derive(Clone, Debug)]
pub struct Segment {
    pub tick16: bool,
    pub poly: bool,
    pub unified: bool,
    pub guard_s1: Vec<usize>,
    pub guard_v4: Vec<usize>,
    pub prev_s1: Vec<u64>,
    pub prev_v4: Vec<u64>,
    pub initialized: bool,
    pub ops: Vec<DecodedOp>,
}

#[derive(Clone, Debug)]
pub struct StateSlot {
    pub is_poly: bool,
    pub group_stride: usize,
    pub data: Vec<f64>,
}

#[derive(Clone, Debug)]
pub struct SampleSlab {
    pub channels: u32,
    pub sample_rate: f64,
    pub frames: usize,
    pub data: Vec<f32>,
}

#[derive(Default)]
pub struct GlobalSlabStore {
    pub slabs: BTreeMap<u32, SampleSlab>,
    pub slab_gens: BTreeMap<u32, u32>,
    pub gen_counter: u32,
}

impl GlobalSlabStore {
    pub const fn new() -> Self {
        Self {
            slabs: BTreeMap::new(),
            slab_gens: BTreeMap::new(),
            gen_counter: 0,
        }
    }

    pub fn alloc_slab(
        &mut self,
        slab_id: u32,
        channels: u32,
        sample_rate: f64,
        frames: usize,
    ) -> *mut f32 {
        let ch = channels.clamp(1, 2) as usize;
        let total = frames.saturating_mul(ch);
        let mut data = vec![0.0_f32; total];
        let ptr = data.as_mut_ptr();
        self.gen_counter = self.gen_counter.wrapping_add(1).max(1);
        self.slab_gens.insert(slab_id, self.gen_counter);
        self.slabs.insert(
            slab_id,
            SampleSlab {
                channels: ch as u32,
                sample_rate: sample_rate.max(1.0),
                frames,
                data,
            },
        );
        ptr
    }

    pub fn free_slab(&mut self, slab_id: u32) {
        self.slabs.remove(&slab_id);
        self.slab_gens.remove(&slab_id);
    }
}

#[cfg(target_arch = "wasm32")]
mod slab_sync {
    use super::GlobalSlabStore;
    use core::cell::UnsafeCell;

    struct SingleThreadSlabs(UnsafeCell<GlobalSlabStore>);
    unsafe impl Sync for SingleThreadSlabs {}

    static SLABS: SingleThreadSlabs = SingleThreadSlabs(UnsafeCell::new(GlobalSlabStore::new()));

    #[inline(always)]
    pub fn with_slabs_read<R>(f: impl FnOnce(&GlobalSlabStore) -> R) -> R {
        f(unsafe { &*SLABS.0.get() })
    }

    #[inline(always)]
    pub fn with_slabs_write<R>(f: impl FnOnce(&mut GlobalSlabStore) -> R) -> R {
        f(unsafe { &mut *SLABS.0.get() })
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod slab_sync {
    use super::GlobalSlabStore;
    use std::sync::RwLock;

    static SLABS: RwLock<GlobalSlabStore> = RwLock::new(GlobalSlabStore::new());

    #[inline(always)]
    pub fn with_slabs_read<R>(f: impl FnOnce(&GlobalSlabStore) -> R) -> R {
        let guard = SLABS.read().unwrap_or_else(|e| e.into_inner());
        f(&guard)
    }

    #[inline(always)]
    pub fn with_slabs_write<R>(f: impl FnOnce(&mut GlobalSlabStore) -> R) -> R {
        let mut guard = SLABS.write().unwrap_or_else(|e| e.into_inner());
        f(&mut guard)
    }
}

pub use slab_sync::{with_slabs_read, with_slabs_write};

/// Target descriptor for per-frame external input streaming (`kind`: `0=S1 reg`, `1=V4 reg+lane`, `2=shared state+offset`, `3=param baseline`).
#[derive(Clone, Copy, Debug)]
pub struct ExtStreamTarget {
    pub kind: u8,
    pub target: usize,
    pub sub: usize,
}

pub struct KernelInstance {
    pub sample_rate: f64,
    pub active_lanes: usize,
    pub num_groups: usize,
    pub num_v4_per_group: usize,
    pub monitor_lane: usize,
    pub lane_idle_mask: u32,
    pub param_dirty: bool,
    pub frame_counter: u64,
    pub base_params: Vec<f64>,
    pub lane_baselines: Vec<f64>,
    pub use_lane_baseline: Vec<u8>,
    pub effective_params: Vec<f64>,
    pub effective_lanes: Vec<f64>,
    pub actual_params: Vec<f64>,
    pub param_specs: Vec<ParamSpec>,
    pub static_params: Vec<usize>,
    pub modulated_params: Vec<ModulatedParam>,
    pub mod_depths: Vec<f64>,
    pub mod_activity: Vec<f64>,
    pub mod_smooth: Vec<F64x4>,
    pub regs_v4: Vec<F64x4>,
    pub regs_s1: Vec<f64>,
    pub init_consts_s1: Vec<(usize, f64)>,
    pub init_consts_v4: Vec<(usize, f64)>,
    pub state_slots: Vec<StateSlot>,
    pub state_keys: Vec<u64>,
    pub state_pool: BTreeMap<u64, Vec<f64>>,
    pub convolvers: Vec<StereoConvolverInstance>,
    pub convolver_keys: Vec<u64>,
    pub convolver_pool: BTreeMap<u64, StereoConvolverInstance>,
    pub fdn8_layout: crate::solvers::delays::Fdn8Layout,
    pub solver_arena: SolverArena,
    pub segments: Vec<Segment>,
    pub block_plan: Option<crate::opt::BlockPlan>,
    pub lane_base_blk: Vec<[f64; crate::opt::BLK]>,
    pub s1_blk: Vec<[f64; crate::opt::BLK]>,
    pub v4_blk: Vec<[f64; crate::opt::BLK]>,
    pub s1_uni: Vec<u8>,
    pub v4_uni: Vec<u8>,
    pub rec_loc: [f64; crate::fast_rec::MAX_REC_LOCALS],
    pub rec_seeds: [u64; crate::fast_rec::MAX_REC_SEEDS],
    pub ext_targets: Vec<ExtStreamTarget>,
    pub ext_target_words: Vec<u32>,
    pub ext_kind2_cols: Vec<(usize, usize, usize)>,
    pub ext_kind2_slots: Vec<bool>,
    pub ext_stream: Vec<f64>,
    pub ext_frames: usize,
    pub watch_targets: Vec<ExtStreamTarget>,
    pub watch_target_words: Vec<u32>,
    pub watch_stream: Vec<f64>,
    pub end_sync_configured: bool,
    pub end_sync_words: Vec<u32>,
    pub end_sync_s1: Vec<usize>,
    pub end_sync_v4: Vec<usize>,
    pub out_l_reg: Option<usize>,
    pub out_r_reg: Option<usize>,
    pub out_l: Vec<f32>,
    pub out_r: Vec<f32>,
    pub out_l_f64: Vec<f64>,
    pub out_r_f64: Vec<f64>,
    pub upload_words: Vec<u32>,
    pub upload_consts: Vec<f64>,
}

impl ParamSpec {
    #[inline(always)]
    pub fn scale_s1(self, norm_clamped: f64) -> f64 {
        let y = match self.taper as u32 {
            TAPER_SEND_GAIN => norm_clamped * norm_clamped * norm_clamped,
            TAPER_FADER => {
                let x2 = norm_clamped * norm_clamped;
                self.max * x2 * x2
            }
            TAPER_LOG => {
                let ratio = (self.max / self.min.max(1e-30)).max(1e-30);
                self.min * math::pow_s(ratio, norm_clamped)
            }
            _ => self.min + norm_clamped * (self.max - self.min),
        };
        if self.round_int {
            math::round_js_s(y)
        } else {
            y
        }
    }

    #[inline(always)]
    pub fn scale_v4(self, norm_clamped: F64x4) -> F64x4 {
        let y = match self.taper as u32 {
            TAPER_SEND_GAIN => norm_clamped * norm_clamped * norm_clamped,
            TAPER_FADER => {
                let x2 = norm_clamped * norm_clamped;
                F64x4::splat(self.max) * x2 * x2
            }
            TAPER_LOG => {
                let ratio = (self.max / self.min.max(1e-30)).max(1e-30);
                F64x4::splat(self.min) * math::pow_v4(F64x4::splat(ratio), norm_clamped)
            }
            _ => F64x4::splat(self.min) + norm_clamped * F64x4::splat(self.max - self.min),
        };
        if self.round_int { y.round_js() } else { y }
    }
}

fn decode_unary(code: u32) -> Option<UnaryKind> {
    Some(match code {
        UNARY_MOVE => UnaryKind::Move,
        UNARY_NEG => UnaryKind::Neg,
        UNARY_ABS => UnaryKind::Abs,
        UNARY_SQRT => UnaryKind::Sqrt,
        UNARY_FLOOR => UnaryKind::Floor,
        UNARY_ROUND => UnaryKind::Round,
        UNARY_SIN_TURNS => UnaryKind::SinTurns,
        UNARY_COS_TURNS => UnaryKind::CosTurns,
        UNARY_SIN_RAD => UnaryKind::SinRad,
        UNARY_COS_RAD => UnaryKind::CosRad,
        UNARY_TAN_HALF_PI => UnaryKind::TanHalfPi,
        UNARY_TAN_RAD => UnaryKind::TanRad,
        UNARY_ATAN => UnaryKind::Atan,
        UNARY_TANH => UnaryKind::Tanh,
        UNARY_EXP2 => UnaryKind::Exp2,
        UNARY_EXP => UnaryKind::Exp,
        UNARY_LOG2 => UnaryKind::Log2,
        UNARY_LN => UnaryKind::Ln,
        UNARY_LOG10 => UnaryKind::Log10,
        _ => return None,
    })
}

fn decode_binary(code: u32) -> Option<BinaryKind> {
    Some(match code {
        BINARY_ADD => BinaryKind::Add,
        BINARY_SUB => BinaryKind::Sub,
        BINARY_MUL => BinaryKind::Mul,
        BINARY_DIV => BinaryKind::Div,
        BINARY_MIN => BinaryKind::Min,
        BINARY_MAX => BinaryKind::Max,
        BINARY_POW => BinaryKind::Pow,
        BINARY_REM_EUCLID => BinaryKind::RemEuclid,
        _ => return None,
    })
}

fn decode_ternary(code: u32) -> Option<TernaryKind> {
    Some(match code {
        TERNARY_FMA => TernaryKind::Fma,
        TERNARY_CLAMP => TernaryKind::Clamp,
        TERNARY_LERP => TernaryKind::Lerp,
        _ => return None,
    })
}

fn decode_cmp(code: u32) -> Option<CmpKind> {
    Some(match code {
        CMP_EQ => CmpKind::Eq,
        CMP_NE => CmpKind::Ne,
        CMP_LT => CmpKind::Lt,
        CMP_LE => CmpKind::Le,
        CMP_GT => CmpKind::Gt,
        CMP_GE => CmpKind::Ge,
        _ => return None,
    })
}

#[inline(never)]
fn eval_unary_v4_transcendental(kind: UnaryKind, v: F64x4) -> F64x4 {
    match kind {
        UnaryKind::SinTurns => math::sin_turns_v4(v),
        UnaryKind::CosTurns => math::cos_turns_v4(v),
        UnaryKind::SinRad => math::sin_rad_v4(v),
        UnaryKind::CosRad => math::cos_rad_v4(v),
        UnaryKind::TanHalfPi => math::tan_half_pi_v4(v),
        UnaryKind::TanRad => math::tan_rad_v4(v),
        UnaryKind::Atan => math::atan_v4(v),
        UnaryKind::Tanh => math::tanh_v4(v),
        UnaryKind::Exp2 => math::exp2_v4(v),
        UnaryKind::Exp => math::exp_v4(v),
        UnaryKind::Log2 => math::log2_v4(v),
        UnaryKind::Ln => math::ln_v4(v),
        UnaryKind::Log10 => math::log10_v4(v),
        _ => v,
    }
}

#[inline(always)]
pub(crate) fn eval_unary_v4(kind: UnaryKind, v: F64x4) -> F64x4 {
    match kind {
        UnaryKind::Move => v,
        UnaryKind::Neg => -v,
        UnaryKind::Abs => v.abs(),
        UnaryKind::Sqrt => v.max(F64x4::zero()).sqrt(),
        UnaryKind::Floor => v.floor(),
        UnaryKind::Round => v.round_js(),
        other => eval_unary_v4_transcendental(other, v),
    }
}

#[inline(never)]
fn eval_unary_s1_transcendental(kind: UnaryKind, v: f64) -> f64 {
    match kind {
        UnaryKind::SinTurns => math::sin_turns_s(v),
        UnaryKind::CosTurns => math::cos_turns_s(v),
        UnaryKind::SinRad => math::sin_rad_s(v),
        UnaryKind::CosRad => math::cos_rad_s(v),
        UnaryKind::TanHalfPi => math::tan_half_pi_s(v),
        UnaryKind::TanRad => math::tan_rad_s(v),
        UnaryKind::Atan => math::atan_s(v),
        UnaryKind::Tanh => math::tanh_s(v),
        UnaryKind::Exp2 => math::exp2_s(v),
        UnaryKind::Exp => math::exp_s(v),
        UnaryKind::Log2 => math::log2_s(v),
        UnaryKind::Ln => math::ln_s(v),
        UnaryKind::Log10 => math::log10_s(v),
        _ => v,
    }
}

#[inline(always)]
pub(crate) fn eval_unary_s1(kind: UnaryKind, v: f64) -> f64 {
    match kind {
        UnaryKind::Move => v,
        UnaryKind::Neg => -v,
        UnaryKind::Abs => v.abs(),
        UnaryKind::Sqrt => math::sqrt_s(v),
        UnaryKind::Floor => math::floor_s(v),
        UnaryKind::Round => math::round_js_s(v),
        other => eval_unary_s1_transcendental(other, v),
    }
}

#[inline(never)]
fn eval_binary_v4_slow(kind: BinaryKind, a: F64x4, b: F64x4) -> F64x4 {
    match kind {
        BinaryKind::Pow => math::pow_v4(a, b),
        BinaryKind::RemEuclid => a.rem_euclid(b),
        _ => a,
    }
}

#[inline(always)]
pub(crate) fn eval_binary_v4(kind: BinaryKind, a: F64x4, b: F64x4) -> F64x4 {
    match kind {
        BinaryKind::Add => a + b,
        BinaryKind::Sub => a - b,
        BinaryKind::Mul => a * b,
        BinaryKind::Div => {
            let safe_b = F64x4::select(b.eq_mask(F64x4::zero()), F64x4::splat(1e-300), b);
            F64x4::select(b.eq_mask(F64x4::zero()), F64x4::zero(), a / safe_b)
        }
        BinaryKind::Min => a.min(b),
        BinaryKind::Max => a.max(b),
        other => eval_binary_v4_slow(other, a, b),
    }
}

#[inline(never)]
fn eval_binary_s1_slow(kind: BinaryKind, a: f64, b: f64) -> f64 {
    match kind {
        BinaryKind::Pow => math::pow_s(a, b),
        BinaryKind::RemEuclid => math::rem_euclid_s(a, b),
        _ => a,
    }
}

#[inline(always)]
pub(crate) fn eval_binary_s1(kind: BinaryKind, a: f64, b: f64) -> f64 {
    match kind {
        BinaryKind::Add => a + b,
        BinaryKind::Sub => a - b,
        BinaryKind::Mul => a * b,
        BinaryKind::Div => {
            if b == 0.0 {
                0.0
            } else {
                a / b
            }
        }
        BinaryKind::Min => {
            if a < b {
                a
            } else {
                b
            }
        }
        BinaryKind::Max => {
            if a > b {
                a
            } else {
                b
            }
        }
        other => eval_binary_s1_slow(other, a, b),
    }
}

#[inline(always)]
pub(crate) fn eval_ternary_v4(kind: TernaryKind, a: F64x4, b: F64x4, c: F64x4) -> F64x4 {
    match kind {
        TernaryKind::Fma => a.fma(b, c),
        TernaryKind::Clamp => a.clamp(b, c),
        TernaryKind::Lerp => {
            let raw = a + (b - a) * c;
            let at_one = F64x4::select(c.eq_mask(F64x4::one()), b, raw);
            F64x4::select(c.eq_mask(F64x4::zero()), a, at_one)
        }
    }
}

#[inline(always)]
pub(crate) fn eval_ternary_s1(kind: TernaryKind, a: f64, b: f64, c: f64) -> f64 {
    match kind {
        TernaryKind::Fma => a * b + c,
        TernaryKind::Clamp => a.clamp(b, c),
        TernaryKind::Lerp => {
            if c == 0.0 {
                a
            } else if c == 1.0 {
                b
            } else {
                a + (b - a) * c
            }
        }
    }
}

#[inline(always)]
pub(crate) fn eval_select_v4(cmp: CmpKind, lhs: F64x4, rhs: F64x4, t: F64x4, f: F64x4) -> F64x4 {
    let mask = match cmp {
        CmpKind::Eq => lhs.eq_mask(rhs),
        CmpKind::Ne => lhs.ne_mask(rhs),
        CmpKind::Lt => lhs.lt_mask(rhs),
        CmpKind::Le => lhs.le_mask(rhs),
        CmpKind::Gt => lhs.gt_mask(rhs),
        CmpKind::Ge => lhs.ge_mask(rhs),
    };
    F64x4::select(mask, t, f)
}

#[inline(always)]
pub(crate) fn eval_select_s1(cmp: CmpKind, lhs: f64, rhs: f64, t: f64, f: f64) -> f64 {
    let cond = match cmp {
        CmpKind::Eq => lhs == rhs,
        CmpKind::Ne => lhs != rhs,
        CmpKind::Lt => lhs < rhs,
        CmpKind::Le => lhs <= rhs,
        CmpKind::Gt => lhs > rhs,
        CmpKind::Ge => lhs >= rhs,
    };
    if cond { t } else { f }
}

fn reduce_poly_lanes(
    all_v4: &[F64x4],
    num_v4: usize,
    active_lanes: usize,
    reg: usize,
    method: u32,
) -> f64 {
    let n = active_lanes.max(1);
    let mut sum = 0.0_f64;
    let mut sq_sum = 0.0_f64;
    let mut max_v = f64::NEG_INFINITY;
    let mut min_v = f64::INFINITY;
    let mut pos_count = 0_usize;

    for lane in 0..n {
        let g = lane >> 2;
        let sub = lane & 3;
        let val = all_v4[g * num_v4 + reg].lane(sub);
        sum += val;
        sq_sum += val * val;
        if val > max_v {
            max_v = val;
        }
        if val < min_v {
            min_v = val;
        }
        if val > 0.0 {
            pos_count += 1;
        }
    }
    let nf = n as f64;
    match method {
        REDUCE_EQUAL_POWER => sum / math::sqrt_s(nf),
        REDUCE_MEAN => sum / nf,
        REDUCE_MAX => max_v,
        REDUCE_MIN => min_v,
        REDUCE_RMS => math::sqrt_s(sq_sum / nf),
        REDUCE_COUNT_POS => pos_count as f64,
        REDUCE_ANY_POS => {
            if pos_count > 0 {
                1.0
            } else {
                0.0
            }
        }
        REDUCE_ALL_POS => {
            if pos_count == n {
                1.0
            } else {
                0.0
            }
        }
        _ => sum,
    }
}

pub struct WordCursor<'a> {
    pub words: &'a [u32],
    pub pos: usize,
}

impl<'a> WordCursor<'a> {
    pub fn new(words: &'a [u32]) -> Self {
        Self { words, pos: 0 }
    }

    pub fn next_u32(&mut self) -> Option<u32> {
        let v = *self.words.get(self.pos)?;
        self.pos += 1;
        Some(v)
    }

    pub fn next_usize(&mut self) -> Option<usize> {
        Some(self.next_u32()? as usize)
    }
}

pub struct Bounds {
    pub v4: usize,
    pub s1: usize,
    pub consts: usize,
    pub active_lanes: usize,
    pub state_strides: Vec<(bool, usize)>,
}

impl Bounds {
    pub fn check_v4(&self, r: usize) -> Option<usize> {
        (r < self.v4).then_some(r)
    }

    pub fn check_s1(&self, r: usize) -> Option<usize> {
        (r < self.s1).then_some(r)
    }

    pub fn check_const(&self, idx: usize) -> Option<usize> {
        (idx < self.consts).then_some(idx)
    }

    pub fn check_poly_field(&self, slot: usize, field: usize) -> Option<(usize, usize)> {
        let &(is_poly, stride) = self.state_strides.get(slot)?;
        if !is_poly || stride < 4 || !stride.is_multiple_of(4) {
            return None;
        }
        (field < (stride >> 2)).then_some((slot, field))
    }

    pub fn check_state(
        &self,
        slot: usize,
        offset: usize,
        width: usize,
        need_poly: bool,
    ) -> Option<(usize, usize)> {
        let &(is_poly, stride) = self.state_strides.get(slot)?;
        if need_poly != is_poly {
            return None;
        }
        (offset.checked_add(width)? <= stride).then_some((slot, offset))
    }
}

fn decode_transfer_op(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
) -> Option<DecodedOp> {
    match op {
        OP_CONST_V4 => {
            let dst = b.check_v4(cur.next_usize()?)?;
            let cidx = b.check_const(cur.next_usize()?)?;
            Some(DecodedOp::ConstV4 {
                dst,
                val: consts[cidx],
            })
        }
        OP_CONST_S1 => {
            let dst = b.check_s1(cur.next_usize()?)?;
            let cidx = b.check_const(cur.next_usize()?)?;
            Some(DecodedOp::ConstS1 {
                dst,
                val: consts[cidx],
            })
        }
        OP_JUMP_IF_LE_S1 => Some(DecodedOp::JumpIfLeS1 {
            lhs: b.check_s1(cur.next_usize()?)?,
            rhs: b.check_s1(cur.next_usize()?)?,
            skip: cur.next_usize()?,
        }),
        OP_JUMP => Some(DecodedOp::Jump {
            skip: cur.next_usize()?,
        }),
        OP_SPLAT_S1_TO_V4 => Some(DecodedOp::SplatS1ToV4 {
            src: b.check_s1(cur.next_usize()?)?,
            dst: b.check_v4(cur.next_usize()?)?,
        }),
        OP_EXTRACT_LANE_TO_S1 => {
            let src = b.check_v4(cur.next_usize()?)?;
            let lane = cur.next_usize()?;
            if lane >= b.active_lanes.div_ceil(4) * 4 {
                return None;
            }
            Some(DecodedOp::ExtractLaneToS1 {
                src,
                lane,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_REDUCE_V4_TO_S1 => Some(DecodedOp::ReduceV4ToS1 {
            src: b.check_v4(cur.next_usize()?)?,
            method: cur.next_u32()?,
            dst: b.check_s1(cur.next_usize()?)?,
        }),
        OP_WRITE_LANE_FROM_S1 => {
            let src = b.check_s1(cur.next_usize()?)?;
            let lane = cur.next_usize()?;
            if lane >= b.active_lanes.div_ceil(4) * 4 {
                return None;
            }
            Some(DecodedOp::WriteLaneFromS1 {
                src,
                lane,
                dst: b.check_v4(cur.next_usize()?)?,
            })
        }
        OP_VOICE_INDEX_V4 => Some(DecodedOp::VoiceIndexV4 {
            dst: b.check_v4(cur.next_usize()?)?,
        }),
        _ => None,
    }
}

fn decode_indexed_state_op(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<DecodedOp> {
    match op {
        OP_STATE_INDEX_READ_V4 => {
            let slot_in = cur.next_usize()?;
            let base = cur.next_usize()?;
            let max_len = cur.next_usize()?.max(1);
            let (slot, _) = b.check_state(slot_in, base, max_len, false)?;
            Some(DecodedOp::StateIndexReadV4 {
                slot,
                base,
                max_len,
                idx: b.check_v4(cur.next_usize()?)?,
                dst: b.check_v4(cur.next_usize()?)?,
            })
        }
        OP_STATE_INDEX_READ_S1 => {
            let slot_in = cur.next_usize()?;
            let base = cur.next_usize()?;
            let max_len = cur.next_usize()?.max(1);
            let (slot, _) = b.check_state(slot_in, base, max_len, false)?;
            Some(DecodedOp::StateIndexReadS1 {
                slot,
                base,
                max_len,
                idx: b.check_s1(cur.next_usize()?)?,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_STATE_INDEX_WRITE_S1 => {
            let slot_in = cur.next_usize()?;
            let base = cur.next_usize()?;
            let max_len = cur.next_usize()?.max(1);
            let (slot, _) = b.check_state(slot_in, base, max_len, false)?;
            Some(DecodedOp::StateIndexWriteS1 {
                slot,
                base,
                max_len,
                idx: b.check_s1(cur.next_usize()?)?,
                src: b.check_s1(cur.next_usize()?)?,
            })
        }
        _ => None,
    }
}

fn decode_state_op(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<DecodedOp> {
    if let Some(res) = decode_indexed_state_op(op, cur, b) {
        return Some(res);
    }
    match op {
        OP_STATE_READ_V4 => {
            let (slot, offset) = b.check_poly_field(cur.next_usize()?, cur.next_usize()?)?;
            Some(DecodedOp::StateReadV4 {
                slot,
                offset,
                dst: b.check_v4(cur.next_usize()?)?,
            })
        }
        OP_STATE_WRITE_V4 => {
            let (slot, offset) = b.check_poly_field(cur.next_usize()?, cur.next_usize()?)?;
            Some(DecodedOp::StateWriteV4 {
                slot,
                offset,
                src: b.check_v4(cur.next_usize()?)?,
            })
        }
        OP_STATE_READ_S1 => {
            let (slot, offset) = b.check_state(cur.next_usize()?, cur.next_usize()?, 1, false)?;
            Some(DecodedOp::StateReadS1 {
                slot,
                offset,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_STATE_WRITE_S1 => {
            let (slot, offset) = b.check_state(cur.next_usize()?, cur.next_usize()?, 1, false)?;
            Some(DecodedOp::StateWriteS1 {
                slot,
                offset,
                src: b.check_s1(cur.next_usize()?)?,
            })
        }
        OP_NOISE_BIPOLAR_V4 => {
            let (slot, offset) = b.check_state(cur.next_usize()?, cur.next_usize()?, 4, true)?;
            Some(DecodedOp::NoiseBipolarV4 {
                slot,
                offset,
                dst: b.check_v4(cur.next_usize()?)?,
            })
        }
        OP_NOISE_BIPOLAR_S1 => {
            let (slot, offset) = b.check_state(cur.next_usize()?, cur.next_usize()?, 1, false)?;
            Some(DecodedOp::NoiseBipolarS1 {
                slot,
                offset,
                dst: b.check_s1(cur.next_usize()?)?,
            })
        }
        _ => None,
    }
}

fn decode_special_op(
    op: u32,
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
) -> Option<DecodedOp> {
    if op < OP_STATE_READ_V4 {
        decode_transfer_op(op, cur, b, consts)
    } else {
        decode_state_op(op, cur, b)
    }
}

fn decode_v4_op(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<DecodedOp> {
    if (V4_UNARY_BASE..V4_BINARY_BASE).contains(&op) {
        return Some(DecodedOp::UnaryV4 {
            kind: decode_unary(op - V4_UNARY_BASE)?,
            src: b.check_v4(cur.next_usize()?)?,
            dst: b.check_v4(cur.next_usize()?)?,
        });
    }
    if (V4_BINARY_BASE..V4_TERNARY_BASE).contains(&op) {
        return Some(DecodedOp::BinaryV4 {
            kind: decode_binary(op - V4_BINARY_BASE)?,
            lhs: b.check_v4(cur.next_usize()?)?,
            rhs: b.check_v4(cur.next_usize()?)?,
            dst: b.check_v4(cur.next_usize()?)?,
        });
    }
    if (V4_TERNARY_BASE..V4_SELECT_BASE).contains(&op) {
        return Some(DecodedOp::TernaryV4 {
            kind: decode_ternary(op - V4_TERNARY_BASE)?,
            a: b.check_v4(cur.next_usize()?)?,
            b: b.check_v4(cur.next_usize()?)?,
            c: b.check_v4(cur.next_usize()?)?,
            dst: b.check_v4(cur.next_usize()?)?,
        });
    }
    if (V4_SELECT_BASE..S1_UNARY_BASE).contains(&op) {
        return Some(DecodedOp::SelectV4 {
            cmp: decode_cmp(op - V4_SELECT_BASE)?,
            lhs: b.check_v4(cur.next_usize()?)?,
            rhs: b.check_v4(cur.next_usize()?)?,
            t: b.check_v4(cur.next_usize()?)?,
            f: b.check_v4(cur.next_usize()?)?,
            dst: b.check_v4(cur.next_usize()?)?,
        });
    }
    None
}

fn decode_s1_op(op: u32, cur: &mut WordCursor<'_>, b: &Bounds) -> Option<DecodedOp> {
    if (S1_UNARY_BASE..S1_BINARY_BASE).contains(&op) {
        return Some(DecodedOp::UnaryS1 {
            kind: decode_unary(op - S1_UNARY_BASE)?,
            src: b.check_s1(cur.next_usize()?)?,
            dst: b.check_s1(cur.next_usize()?)?,
        });
    }
    if (S1_BINARY_BASE..S1_TERNARY_BASE).contains(&op) {
        return Some(DecodedOp::BinaryS1 {
            kind: decode_binary(op - S1_BINARY_BASE)?,
            lhs: b.check_s1(cur.next_usize()?)?,
            rhs: b.check_s1(cur.next_usize()?)?,
            dst: b.check_s1(cur.next_usize()?)?,
        });
    }
    if (S1_TERNARY_BASE..S1_SELECT_BASE).contains(&op) {
        return Some(DecodedOp::TernaryS1 {
            kind: decode_ternary(op - S1_TERNARY_BASE)?,
            a: b.check_s1(cur.next_usize()?)?,
            b: b.check_s1(cur.next_usize()?)?,
            c: b.check_s1(cur.next_usize()?)?,
            dst: b.check_s1(cur.next_usize()?)?,
        });
    }
    if (S1_SELECT_BASE..SOLVER_OPCODE_BASE).contains(&op) {
        return Some(DecodedOp::SelectS1 {
            cmp: decode_cmp(op - S1_SELECT_BASE)?,
            lhs: b.check_s1(cur.next_usize()?)?,
            rhs: b.check_s1(cur.next_usize()?)?,
            t: b.check_s1(cur.next_usize()?)?,
            f: b.check_s1(cur.next_usize()?)?,
            dst: b.check_s1(cur.next_usize()?)?,
        });
    }
    None
}

fn decode_one_op(
    cur: &mut WordCursor<'_>,
    b: &Bounds,
    consts: &[f64],
    arena: &mut SolverArena,
) -> Option<DecodedOp> {
    let op = cur.next_u32()?;
    if op < V4_UNARY_BASE {
        decode_special_op(op, cur, b, consts)
    } else if op < S1_UNARY_BASE {
        decode_v4_op(op, cur, b)
    } else if op < SOLVER_OPCODE_BASE {
        decode_s1_op(op, cur, b)
    } else {
        Some(DecodedOp::Solver(decode_solver_op(
            op, cur, b, consts, 256, arena,
        )?))
    }
}

#[inline(always)]
fn eval_mod_response_v4(raw: F64x4, r: &ModRoute) -> F64x4 {
    let mut v = match r.src_kind as u32 {
        MOD_SRC_PITCH => ((raw - F64x4::splat(r.param_a)) / F64x4::splat(r.param_b.max(1e-12)))
            .clamp(F64x4::splat(-1.0), F64x4::one()),
        MOD_SRC_VEL_RANGE => ((raw - F64x4::splat(r.param_a)) / F64x4::splat(r.param_b.max(1e-12)))
            .clamp(F64x4::zero(), F64x4::one()),
        MOD_SRC_INTEGER => raw * F64x4::splat(1.0 / 32.0),
        MOD_SRC_HZ => raw * F64x4::splat(1.0 / 20_000.0),
        _ => raw,
    };
    let unipolar_native = matches!(
        r.src_kind as u32,
        MOD_SRC_UNIPOLAR | MOD_SRC_VEL_RANGE | MOD_SRC_INTEGER | MOD_SRC_HZ
    );
    if r.polarity as u32 == POLARITY_BIPOLAR && unipolar_native {
        v = v * F64x4::splat(2.0) - F64x4::one();
    } else if r.polarity as u32 == POLARITY_POSITIVE && !unipolar_native {
        v = (v + F64x4::one()) * F64x4::splat(0.5);
    }
    if (r.curve - 1.0).abs() < 1e-12 {
        v
    } else if (r.curve - 2.0).abs() < 1e-12 {
        let mag = v * v;
        F64x4::select(v.lt_mask(F64x4::zero()), -mag, mag)
    } else {
        let mag = math::pow_v4(v.abs(), F64x4::splat(r.curve));
        F64x4::select(v.lt_mask(F64x4::zero()), -mag, mag)
    }
}

#[inline(always)]
pub(crate) fn eval_mod_response_s1(raw: f64, r: &ModRoute) -> f64 {
    let mut v = match r.src_kind as u32 {
        MOD_SRC_PITCH => ((raw - r.param_a) / r.param_b.max(1e-12)).clamp(-1.0, 1.0),
        MOD_SRC_VEL_RANGE => ((raw - r.param_a) / r.param_b.max(1e-12)).clamp(0.0, 1.0),
        MOD_SRC_INTEGER => raw * (1.0 / 32.0),
        MOD_SRC_HZ => raw * (1.0 / 20_000.0),
        _ => raw,
    };
    let unipolar_native = matches!(
        r.src_kind as u32,
        MOD_SRC_UNIPOLAR | MOD_SRC_VEL_RANGE | MOD_SRC_INTEGER | MOD_SRC_HZ
    );
    if r.polarity as u32 == POLARITY_BIPOLAR && unipolar_native {
        v = v * 2.0 - 1.0;
    } else if r.polarity as u32 == POLARITY_POSITIVE && !unipolar_native {
        v = (v + 1.0) * 0.5;
    }
    if (r.curve - 1.0).abs() < 1e-12 {
        v
    } else if (r.curve - 2.0).abs() < 1e-12 {
        if v < 0.0 { -(v * v) } else { v * v }
    } else {
        let mag = math::pow_s(v.abs(), r.curve);
        if v < 0.0 { -mag } else { mag }
    }
}

impl KernelInstance {
    pub fn new(sample_rate: f64) -> Self {
        let sr = sample_rate.max(800.0);
        Self {
            sample_rate: sr,
            active_lanes: 4,
            num_groups: 1,
            num_v4_per_group: 0,
            monitor_lane: 0,
            lane_idle_mask: 0,
            param_dirty: true,
            frame_counter: 0,
            base_params: Vec::new(),
            lane_baselines: Vec::new(),
            use_lane_baseline: Vec::new(),
            effective_params: Vec::new(),
            effective_lanes: Vec::new(),
            actual_params: Vec::new(),
            param_specs: Vec::new(),
            static_params: Vec::new(),
            modulated_params: Vec::new(),
            mod_depths: Vec::new(),
            mod_activity: Vec::new(),
            mod_smooth: Vec::new(),
            regs_v4: Vec::new(),
            regs_s1: Vec::new(),
            init_consts_s1: Vec::new(),
            init_consts_v4: Vec::new(),
            state_slots: Vec::new(),
            state_keys: Vec::new(),
            state_pool: BTreeMap::new(),
            convolvers: Vec::new(),
            convolver_keys: Vec::new(),
            convolver_pool: BTreeMap::new(),
            fdn8_layout: crate::solvers::delays::compute_fdn8_layout(sr),
            solver_arena: SolverArena::default(),
            segments: Vec::new(),
            block_plan: None,
            lane_base_blk: Vec::new(),
            s1_blk: Vec::new(),
            v4_blk: Vec::new(),
            s1_uni: Vec::new(),
            v4_uni: Vec::new(),
            rec_loc: [0.0; crate::fast_rec::MAX_REC_LOCALS],
            rec_seeds: [0; crate::fast_rec::MAX_REC_SEEDS],
            ext_targets: Vec::new(),
            ext_target_words: Vec::new(),
            ext_kind2_cols: Vec::new(),
            ext_kind2_slots: Vec::new(),
            ext_stream: Vec::new(),
            ext_frames: 0,
            watch_targets: Vec::new(),
            watch_target_words: Vec::new(),
            watch_stream: Vec::new(),
            end_sync_configured: false,
            end_sync_words: Vec::new(),
            end_sync_s1: Vec::new(),
            end_sync_v4: Vec::new(),
            out_l_reg: None,
            out_r_reg: None,
            out_l: vec![0.0; 128],
            out_r: vec![0.0; 128],
            out_l_f64: vec![0.0; 128],
            out_r_f64: vec![0.0; 128],
            upload_words: Vec::new(),
            upload_consts: Vec::new(),
        }
    }

    pub fn prepare_upload(&mut self, word_len: usize, const_len: usize) {
        self.upload_words.resize(word_len, 0);
        self.upload_consts.resize(const_len, 0.0);
    }

    pub fn prepare_ext_stream(&mut self, target_count: usize, max_frames: usize) {
        self.ext_target_words.resize(target_count * 3, 0);
        self.ext_stream
            .resize(target_count.saturating_mul(max_frames), 0.0);
        self.ext_frames = 0;
    }

    pub fn commit_ext_targets(&mut self, target_count: usize) {
        self.ext_targets.clear();
        self.ext_kind2_cols.clear();
        self.ext_kind2_slots.clear();
        self.ext_kind2_slots.resize(self.state_slots.len(), false);
        for i in 0..target_count {
            let b = i * 3;
            if b + 2 >= self.ext_target_words.len() {
                break;
            }
            let kind = self.ext_target_words[b] as u8;
            let target = self.ext_target_words[b + 1] as usize;
            let sub = self.ext_target_words[b + 2] as usize;
            if kind == 2 {
                self.ext_kind2_cols.push((i, target, sub));
                if let Some(flag) = self.ext_kind2_slots.get_mut(target) {
                    *flag = true;
                }
            }
            self.ext_targets.push(ExtStreamTarget { kind, target, sub });
        }
    }

    pub fn prepare_watch_stream(&mut self, target_count: usize, max_frames: usize) {
        self.watch_target_words.resize(target_count * 3, 0);
        self.watch_stream
            .resize(target_count.saturating_mul(max_frames), 0.0);
    }

    pub fn commit_watch_targets(&mut self, target_count: usize) {
        self.watch_targets.clear();
        for i in 0..target_count {
            let b = i * 3;
            if b + 2 >= self.watch_target_words.len() {
                break;
            }
            self.watch_targets.push(ExtStreamTarget {
                kind: self.watch_target_words[b] as u8,
                target: self.watch_target_words[b + 1] as usize,
                sub: self.watch_target_words[b + 2] as usize,
            });
        }
        for d in &mut self.solver_arena.svf_zdfs {
            let want_kind = u8::from(d.is_poly);
            d.aux_watched = self.watch_targets.iter().any(|wt| {
                wt.kind == want_kind
                    && (wt.target == d.dst_high
                        || wt.target == d.dst_band
                        || wt.target == d.dst_notch)
            });
        }
        if let Some(plan) = self.block_plan.as_mut() {
            plan.repin_for_targets(
                &self.watch_targets,
                &self.end_sync_s1,
                &self.end_sync_v4,
                &self.solver_arena,
                &self.param_specs,
                &self.modulated_params,
            );
        }
    }

    pub fn prepare_end_sync(&mut self, pair_count: usize) {
        self.end_sync_words.resize(pair_count * 2, 0);
    }

    pub fn commit_end_sync(&mut self, pair_count: usize) {
        self.end_sync_s1.clear();
        self.end_sync_v4.clear();
        for i in 0..pair_count {
            let b = i * 2;
            if b + 1 >= self.end_sync_words.len() {
                break;
            }
            let kind = self.end_sync_words[b];
            let reg = self.end_sync_words[b + 1] as usize;
            if kind == 0 && reg < self.regs_s1.len() {
                self.end_sync_s1.push(reg);
            } else if kind == 1 && reg < self.num_v4_per_group {
                self.end_sync_v4.push(reg);
            }
        }
        self.end_sync_s1.sort_unstable();
        self.end_sync_s1.dedup();
        self.end_sync_v4.sort_unstable();
        self.end_sync_v4.dedup();
        self.end_sync_configured = true;
        if let Some(plan) = self.block_plan.as_mut() {
            plan.repin_for_targets(
                &self.watch_targets,
                &self.end_sync_s1,
                &self.end_sync_v4,
                &self.solver_arena,
                &self.param_specs,
                &self.modulated_params,
            );
        }
    }

    fn flush_active_states_to_pool(&mut self) {
        for (idx, &key) in self.state_keys.iter().enumerate() {
            if key != 0
                && let Some(slot) = self.state_slots.get_mut(idx)
            {
                let mut taken = Vec::new();
                core::mem::swap(&mut taken, &mut slot.data);
                self.state_pool.insert(key, taken);
            }
        }
        self.state_slots.clear();
        self.state_keys.clear();

        let mut old_convs = Vec::new();
        core::mem::swap(&mut old_convs, &mut self.convolvers);
        for (conv, &key) in old_convs.into_iter().zip(self.convolver_keys.iter()) {
            if key != 0 {
                self.convolver_pool.insert(key, conv);
            }
        }
        self.convolver_keys.clear();
    }

    pub fn set_param(&mut self, idx: usize, norm_value: f64) {
        if idx >= self.base_params.len() {
            return;
        }
        self.base_params[idx] = norm_value;
        self.param_dirty = true;
        self.refresh_single_param_register(idx);
    }

    fn refresh_single_param_register(&mut self, idx: usize) {
        let Some(&spec) = self.param_specs.get(idx) else {
            return;
        };
        let base = if self.use_lane_baseline.get(idx).copied().unwrap_or(0) != 0 {
            self.lane_baselines[idx]
        } else {
            self.base_params[idx]
        };
        let clamped = base.clamp(0.0, 1.0);
        self.effective_params[idx] = clamped;
        let num_params = self.param_specs.len();
        let total_lanes = self.num_groups * 4;
        for lane in 0..total_lanes {
            let slot = lane * num_params + idx;
            if slot < self.effective_lanes.len() {
                self.effective_lanes[slot] = clamped;
            }
        }
        let scaled = spec.scale_s1(clamped);
        self.actual_params[idx] = scaled;
        if spec.is_v4 {
            for g in 0..self.num_groups {
                let r = g * self.num_v4_per_group + spec.out_reg;
                if r < self.regs_v4.len() {
                    self.regs_v4[r] = F64x4::splat(scaled);
                }
            }
        } else if spec.out_reg < self.regs_s1.len() {
            self.regs_s1[spec.out_reg] = scaled;
        }
    }

    pub fn alloc_slab(
        &mut self,
        slab_id: u32,
        channels: u32,
        sample_rate: f64,
        frames: usize,
    ) -> *mut f32 {
        with_slabs_write(|store| store.alloc_slab(slab_id, channels, sample_rate, frames))
    }

    pub fn free_slab(&mut self, slab_id: u32) {
        with_slabs_write(|store| store.free_slab(slab_id));
    }

    pub fn load_uploaded_program(&mut self) -> bool {
        let words = self.upload_words.clone();
        let consts = self.upload_consts.clone();
        self.load_program(&words, &consts)
    }

    pub fn load_program(&mut self, words: &[u32], consts: &[f64]) -> bool {
        let mut cur = WordCursor::new(words);
        if cur.next_u32() != Some(PROGRAM_MAGIC) {
            return false;
        }
        let Some((num_params, num_mods, num_v4, num_s1, raw_lanes, out_l_raw, out_r_raw)) =
            parse_header(&mut cur)
        else {
            return false;
        };
        let active_lanes = raw_lanes.clamp(1, MAX_VOICE_LANES);
        let num_groups = active_lanes.div_ceil(4);

        self.flush_active_states_to_pool();
        let Some((state_slots, state_keys)) =
            parse_states(&mut cur, consts, num_groups, &mut self.state_pool)
        else {
            return false;
        };
        self.state_pool.clear();

        let bounds = Bounds {
            v4: num_v4,
            s1: num_s1,
            consts: consts.len(),
            active_lanes,
            state_strides: state_slots
                .iter()
                .map(|s| (s.is_poly, s.group_stride))
                .collect(),
        };

        let Some((param_specs, init_bases)) = parse_params(&mut cur, consts, &bounds, num_params)
        else {
            return false;
        };
        let Some((modulated_params, init_depths)) =
            parse_mod_routes(&mut cur, consts, &bounds, num_params, num_mods)
        else {
            return false;
        };
        let mut solver_arena = SolverArena::default();
        let Some(segments) =
            parse_segments(&mut cur, consts, &bounds, num_groups, &mut solver_arena)
        else {
            return false;
        };
        let Some((convolvers, convolver_keys)) =
            parse_convolvers(&mut cur, &segments, active_lanes, &mut self.convolver_pool)
        else {
            return false;
        };
        self.convolver_pool.clear();

        let Some(out_l_reg) = decode_optional_s1(out_l_raw, num_s1) else {
            return false;
        };
        let Some(out_r_reg) = decode_optional_s1(out_r_raw, num_s1) else {
            return false;
        };

        let opt = crate::opt::optimize_program(
            segments,
            &mut solver_arena,
            &param_specs,
            &modulated_params,
            out_l_reg,
            out_r_reg,
            num_groups,
            num_s1,
            num_v4,
            state_slots.len(),
        );
        let segments = opt.segments;
        let init_consts_s1 = opt.init_s1;
        let init_consts_v4 = opt.init_v4;
        let block_plan = opt.block_plan;

        let mut is_mod = vec![false; num_params];
        for mp in &modulated_params {
            is_mod[mp.param_idx] = true;
        }
        let static_params: Vec<usize> = (0..num_params).filter(|&i| !is_mod[i]).collect();

        self.active_lanes = active_lanes;
        self.num_groups = num_groups;
        self.num_v4_per_group = num_v4;
        self.monitor_lane = self.monitor_lane.min(active_lanes - 1);
        self.lane_idle_mask = 0;
        self.base_params = init_bases;
        self.lane_baselines = self.base_params.clone();
        self.use_lane_baseline = vec![0; num_params];
        self.effective_params = vec![0.0; num_params];
        self.effective_lanes = vec![0.0; num_groups * 4 * num_params];
        self.actual_params = vec![0.0; num_params];
        self.param_specs = param_specs;
        self.static_params = static_params;
        self.modulated_params = modulated_params;
        self.mod_depths = init_depths;
        self.mod_activity = vec![0.0; num_mods];
        self.mod_smooth = vec![F64x4::zero(); num_mods * num_groups];
        self.regs_v4 = vec![F64x4::zero(); num_v4 * num_groups];
        self.regs_s1 = vec![0.0; num_s1];
        for &(dst, val) in &init_consts_s1 {
            self.regs_s1[dst] = val;
        }
        for g in 0..num_groups {
            let g_base = g * num_v4;
            for &(dst, val) in &init_consts_v4 {
                self.regs_v4[g_base + dst] = F64x4::splat(val);
            }
        }
        self.init_consts_s1 = init_consts_s1;
        self.init_consts_v4 = init_consts_v4;
        self.state_slots = state_slots;
        self.state_keys = state_keys;
        self.convolvers = convolvers;
        self.convolver_keys = convolver_keys;
        self.solver_arena = solver_arena;
        self.segments = segments;
        self.block_plan = block_plan;
        self.lane_base_blk =
            vec![[0.0; crate::opt::BLK]; if num_groups == 1 { num_params } else { 0 }];
        self.s1_blk = vec![[0.0; crate::opt::BLK]; num_s1];
        self.v4_blk = vec![[0.0; crate::opt::BLK]; if num_groups == 1 { num_v4 } else { 0 }];
        self.s1_uni = vec![0; num_s1];
        self.v4_uni = vec![0; if num_groups == 1 { num_v4 } else { 0 }];
        self.ext_targets.clear();
        self.ext_kind2_cols.clear();
        self.ext_kind2_slots = vec![false; self.state_slots.len()];
        self.ext_frames = 0;
        self.watch_targets.clear();
        self.end_sync_configured = false;
        self.end_sync_s1.clear();
        self.end_sync_v4.clear();
        self.param_dirty = true;
        self.out_l_reg = out_l_reg;
        self.out_r_reg = out_r_reg;

        for idx in 0..num_params {
            self.refresh_single_param_register(idx);
        }
        true
    }

    pub(crate) fn apply_ext_frame(&mut self, frame: usize) {
        if frame >= self.ext_frames || self.ext_targets.is_empty() {
            return;
        }
        let stride = self.ext_targets.len();
        let base = frame * stride;
        let nv4 = self.num_v4_per_group;
        for i in 0..stride {
            let val = self.ext_stream[base + i];
            let t = self.ext_targets[i];
            match t.kind {
                0 => {
                    if t.target < self.regs_s1.len() {
                        self.regs_s1[t.target] = val;
                    }
                }
                1 => {
                    let g = t.sub >> 2;
                    let sub = t.sub & 3;
                    let idx = g * nv4 + t.target;
                    if idx < self.regs_v4.len() {
                        self.regs_v4[idx] = self.regs_v4[idx].with_lane(sub, val);
                    }
                }
                2 => {
                    if let Some(slot) = self.state_slots.get_mut(t.target)
                        && t.sub < slot.data.len()
                    {
                        slot.data[t.sub] = val;
                    }
                }
                3 if t.target < self.lane_baselines.len() => {
                    self.use_lane_baseline[t.target] = if t.sub != 0 { 1 } else { 0 };
                    self.lane_baselines[t.target] = val;
                    self.refresh_single_param_register(t.target);
                }
                _ => {}
            }
        }
    }

    pub fn set_lane_idle_mask(&mut self, idle_mask: u32) {
        let prev = self.lane_idle_mask;
        self.lane_idle_mask = idle_mask;
        if prev == idle_mask || self.num_v4_per_group == 0 {
            return;
        }
        let nv4 = self.num_v4_per_group;
        for g in 0..self.num_groups {
            let newly_awake = ((prev & !idle_mask) >> (g * 4)) & 0xf;
            if newly_awake != 0 {
                let g_base = g * nv4;
                for &(dst, val) in &self.init_consts_v4 {
                    self.regs_v4[g_base + dst] = F64x4::splat(val);
                }
                for &p_idx in &self.static_params {
                    let spec = self.param_specs[p_idx];
                    if spec.is_v4 {
                        self.regs_v4[g_base + spec.out_reg] =
                            F64x4::splat(self.actual_params[p_idx]);
                    }
                }
            }
        }
    }

    fn eval_modulated_params_lane1(&mut self) {
        let lane0_idle = (self.lane_idle_mask & 1) != 0;
        for mp in &self.modulated_params {
            let p_idx = mp.param_idx;
            let spec = self.param_specs[p_idx];
            if spec.is_v4 && lane0_idle {
                continue;
            }
            let mut sum = if self.use_lane_baseline[p_idx] != 0 {
                self.lane_baselines[p_idx]
            } else {
                self.base_params[p_idx]
            };
            for r in &mp.routes {
                let src = if r.src_is_v4 {
                    self.regs_v4[r.src_reg].lane0()
                } else {
                    self.regs_s1[r.src_reg]
                };
                let scale = eval_route_sidechain_s1(r, &self.regs_v4, &self.regs_s1);
                let resp = eval_mod_response_s1(src, r);
                let prev = self.mod_smooth[r.mod_idx * self.num_groups].lane0();
                let smooth = prev + r.alpha * (resp - prev);
                self.mod_smooth[r.mod_idx * self.num_groups].set_lane0(smooth);
                let delta = self.mod_depths[r.mod_idx] * scale * smooth;
                self.mod_activity[r.mod_idx] = delta;
                sum += delta;
            }
            let clamped = sum.clamp(0.0, 1.0);
            let scaled = spec.scale_s1(clamped);
            self.effective_params[p_idx] = clamped;
            self.effective_lanes[p_idx] = clamped;
            self.actual_params[p_idx] = scaled;
            if spec.is_v4 {
                self.regs_v4[spec.out_reg].set_lane0(scaled);
            } else {
                self.regs_s1[spec.out_reg] = scaled;
            }
        }
    }

    fn eval_modulated_params(&mut self) {
        if self.active_lanes == 1 {
            self.eval_modulated_params_lane1();
            return;
        }
        let mon_lane = self.monitor_lane.min(self.active_lanes.saturating_sub(1));
        let mon_g = mon_lane >> 2;
        let mon_sub = mon_lane & 3;
        let nv4 = self.num_v4_per_group;
        let ng = self.num_groups;
        let num_params = self.param_specs.len();

        for mp in &self.modulated_params {
            let p_idx = mp.param_idx;
            let spec = self.param_specs[p_idx];
            let base = if self.use_lane_baseline[p_idx] != 0 {
                self.lane_baselines[p_idx]
            } else {
                self.base_params[p_idx]
            };
            let group_limit = if spec.is_v4 { ng } else { 1 };
            for g in 0..group_limit {
                if spec.is_v4 && ((self.lane_idle_mask >> (g * 4)) & 0xf) == 0xf {
                    continue;
                }
                let v4_base = g * nv4;
                let mut sum = F64x4::splat(base);
                for r in &mp.routes {
                    let src = if r.src_is_v4 {
                        self.regs_v4[v4_base + r.src_reg]
                    } else {
                        F64x4::splat(self.regs_s1[r.src_reg])
                    };
                    let scale = eval_route_sidechain(r, &self.regs_v4, &self.regs_s1, v4_base);
                    let resp = eval_mod_response_v4(src, r);
                    let sm_idx = r.mod_idx * ng + g;
                    let prev = self.mod_smooth[sm_idx];
                    let smooth = prev + F64x4::splat(r.alpha) * (resp - prev);
                    self.mod_smooth[sm_idx] = smooth;
                    let delta = F64x4::splat(self.mod_depths[r.mod_idx]) * scale * smooth;
                    if g == mon_g || !spec.is_v4 {
                        self.mod_activity[r.mod_idx] =
                            delta.lane(if spec.is_v4 { mon_sub } else { 0 });
                    }
                    sum = sum + delta;
                }
                let clamped = sum.clamp(F64x4::zero(), F64x4::one());
                if spec.is_v4 {
                    let scaled = spec.scale_v4(clamped);
                    self.regs_v4[v4_base + spec.out_reg] = scaled;
                    let c_arr = clamped.to_array();
                    for (sub, &cv) in c_arr.iter().enumerate() {
                        self.effective_lanes[(g * 4 + sub) * num_params + p_idx] = cv;
                    }
                    if g == mon_g {
                        self.effective_params[p_idx] = c_arr[mon_sub];
                        self.actual_params[p_idx] = scaled.lane(mon_sub);
                    }
                } else {
                    let c0 = clamped.lane(0);
                    let scaled = spec.scale_s1(c0);
                    self.effective_params[p_idx] = c0;
                    for lane in 0..(ng * 4) {
                        self.effective_lanes[lane * num_params + p_idx] = c0;
                    }
                    self.actual_params[p_idx] = scaled;
                    self.regs_s1[spec.out_reg] = scaled;
                }
            }
        }
    }

    pub fn render(&mut self, frames: usize) {
        if self.out_l.len() < frames {
            self.out_l.resize(frames, 0.0);
            self.out_r.resize(frames, 0.0);
            self.out_l_f64.resize(frames, 0.0);
            self.out_r_f64.resize(frames, 0.0);
        }
        if !self.watch_targets.is_empty() {
            let needed = self.watch_targets.len().saturating_mul(frames);
            if self.watch_stream.len() < needed {
                self.watch_stream.resize(needed, 0.0);
            }
        }
        for i in 0..self.static_params.len() {
            let p_idx = self.static_params[i];
            if self.use_lane_baseline[p_idx] != 0 {
                self.refresh_single_param_register(p_idx);
            }
        }

        with_slabs_read(|slab_store| {
            if !self.try_render_block_mode(frames, slab_store) {
                for frame in 0..frames {
                    self.render_single_frame(frame, frames, slab_store);
                }
            }
        });
        self.ext_frames = 0;
    }

    pub(crate) fn dispatch_segment(
        &mut self,
        seg_idx: usize,
        need_all_outputs: bool,
        slab_store: &GlobalSlabStore,
    ) {
        let ng = self.num_groups;
        let nv4 = self.num_v4_per_group;
        let mut sctx = SolverExecCtx {
            sr: self.sample_rate,
            frame_counter: self.frame_counter,
            active_lanes: self.active_lanes,
            need_all_outputs,
            fdn8_layout: &self.fdn8_layout,
            arena: &self.solver_arena,
            slabs: &slab_store.slabs,
            slab_gens: &slab_store.slab_gens,
            convolvers: &mut self.convolvers,
        };
        if self.segments[seg_idx].unified {
            let grp_idle = (self.lane_idle_mask & 0xf) as u8;
            let max_sub = self.active_lanes.min(4);
            let active_mask = (((1_u8 << max_sub) - 1) & !grp_idle) & 0xf;
            crate::block_vm::run_unified_group0_segment(
                &self.segments[seg_idx],
                self.active_lanes,
                nv4,
                grp_idle,
                active_mask,
                &mut self.regs_v4,
                &mut self.regs_s1,
                &mut self.state_slots,
                &mut sctx,
            );
        } else if self.segments[seg_idx].poly {
            let is_tick_seg = self.segments[seg_idx].tick16;
            for g in 0..ng {
                let grp_idle = ((self.lane_idle_mask >> (g * 4)) & 0xf) as u8;
                let max_sub = self.active_lanes.saturating_sub(g * 4).min(4);
                let active_mask = (((1_u8 << max_sub) - 1) & !grp_idle) & 0xf;
                if active_mask == 0 {
                    continue;
                }
                if active_mask == 1 && (!is_tick_seg || self.active_lanes == 1) {
                    run_poly_lane0_ops(
                        &self.segments[seg_idx].ops,
                        g,
                        nv4,
                        &mut self.regs_v4,
                        &self.regs_s1,
                        &mut self.state_slots,
                        &mut sctx,
                    );
                } else {
                    run_poly_group_ops(
                        &self.segments[seg_idx].ops,
                        g,
                        nv4,
                        grp_idle,
                        active_mask,
                        &mut self.regs_v4,
                        &self.regs_s1,
                        &mut self.state_slots,
                        &mut sctx,
                    );
                }
            }
        } else {
            run_shared_ops(
                &self.segments[seg_idx].ops,
                self.active_lanes,
                nv4,
                &mut self.regs_v4,
                &mut self.regs_s1,
                &mut self.state_slots,
                &mut sctx,
            );
        }
    }

    pub(crate) fn render_single_frame(
        &mut self,
        frame: usize,
        total_frames: usize,
        slab_store: &GlobalSlabStore,
    ) {
        let ng = self.num_groups;
        let nv4 = self.num_v4_per_group;
        self.apply_ext_frame(frame);
        let is_tick =
            self.param_dirty || (self.frame_counter & ((crate::opt::BLK as u64) - 1)) == 0;
        self.param_dirty = false;
        if !self.modulated_params.is_empty() {
            self.eval_modulated_params();
        }
        let need_all = !self.watch_targets.is_empty() || (frame + 1 == total_frames);
        for seg_idx in 0..self.segments.len() {
            if self.segments[seg_idx].tick16
                && !((is_tick || !self.segments[seg_idx].initialized)
                    && should_run_tick_segment(
                        &mut self.segments[seg_idx],
                        &self.regs_s1,
                        &self.regs_v4,
                        ng,
                        nv4,
                    ))
            {
                continue;
            }
            self.dispatch_segment(seg_idx, need_all, slab_store);
        }
        let l_val = self.out_l_reg.map_or(0.0, |r| self.regs_s1[r]);
        let r_val = self.out_r_reg.map_or(0.0, |r| self.regs_s1[r]);
        self.out_l_f64[frame] = l_val;
        self.out_r_f64[frame] = r_val;
        self.out_l[frame] = l_val as f32;
        self.out_r[frame] = r_val as f32;
        if !self.watch_targets.is_empty() {
            let w_stride = self.watch_targets.len();
            let w_base = frame * w_stride;
            for (wi, &wt) in self.watch_targets.iter().enumerate() {
                self.watch_stream[w_base + wi] = match wt.kind {
                    0 => self.regs_s1.get(wt.target).copied().unwrap_or(0.0),
                    1 => {
                        let g = wt.sub >> 2;
                        let sub = wt.sub & 3;
                        self.regs_v4
                            .get(g * nv4 + wt.target)
                            .map_or(0.0, |v| v.lane(sub))
                    }
                    2 => self
                        .state_slots
                        .get(wt.target)
                        .and_then(|s| s.data.get(wt.sub))
                        .copied()
                        .unwrap_or(0.0),
                    _ => 0.0,
                };
            }
        }
        self.frame_counter = self.frame_counter.wrapping_add(1);
    }
}

#[inline(always)]
fn eval_route_sidechain_s1(r: &ModRoute, regs_v4: &[F64x4], regs_s1: &[f64]) -> f64 {
    if !r.has_side {
        return 1.0;
    }
    let side_raw = if r.side_is_v4 {
        regs_v4[r.side_reg].lane0()
    } else {
        regs_s1[r.side_reg]
    };
    let scaled = if r.side_pitched {
        side_raw * (1.0 / 127.0)
    } else {
        side_raw
    };
    scaled.clamp(-1.0, 1.0)
}

#[inline(always)]
fn eval_route_sidechain(r: &ModRoute, regs_v4: &[F64x4], regs_s1: &[f64], v4_base: usize) -> F64x4 {
    if !r.has_side {
        return F64x4::one();
    }
    let side_raw = if r.side_is_v4 {
        regs_v4[v4_base + r.side_reg]
    } else {
        F64x4::splat(regs_s1[r.side_reg])
    };
    let scaled = if r.side_pitched {
        side_raw * F64x4::splat(1.0 / 127.0)
    } else {
        side_raw
    };
    scaled.clamp(F64x4::splat(-1.0), F64x4::one())
}

fn decode_optional_s1(raw: u32, num_s1: usize) -> Option<Option<usize>> {
    if raw == u32::MAX {
        Some(None)
    } else if (raw as usize) < num_s1 {
        Some(Some(raw as usize))
    } else {
        None
    }
}

fn parse_header(cur: &mut WordCursor<'_>) -> Option<(usize, usize, usize, usize, usize, u32, u32)> {
    Some((
        cur.next_usize()?,
        cur.next_usize()?,
        cur.next_usize()?,
        cur.next_usize()?,
        cur.next_usize()?,
        cur.next_u32()?,
        cur.next_u32()?,
    ))
}

fn parse_states(
    cur: &mut WordCursor<'_>,
    consts: &[f64],
    num_groups: usize,
    pool: &mut BTreeMap<u64, Vec<f64>>,
) -> Option<(Vec<StateSlot>, Vec<u64>)> {
    let count = cur.next_usize()?;
    let mut slots = Vec::with_capacity(count);
    let mut keys = Vec::with_capacity(count);
    for _ in 0..count {
        let key_lo = cur.next_u32()? as u64;
        let key_hi = cur.next_u32()? as u64;
        let key = (key_hi << 32) | key_lo;
        let is_poly = cur.next_u32()? != 0;
        let group_stride = cur.next_usize()?;
        let init_off = cur.next_usize()?;
        let init_len = cur.next_usize()?;
        let total_len = if is_poly {
            group_stride.checked_mul(num_groups)?
        } else {
            group_stride
        };
        if init_len > total_len || init_off.checked_add(init_len)? > consts.len() {
            return None;
        }
        let data = if key != 0
            && let Some(mut existing) = pool.remove(&key)
        {
            existing.resize(total_len, 0.0);
            existing
        } else {
            let mut fresh = vec![0.0_f64; total_len];
            fresh[..init_len].copy_from_slice(&consts[init_off..init_off + init_len]);
            fresh
        };
        slots.push(StateSlot {
            is_poly,
            group_stride,
            data,
        });
        keys.push(key);
    }
    Some((slots, keys))
}

fn parse_params(
    cur: &mut WordCursor<'_>,
    consts: &[f64],
    b: &Bounds,
    num_params: usize,
) -> Option<(Vec<ParamSpec>, Vec<f64>)> {
    let mut specs = Vec::with_capacity(num_params);
    let mut bases = Vec::with_capacity(num_params);
    for _ in 0..num_params {
        let flags = cur.next_u32()?;
        let taper = (flags & 0xff) as u8;
        let round_int = ((flags >> 8) & 1) != 0;
        let is_v4 = ((flags >> 9) & 1) != 0;
        let min = consts[b.check_const(cur.next_usize()?)?];
        let max = consts[b.check_const(cur.next_usize()?)?];
        let base = consts[b.check_const(cur.next_usize()?)?];
        let out_reg = cur.next_usize()?;
        if is_v4 {
            b.check_v4(out_reg)?;
        } else {
            b.check_s1(out_reg)?;
        }
        specs.push(ParamSpec {
            taper,
            round_int,
            is_v4,
            min,
            max,
            out_reg,
        });
        bases.push(base);
    }
    Some((specs, bases))
}

fn parse_mod_routes(
    cur: &mut WordCursor<'_>,
    consts: &[f64],
    b: &Bounds,
    num_params: usize,
    num_mods: usize,
) -> Option<(Vec<ModulatedParam>, Vec<f64>)> {
    let mut depths = Vec::with_capacity(num_mods);
    for _ in 0..num_mods {
        depths.push(consts[b.check_const(cur.next_usize()?)?]);
    }
    let group_count = cur.next_usize()?;
    let mut groups = Vec::with_capacity(group_count);
    for _ in 0..group_count {
        let param_idx = cur.next_usize()?;
        if param_idx >= num_params {
            return None;
        }
        let route_count = cur.next_usize()?;
        let mut routes = Vec::with_capacity(route_count);
        for _ in 0..route_count {
            let mod_idx = cur.next_usize()?;
            if mod_idx >= num_mods {
                return None;
            }
            let flags = cur.next_u32()?;
            let src_is_v4 = (flags & 1) != 0;
            let has_side = ((flags >> 1) & 1) != 0;
            let side_is_v4 = ((flags >> 2) & 1) != 0;
            let side_pitched = ((flags >> 3) & 1) != 0;
            let src_kind = ((flags >> 8) & 0xff) as u8;
            let polarity = ((flags >> 16) & 0xff) as u8;
            let src_reg = cur.next_usize()?;
            if src_is_v4 {
                b.check_v4(src_reg)?;
            } else {
                b.check_s1(src_reg)?;
            }
            let side_reg = cur.next_usize()?;
            if has_side {
                if side_is_v4 {
                    b.check_v4(side_reg)?;
                } else {
                    b.check_s1(side_reg)?;
                }
            }
            let curve = consts[b.check_const(cur.next_usize()?)?];
            let alpha = consts[b.check_const(cur.next_usize()?)?];
            let param_a = consts[b.check_const(cur.next_usize()?)?];
            let param_b = consts[b.check_const(cur.next_usize()?)?];
            routes.push(ModRoute {
                mod_idx,
                src_is_v4,
                src_reg,
                has_side,
                side_is_v4,
                side_pitched,
                side_reg,
                src_kind,
                polarity,
                curve,
                alpha,
                param_a,
                param_b,
            });
        }
        groups.push(ModulatedParam { param_idx, routes });
    }
    Some((groups, depths))
}

fn parse_segments(
    cur: &mut WordCursor<'_>,
    consts: &[f64],
    b: &Bounds,
    num_groups: usize,
    arena: &mut SolverArena,
) -> Option<Vec<Segment>> {
    let seg_count = cur.next_usize()?;
    let mut segments = Vec::with_capacity(seg_count);
    for _ in 0..seg_count {
        let kind = cur.next_u32()?;
        let (tick16, poly) = match kind {
            SEG_SHARED_TICK16 => (true, false),
            SEG_SHARED_SAMPLE => (false, false),
            SEG_POLY_TICK16 => (true, true),
            SEG_POLY_SAMPLE => (false, true),
            _ => return None,
        };
        let gs1_count = cur.next_usize()?;
        let mut guard_s1 = Vec::with_capacity(gs1_count);
        for _ in 0..gs1_count {
            guard_s1.push(b.check_s1(cur.next_usize()?)?);
        }
        let gv4_count = cur.next_usize()?;
        let mut guard_v4 = Vec::with_capacity(gv4_count);
        for _ in 0..gv4_count {
            guard_v4.push(b.check_v4(cur.next_usize()?)?);
        }
        let op_count = cur.next_usize()?;
        let mut ops = Vec::with_capacity(op_count);
        for _ in 0..op_count {
            ops.push(decode_one_op(cur, b, consts, arena)?);
        }
        for (idx, &op) in ops.iter().enumerate() {
            match op {
                DecodedOp::JumpIfLeS1 { skip, .. } | DecodedOp::Jump { skip }
                    if idx.checked_add(1)?.checked_add(skip)? > ops.len() =>
                {
                    return None;
                }
                _ => {}
            }
        }
        segments.push(Segment {
            tick16,
            poly,
            unified: false,
            prev_s1: vec![0; guard_s1.len()],
            prev_v4: vec![0; guard_v4.len() * num_groups * 4],
            guard_s1,
            guard_v4,
            initialized: false,
            ops,
        });
    }
    Some(segments)
}

fn parse_convolvers(
    cur: &mut WordCursor<'_>,
    segments: &[Segment],
    active_lanes: usize,
    pool: &mut BTreeMap<u64, StereoConvolverInstance>,
) -> Option<(Vec<StereoConvolverInstance>, Vec<u64>)> {
    let mut convolvers = Vec::new();
    let mut keys = Vec::new();
    if cur.pos < cur.words.len() {
        let count = cur.next_usize()?;
        if count > 256 {
            return None;
        }
        convolvers.reserve(count);
        keys.reserve(count);
        for _ in 0..count {
            let lo = cur.next_u32()? as u64;
            let hi = cur.next_u32()? as u64;
            let key = (hi << 32) | lo;
            let inst = if key != 0
                && let Some(existing) = pool.remove(&key)
            {
                existing
            } else {
                StereoConvolverInstance::new()
            };
            convolvers.push(inst);
            keys.push(key);
        }
    }
    for seg in segments {
        for op in &seg.ops {
            match *op {
                DecodedOp::Solver(SolverOp::FftConvolverS1 { conv_idx, .. })
                    if conv_idx >= convolvers.len() =>
                {
                    return None;
                }
                DecodedOp::Solver(SolverOp::FftConvolverV4 { conv_idx, .. })
                    if conv_idx.saturating_add(active_lanes) > convolvers.len() =>
                {
                    return None;
                }
                _ => {}
            }
        }
    }
    Some((convolvers, keys))
}

pub(crate) fn should_run_tick_segment(
    seg: &mut Segment,
    regs_s1: &[f64],
    regs_v4: &[F64x4],
    num_groups: usize,
    num_v4: usize,
) -> bool {
    if seg.guard_s1.is_empty() && seg.guard_v4.is_empty() {
        seg.initialized = true;
        return true;
    }
    let mut changed = !seg.initialized;
    for (i, &r) in seg.guard_s1.iter().enumerate() {
        let bits = regs_s1[r].to_bits();
        if seg.prev_s1[i] != bits {
            seg.prev_s1[i] = bits;
            changed = true;
        }
    }
    for (i, &r) in seg.guard_v4.iter().enumerate() {
        for g in 0..num_groups {
            let arr = regs_v4[g * num_v4 + r].to_array().map(f64::to_bits);
            let base = (i * num_groups + g) * 4;
            if seg.prev_v4[base..base + 4] != arr {
                seg.prev_v4[base..base + 4].copy_from_slice(&arr);
                changed = true;
            }
        }
    }
    seg.initialized = true;
    changed
}

#[inline(always)]
pub(crate) fn idle_mask_to_simd(idle_bits: u8) -> Mask4 {
    F64x4::new(
        if (idle_bits & 1) != 0 { 1.0 } else { 0.0 },
        if (idle_bits & 2) != 0 { 1.0 } else { 0.0 },
        if (idle_bits & 4) != 0 { 1.0 } else { 0.0 },
        if (idle_bits & 8) != 0 { 1.0 } else { 0.0 },
    )
    .gt_mask(F64x4::splat(0.5))
}

#[inline(always)]
pub(crate) fn should_jump_le(a: f64, b: f64) -> bool {
    a.partial_cmp(&b) != Some(core::cmp::Ordering::Greater)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_single_poly_lane0_op(
    op: DecodedOp,
    group: usize,
    num_v4: usize,
    all_v4: &mut [F64x4],
    s1: &[f64],
    states: &mut [StateSlot],
    sctx: &mut SolverExecCtx<'_>,
) {
    let v4 = &mut all_v4[group * num_v4..(group + 1) * num_v4];
    match op {
        DecodedOp::ConstV4 { dst, val } => v4[dst].set_lane0(val),
        DecodedOp::SplatS1ToV4 { src, dst } => v4[dst].set_lane0(s1[src]),
        DecodedOp::VoiceIndexV4 { dst } => v4[dst].set_lane0((group * 4) as f64),
        DecodedOp::StateReadV4 { slot, offset, dst } => {
            let base = group * states[slot].group_stride + offset;
            v4[dst].set_lane0(states[slot].data[base]);
        }
        DecodedOp::StateWriteV4 { slot, offset, src } => {
            let base = group * states[slot].group_stride + offset;
            states[slot].data[base] = v4[src].lane0();
        }
        DecodedOp::StateIndexReadV4 {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => {
            let k =
                (math::floor_s(v4[idx].lane0()) as isize).clamp(0, (max_len - 1) as isize) as usize;
            v4[dst].set_lane0(states[slot].data[base + k]);
        }
        DecodedOp::NoiseBipolarV4 { slot, offset, dst } => {
            let base = group * states[slot].group_stride + offset;
            let raw = states[slot].data[base].to_bits();
            let mut seed = if raw == 0 {
                (((group as u64) * 4 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15)) | 1
            } else {
                raw
            };
            v4[dst].set_lane0(xorshift64_bipolar_s(&mut seed));
            states[slot].data[base] = f64::from_bits(seed);
        }
        DecodedOp::UnaryV4 { kind, src, dst } => {
            v4[dst].set_lane0(eval_unary_s1(kind, v4[src].lane0()));
        }
        DecodedOp::BinaryV4 {
            kind,
            lhs,
            rhs,
            dst,
        } => {
            v4[dst].set_lane0(eval_binary_s1(kind, v4[lhs].lane0(), v4[rhs].lane0()));
        }
        DecodedOp::TernaryV4 { kind, a, b, c, dst } => {
            v4[dst].set_lane0(eval_ternary_s1(
                kind,
                v4[a].lane0(),
                v4[b].lane0(),
                v4[c].lane0(),
            ));
        }
        DecodedOp::SelectV4 {
            cmp,
            lhs,
            rhs,
            t,
            f,
            dst,
        } => {
            v4[dst].set_lane0(eval_select_s1(
                cmp,
                v4[lhs].lane0(),
                v4[rhs].lane0(),
                v4[t].lane0(),
                v4[f].lane0(),
            ));
        }
        DecodedOp::Solver(sop) => run_poly_solver(sop, group, 1, v4, s1, states, sctx),
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
fn run_poly_lane0_ops(
    ops: &[DecodedOp],
    group: usize,
    num_v4: usize,
    all_v4: &mut [F64x4],
    s1: &[f64],
    states: &mut [StateSlot],
    sctx: &mut SolverExecCtx<'_>,
) {
    let mut pc = 0;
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
            other => run_single_poly_lane0_op(other, group, num_v4, all_v4, s1, states, sctx),
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_single_poly_group_op(
    op: DecodedOp,
    group: usize,
    num_v4: usize,
    idle_mask: Option<Mask4>,
    active_mask: u8,
    all_v4: &mut [F64x4],
    s1: &[f64],
    states: &mut [StateSlot],
    sctx: &mut SolverExecCtx<'_>,
) {
    let v4 = &mut all_v4[group * num_v4..(group + 1) * num_v4];
    match op {
        DecodedOp::ConstV4 { dst, val } => v4[dst] = F64x4::splat(val),
        DecodedOp::SplatS1ToV4 { src, dst } => v4[dst] = F64x4::splat(s1[src]),
        DecodedOp::VoiceIndexV4 { dst } => {
            let b = (group * 4) as f64;
            v4[dst] = F64x4::new(b, b + 1.0, b + 2.0, b + 3.0);
        }
        DecodedOp::StateReadV4 { slot, offset, dst } => {
            let per_lane = states[slot].group_stride >> 2;
            let base = group * states[slot].group_stride + offset;
            let st = &states[slot].data;
            v4[dst] = F64x4::new(
                st[base],
                st[base + per_lane],
                st[base + per_lane * 2],
                st[base + per_lane * 3],
            );
        }
        DecodedOp::StateWriteV4 { slot, offset, src } => {
            let per_lane = states[slot].group_stride >> 2;
            let base = group * states[slot].group_stride + offset;
            let st = &mut states[slot].data;
            let val = if let Some(imask) = idle_mask {
                let prev = F64x4::new(
                    st[base],
                    st[base + per_lane],
                    st[base + per_lane * 2],
                    st[base + per_lane * 3],
                );
                F64x4::select(imask, prev, v4[src])
            } else {
                v4[src]
            };
            let arr = val.to_array();
            st[base] = arr[0];
            st[base + per_lane] = arr[1];
            st[base + per_lane * 2] = arr[2];
            st[base + per_lane * 3] = arr[3];
        }
        DecodedOp::StateIndexReadV4 {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => {
            let tbl = &states[slot].data[base..base + max_len];
            let idxs = v4[idx].to_array();
            v4[dst] = F64x4::from_array(idxs.map(|f| {
                let k = (math::floor_s(f) as isize).clamp(0, (max_len - 1) as isize) as usize;
                tbl[k]
            }));
        }
        DecodedOp::NoiseBipolarV4 { slot, offset, dst } => {
            let base = group * states[slot].group_stride + offset;
            let st = &mut states[slot].data[base..base + 4];
            let g_salt = ((group as u64) * 4 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15);
            let mut seeds = U64x4::new(
                if st[0].to_bits() == 0 {
                    g_salt | 1
                } else {
                    st[0].to_bits()
                },
                if st[1].to_bits() == 0 {
                    g_salt.wrapping_add(2) | 1
                } else {
                    st[1].to_bits()
                },
                if st[2].to_bits() == 0 {
                    g_salt.wrapping_add(4) | 1
                } else {
                    st[2].to_bits()
                },
                if st[3].to_bits() == 0 {
                    g_salt.wrapping_add(6) | 1
                } else {
                    st[3].to_bits()
                },
            );
            v4[dst] = xorshift64_bipolar(&mut seeds);
            let next_st = if let Some(imask) = idle_mask {
                F64x4::select(
                    imask,
                    F64x4::new(st[0], st[1], st[2], st[3]),
                    F64x4::from_bits(seeds),
                )
            } else {
                F64x4::from_bits(seeds)
            };
            st.copy_from_slice(&next_st.to_array());
        }
        DecodedOp::UnaryV4 { kind, src, dst } => v4[dst] = eval_unary_v4(kind, v4[src]),
        DecodedOp::BinaryV4 {
            kind,
            lhs,
            rhs,
            dst,
        } => {
            v4[dst] = eval_binary_v4(kind, v4[lhs], v4[rhs]);
        }
        DecodedOp::TernaryV4 { kind, a, b, c, dst } => {
            v4[dst] = eval_ternary_v4(kind, v4[a], v4[b], v4[c]);
        }
        DecodedOp::SelectV4 {
            cmp,
            lhs,
            rhs,
            t,
            f,
            dst,
        } => {
            v4[dst] = eval_select_v4(cmp, v4[lhs], v4[rhs], v4[t], v4[f]);
        }
        DecodedOp::Solver(sop) => run_poly_solver(sop, group, active_mask, v4, s1, states, sctx),
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
fn run_poly_group_ops(
    ops: &[DecodedOp],
    group: usize,
    num_v4: usize,
    idle_bits: u8,
    active_mask: u8,
    all_v4: &mut [F64x4],
    s1: &[f64],
    states: &mut [StateSlot],
    sctx: &mut SolverExecCtx<'_>,
) {
    let idle_mask = (idle_bits != 0).then(|| idle_mask_to_simd(idle_bits));
    let mut pc = 0;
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
            other => run_single_poly_group_op(
                other,
                group,
                num_v4,
                idle_mask,
                active_mask,
                all_v4,
                s1,
                states,
                sctx,
            ),
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_single_shared_op(
    op: DecodedOp,
    active_lanes: usize,
    num_v4: usize,
    all_v4: &mut [F64x4],
    s1: &mut [f64],
    states: &mut [StateSlot],
    sctx: &mut SolverExecCtx<'_>,
) {
    match op {
        DecodedOp::ConstS1 { dst, val } => s1[dst] = val,
        DecodedOp::ExtractLaneToS1 { src, lane, dst } => {
            let g = lane >> 2;
            s1[dst] = all_v4[g * num_v4 + src].lane(lane & 3);
        }
        DecodedOp::WriteLaneFromS1 { src, lane, dst } => {
            let g = lane >> 2;
            let idx = g * num_v4 + dst;
            all_v4[idx] = all_v4[idx].with_lane(lane & 3, s1[src]);
        }
        DecodedOp::ReduceV4ToS1 { src, method, dst } => {
            s1[dst] = reduce_poly_lanes(all_v4, num_v4, active_lanes, src, method);
        }
        DecodedOp::StateReadS1 { slot, offset, dst } => s1[dst] = states[slot].data[offset],
        DecodedOp::StateWriteS1 { slot, offset, src } => states[slot].data[offset] = s1[src],
        DecodedOp::StateIndexReadS1 {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => {
            let k = (math::floor_s(s1[idx]) as isize).clamp(0, (max_len - 1) as isize) as usize;
            s1[dst] = states[slot].data[base + k];
        }
        DecodedOp::StateIndexWriteS1 {
            slot,
            base,
            max_len,
            idx,
            src,
        } => {
            let k = (math::floor_s(s1[idx]) as isize).clamp(0, (max_len - 1) as isize) as usize;
            states[slot].data[base + k] = s1[src];
        }
        DecodedOp::NoiseBipolarS1 { slot, offset, dst } => {
            let raw_bits = states[slot].data[offset].to_bits();
            let mut seed = if raw_bits == 0 {
                0x9E37_79B9_7F4A_7C15
            } else {
                raw_bits
            };
            s1[dst] = xorshift64_bipolar_s(&mut seed);
            states[slot].data[offset] = f64::from_bits(seed);
        }
        DecodedOp::UnaryS1 { kind, src, dst } => s1[dst] = eval_unary_s1(kind, s1[src]),
        DecodedOp::BinaryS1 {
            kind,
            lhs,
            rhs,
            dst,
        } => {
            s1[dst] = eval_binary_s1(kind, s1[lhs], s1[rhs]);
        }
        DecodedOp::TernaryS1 { kind, a, b, c, dst } => {
            s1[dst] = eval_ternary_s1(kind, s1[a], s1[b], s1[c]);
        }
        DecodedOp::SelectS1 {
            cmp,
            lhs,
            rhs,
            t,
            f,
            dst,
        } => {
            s1[dst] = eval_select_s1(cmp, s1[lhs], s1[rhs], s1[t], s1[f]);
        }
        DecodedOp::Solver(sop) => run_shared_solver(sop, num_v4, all_v4, s1, states, sctx),
        _ => {}
    }
}

fn run_shared_ops(
    ops: &[DecodedOp],
    active_lanes: usize,
    num_v4: usize,
    all_v4: &mut [F64x4],
    s1: &mut [f64],
    states: &mut [StateSlot],
    sctx: &mut SolverExecCtx<'_>,
) {
    let mut pc = 0;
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
            other => run_single_shared_op(other, active_lanes, num_v4, all_v4, s1, states, sctx),
        }
    }
}
