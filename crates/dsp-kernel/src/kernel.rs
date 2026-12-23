//! Program loading, parameters, modulation, state and frame scheduling around emitted segment code.

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use crate::math;
use crate::opcodes::*;
use crate::simd::F64x4;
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

#[derive(Clone, Debug)]
pub struct Segment {
    pub tick16: bool,
    pub poly: bool,
    pub guard_s1: Vec<usize>,
    pub guard_v4: Vec<usize>,
    pub prev_s1: Vec<u64>,
    pub prev_v4: Vec<u64>,
    pub initialized: bool,
    pub solvers: Vec<SolverOp>,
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

/// `(segment, v4 register base, group, idle lane bits, active lane bits)`.
pub type ProgramFn = extern "C" fn(u32, usize, u32, u32, u32);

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
    /// Constants read through memory, rewritten when a voice wakes.
    pub const_regs_v4: Vec<(usize, f64)>,
    pub modulated_params: Vec<ModulatedParam>,
    pub mod_depths: Vec<f64>,
    pub mod_activity: Vec<f64>,
    pub mod_smooth: Vec<F64x4>,
    pub regs_v4: Vec<F64x4>,
    pub regs_s1: Vec<f64>,
    pub state_slots: Vec<StateSlot>,
    pub state_keys: Vec<u64>,
    pub state_pool: BTreeMap<u64, Vec<f64>>,
    pub convolvers: Vec<StereoConvolverInstance>,
    pub convolver_keys: Vec<u64>,
    pub convolver_pool: BTreeMap<u64, StereoConvolverInstance>,
    pub fdn8_layout: crate::solvers::delays::Fdn8Layout,
    pub solver_arena: SolverArena,
    pub segments: Vec<Segment>,
    /// Emitted WASM entry point; `None` until the host installs code for the loaded program.
    pub program: Option<ProgramFn>,
    pub ext_targets: Vec<ExtStreamTarget>,
    pub ext_target_words: Vec<u32>,
    pub ext_stream: Vec<f64>,
    pub ext_frames: usize,
    pub watch_targets: Vec<ExtStreamTarget>,
    pub watch_target_words: Vec<u32>,
    pub watch_stream: Vec<f64>,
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
            TAPER_QUAD => self.min + norm_clamped * norm_clamped * (self.max - self.min),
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
            TAPER_QUAD => {
                F64x4::splat(self.min)
                    + norm_clamped * norm_clamped * F64x4::splat(self.max - self.min)
            }
            _ => F64x4::splat(self.min) + norm_clamped * F64x4::splat(self.max - self.min),
        };
        if self.round_int { y.round_js() } else { y }
    }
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
            const_regs_v4: Vec::new(),
            modulated_params: Vec::new(),
            mod_depths: Vec::new(),
            mod_activity: Vec::new(),
            mod_smooth: Vec::new(),
            regs_v4: Vec::new(),
            regs_s1: Vec::new(),
            state_slots: Vec::new(),
            state_keys: Vec::new(),
            state_pool: BTreeMap::new(),
            convolvers: Vec::new(),
            convolver_keys: Vec::new(),
            convolver_pool: BTreeMap::new(),
            fdn8_layout: crate::solvers::delays::compute_fdn8_layout(sr),
            solver_arena: SolverArena::default(),
            segments: Vec::new(),
            program: None,
            ext_targets: Vec::new(),
            ext_target_words: Vec::new(),
            ext_stream: Vec::new(),
            ext_frames: 0,
            watch_targets: Vec::new(),
            watch_target_words: Vec::new(),
            watch_stream: Vec::new(),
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
        for i in 0..target_count {
            let b = i * 3;
            if b + 2 >= self.ext_target_words.len() {
                break;
            }
            let kind = self.ext_target_words[b] as u8;
            let target = self.ext_target_words[b + 1] as usize;
            let sub = self.ext_target_words[b + 2] as usize;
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
        let Some(const_regs) = parse_const_regs(&mut cur, consts, &bounds) else {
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
        self.const_regs_v4.clear();
        for &(is_v4, reg, val) in &const_regs {
            if is_v4 {
                self.const_regs_v4.push((reg, val));
                for g in 0..num_groups {
                    self.regs_v4[g * num_v4 + reg] = F64x4::splat(val);
                }
            } else {
                self.regs_s1[reg] = val;
            }
        }
        self.state_slots = state_slots;
        self.state_keys = state_keys;
        self.convolvers = convolvers;
        self.convolver_keys = convolver_keys;
        self.solver_arena = solver_arena;
        self.segments = segments;
        self.program = None;
        self.ext_targets.clear();
        self.ext_frames = 0;
        self.watch_targets.clear();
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
        let nv4 = self.num_v4_per_group;
        for g in 0..self.num_groups {
            let newly_awake = ((prev & !idle_mask) >> (g * 4)) & 0xf;
            if newly_awake == 0 {
                continue;
            }
            let regs = &mut self.regs_v4[g * nv4..(g + 1) * nv4];
            for &(reg, val) in &self.const_regs_v4 {
                regs[reg] = F64x4::splat(val);
            }
            for &p_idx in &self.static_params {
                let spec = self.param_specs[p_idx];
                if spec.is_v4 {
                    regs[spec.out_reg] = F64x4::splat(self.actual_params[p_idx]);
                }
            }
        }
    }

    fn eval_modulated_params(&mut self) {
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
                let group_lanes = self.active_lanes.saturating_sub(g * 4).min(4);
                let valid_bits = ((1u32 << group_lanes) - 1) as u8;
                let idle_bits = ((self.lane_idle_mask >> (g * 4)) as u8) & valid_bits;
                if spec.is_v4 && idle_bits == valid_bits {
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

    pub fn set_program(&mut self, program: ProgramFn) {
        self.program = Some(program);
    }

    fn begin_render(&mut self, frames: usize) {
        if self.out_l.len() < frames {
            self.out_l.resize(frames, 0.0);
            self.out_r.resize(frames, 0.0);
            self.out_l_f64.resize(frames, 0.0);
            self.out_r_f64.resize(frames, 0.0);
        }
        let watched = self.watch_targets.len().saturating_mul(frames);
        if self.watch_stream.len() < watched {
            self.watch_stream.resize(watched, 0.0);
        }
        for i in 0..self.static_params.len() {
            let p_idx = self.static_params[i];
            if self.use_lane_baseline[p_idx] != 0 {
                self.refresh_single_param_register(p_idx);
            }
        }
    }

    /// Applies host inputs and modulation; returns whether control-rate segments are due.
    fn begin_frame(&mut self, frame: usize) -> bool {
        self.apply_ext_frame(frame);
        let is_tick = self.param_dirty || (self.frame_counter & 63) == 0;
        self.param_dirty = false;
        if !self.modulated_params.is_empty() {
            self.eval_modulated_params();
        }
        is_tick
    }

    /// Returns `Some(is_poly)` when segment `idx` must run this frame.
    fn segment_due(&mut self, idx: usize, is_tick: bool) -> Option<bool> {
        let seg = &mut self.segments[idx];
        let due = !seg.tick16
            || ((is_tick || !seg.initialized)
                && should_run_tick_segment(
                    seg,
                    &self.regs_s1,
                    &self.regs_v4,
                    self.num_groups,
                    self.num_v4_per_group,
                ));
        due.then_some(seg.poly)
    }

    /// Register base, idle bits and active bits for a voice group, or `None` when it is asleep.
    fn group_call(&mut self, group: usize) -> Option<(usize, u32, u32)> {
        let idle = (self.lane_idle_mask >> (group * 4)) & 0xf;
        let lanes = self.active_lanes.saturating_sub(group * 4).min(4);
        let active = ((1_u32 << lanes) - 1) & !idle;
        if active == 0 {
            return None;
        }
        let base = self.regs_v4[group * self.num_v4_per_group..].as_mut_ptr();
        Some((base as usize, idle, active))
    }

    pub fn solve(&mut self, seg: usize, solver: usize, group: usize, active_mask: u8) {
        let nv4 = self.num_v4_per_group;
        let seg = &self.segments[seg];
        let op = seg.solvers[solver];
        with_slabs_read(|slab_store| {
            let mut ctx = SolverExecCtx {
                sr: self.sample_rate,
                frame_counter: self.frame_counter,
                active_lanes: self.active_lanes,
                fdn8_layout: &self.fdn8_layout,
                arena: &self.solver_arena,
                slabs: &slab_store.slabs,
                slab_gens: &slab_store.slab_gens,
                convolvers: &mut self.convolvers,
            };
            if seg.poly {
                let v4 = &mut self.regs_v4[group * nv4..(group + 1) * nv4];
                run_poly_solver(
                    op,
                    group,
                    active_mask,
                    v4,
                    &self.regs_s1,
                    &mut self.state_slots,
                    &mut ctx,
                );
            } else {
                run_shared_solver(
                    op,
                    nv4,
                    &self.regs_v4,
                    &mut self.regs_s1,
                    &mut self.state_slots,
                    &mut ctx,
                );
            }
        });
    }

    pub fn reduce_voices(&self, reg: usize, method: u32) -> f64 {
        reduce_poly_lanes(
            &self.regs_v4,
            self.num_v4_per_group,
            self.active_lanes,
            reg,
            method,
        )
    }

    fn end_frame(&mut self, frame: usize) {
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
                            .get(g * self.num_v4_per_group + wt.target)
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

/// Renders `frames` samples. Emitted code calls back into the kernel for solvers, so no Rust borrow
/// of the instance is held across a program call.
///
/// # Safety
/// `ptr` must be a valid `KernelInstance` pointer with no outstanding references.
pub unsafe fn render(ptr: *mut KernelInstance, frames: usize) {
    let (program, segments, groups) = {
        let inst = unsafe { &mut *ptr };
        inst.begin_render(frames);
        (inst.program, inst.segments.len(), inst.num_groups)
    };
    for frame in 0..frames {
        let is_tick = unsafe { &mut *ptr }.begin_frame(frame);
        if let Some(run) = program {
            for seg in 0..segments {
                match unsafe { &mut *ptr }.segment_due(seg, is_tick) {
                    Some(false) => run(seg as u32, 0, 0, 0, 1),
                    Some(true) => {
                        for group in 0..groups {
                            let call = unsafe { &mut *ptr }.group_call(group);
                            if let Some((base, idle, active)) = call {
                                run(seg as u32, base, group as u32, idle, active);
                            }
                        }
                    }
                    None => {}
                }
            }
        }
        unsafe { &mut *ptr }.end_frame(frame);
    }
    unsafe { &mut *ptr }.ext_frames = 0;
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
        let solver_count = cur.next_usize()?;
        let mut solvers = Vec::with_capacity(solver_count);
        for _ in 0..solver_count {
            let op = cur.next_u32()?;
            solvers.push(decode_solver_op(op, poly, cur, b, consts, 256, arena)?);
        }
        segments.push(Segment {
            tick16,
            poly,
            prev_s1: vec![0; guard_s1.len()],
            prev_v4: vec![0; guard_v4.len() * num_groups * 4],
            guard_s1,
            guard_v4,
            initialized: false,
            solvers,
        });
    }
    Some(segments)
}

fn parse_const_regs(
    cur: &mut WordCursor<'_>,
    consts: &[f64],
    b: &Bounds,
) -> Option<Vec<(bool, usize, f64)>> {
    let count = cur.next_usize()?;
    let mut regs = Vec::with_capacity(count);
    for _ in 0..count {
        let is_v4 = cur.next_u32()? != 0;
        let raw = cur.next_usize()?;
        let reg = if is_v4 {
            b.check_v4(raw)?
        } else {
            b.check_s1(raw)?
        };
        regs.push((is_v4, reg, consts[b.check_const(cur.next_usize()?)?]));
    }
    Some(regs)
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
        for op in &seg.solvers {
            if let SolverOp::FftConvolver { conv_idx, .. } = *op {
                let needed = if seg.poly {
                    conv_idx.saturating_add(active_lanes)
                } else {
                    conv_idx.saturating_add(1)
                };
                if needed > convolvers.len() {
                    return None;
                }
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
