//! Load-time precompiled L1 stack-register micro-executor for scalar recurrences (`CompiledRec`)
//! and flattened unrolled `4 x F64x4` (`8 x f64x2`) SIMD vector batches (`FlatVecOp`).

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use crate::math;
use crate::opt::{BLK, OpAccess, inspect_op};
pub use crate::simd::F64x4;

#[inline(always)]
pub(crate) fn is_uniform_blk(blk: &[f64; BLK]) -> bool {
    let first = blk[0].to_bits();
    blk.iter().all(|v| v.to_bits() == first)
}
use crate::simd::xorshift64_bipolar_s;
use crate::solvers::{SolverArena, SolverOp, delays, routing, split_two_mut_and_ref};
use crate::vm::{
    BinaryKind, CmpKind, DecodedOp, StateSlot, TernaryKind, UnaryKind, eval_binary_s1,
    eval_binary_v4, eval_select_v4, eval_ternary_v4, eval_unary_s1, eval_unary_v4, should_jump_le,
};

pub const MAX_REC_LOCALS: usize = 224;
pub const MAX_REC_SEEDS: usize = 16;

#[derive(Clone, Copy, Debug)]
pub struct RecExtIo {
    pub poly: bool,
    pub reg: u16,
    pub loc: u16,
}

#[derive(Clone, Copy, Debug)]
pub struct HoistedScalarState {
    pub poly: bool,
    pub slot: u16,
    pub offset: u16,
    pub loc: u16,
    pub written: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct HoistedRngSeed {
    pub poly: bool,
    pub slot: u16,
    pub offset: u16,
    pub seed_idx: u8,
}

#[derive(Clone, Copy, Debug)]
pub enum RecOp {
    Const {
        dst: u16,
        val: f64,
    },
    Move {
        src: u16,
        dst: u16,
    },
    Neg {
        src: u16,
        dst: u16,
    },
    Abs {
        src: u16,
        dst: u16,
    },
    UnaryMath {
        kind: UnaryKind,
        src: u16,
        dst: u16,
    },
    Add {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    Sub {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    Mul {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    Div {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    Min {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    Max {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    RemEuclid {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    Pow {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    Fma {
        a: u16,
        b: u16,
        c: u16,
        dst: u16,
    },
    Clamp {
        a: u16,
        b: u16,
        c: u16,
        dst: u16,
    },
    Lerp {
        a: u16,
        b: u16,
        c: u16,
        dst: u16,
    },
    CmpGt01 {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    CmpLt01 {
        lhs: u16,
        rhs: u16,
        dst: u16,
    },
    SelectEq {
        lhs: u16,
        rhs: u16,
        t: u16,
        f: u16,
        dst: u16,
    },
    SelectNe {
        lhs: u16,
        rhs: u16,
        t: u16,
        f: u16,
        dst: u16,
    },
    SelectLt {
        lhs: u16,
        rhs: u16,
        t: u16,
        f: u16,
        dst: u16,
    },
    SelectLe {
        lhs: u16,
        rhs: u16,
        t: u16,
        f: u16,
        dst: u16,
    },
    SelectGt {
        lhs: u16,
        rhs: u16,
        t: u16,
        f: u16,
        dst: u16,
    },
    SelectGe {
        lhs: u16,
        rhs: u16,
        t: u16,
        f: u16,
        dst: u16,
    },
    TableLerp {
        slot: u16,
        offset: u32,
        len: u32,
        pos: u16,
        dst: u16,
    },
    PiecewiseCurve {
        slot: u16,
        count: u16,
        x: u16,
        dst: u16,
    },
    ChordArp {
        idx: u16,
        oct: u16,
        rep: u16,
        inh: u16,
        tick: u16,
        rst: u16,
        d_res: u16,
        d_pit: u16,
        d_vel: u16,
    },
    LoadRawStateS1 {
        slot: u16,
        offset: u16,
        dst: u16,
    },
    StoreRawStateS1 {
        slot: u16,
        offset: u16,
        src: u16,
    },
    StateIdxRead {
        slot: u16,
        base: u32,
        max_len: u32,
        idx: u16,
        dst: u16,
    },
    StateIdxWrite {
        slot: u16,
        base: u32,
        max_len: u32,
        idx: u16,
        src: u16,
    },
    Noise {
        seed_idx: u8,
        dst: u16,
    },
    JumpIfLe {
        lhs: u16,
        rhs: u16,
        skip: u16,
    },
    Jump {
        skip: u16,
    },
}

#[derive(Clone, Debug)]
pub struct CompiledRec {
    pub has_v4_ops: bool,
    pub raw_s1_slots: Vec<u16>,
    pub const_inits: Vec<(u16, f64)>,
    pub voice_idx_locs: Vec<u16>,
    pub hoisted_states: Vec<HoistedScalarState>,
    pub hoisted_seeds: Vec<HoistedRngSeed>,
    pub ext_ins: Vec<RecExtIo>,
    pub fast_outs: Vec<RecExtIo>,
    pub full_outs: Vec<RecExtIo>,
    pub ops: Vec<RecOp>,
}

struct LocTable {
    map: BTreeMap<(bool, usize), u16>,
    const_vals: BTreeMap<u16, f64>,
    next_loc: u16,
}

impl LocTable {
    fn new() -> Self {
        Self {
            map: BTreeMap::new(),
            const_vals: BTreeMap::new(),
            next_loc: 0,
        }
    }

    fn alloc_anon(&mut self) -> Option<u16> {
        if (self.next_loc as usize) >= MAX_REC_LOCALS {
            return None;
        }
        let id = self.next_loc;
        self.next_loc += 1;
        Some(id)
    }

    fn reg(&mut self, poly: bool, r: usize) -> Option<u16> {
        if let Some(&id) = self.map.get(&(poly, r)) {
            return Some(id);
        }
        let id = self.alloc_anon()?;
        self.map.insert((poly, r), id);
        Some(id)
    }
}

fn patch_rec_jumps(raw_ops: &mut [RecOp], jump_targets: &[(usize, usize)]) -> Option<()> {
    for &(raw_src, raw_tgt) in jump_targets {
        if raw_tgt < raw_src + 1 {
            return None;
        }
        let skip = u16::try_from(raw_tgt - (raw_src + 1)).ok()?;
        match &mut raw_ops[raw_src] {
            RecOp::JumpIfLe { skip: s, .. } | RecOp::Jump { skip: s } => *s = skip,
            _ => return None,
        }
    }
    Some(())
}

fn make_select_rec_op(
    cmp: CmpKind,
    lhs: u16,
    rhs: u16,
    t: u16,
    f: u16,
    dst: u16,
    const_vals: &BTreeMap<u16, f64>,
) -> RecOp {
    let is_01 =
        const_vals.get(&t).copied() == Some(1.0) && const_vals.get(&f).copied() == Some(0.0);
    match cmp {
        CmpKind::Gt if is_01 => RecOp::CmpGt01 { lhs, rhs, dst },
        CmpKind::Lt if is_01 => RecOp::CmpLt01 { lhs, rhs, dst },
        CmpKind::Eq => RecOp::SelectEq {
            lhs,
            rhs,
            t,
            f,
            dst,
        },
        CmpKind::Ne => RecOp::SelectNe {
            lhs,
            rhs,
            t,
            f,
            dst,
        },
        CmpKind::Lt => RecOp::SelectLt {
            lhs,
            rhs,
            t,
            f,
            dst,
        },
        CmpKind::Le => RecOp::SelectLe {
            lhs,
            rhs,
            t,
            f,
            dst,
        },
        CmpKind::Gt => RecOp::SelectGt {
            lhs,
            rhs,
            t,
            f,
            dst,
        },
        CmpKind::Ge => RecOp::SelectGe {
            lhs,
            rhs,
            t,
            f,
            dst,
        },
    }
}

fn make_binary_rec_op(kind: BinaryKind, lhs: u16, rhs: u16, dst: u16) -> RecOp {
    match kind {
        BinaryKind::Add => RecOp::Add { lhs, rhs, dst },
        BinaryKind::Sub => RecOp::Sub { lhs, rhs, dst },
        BinaryKind::Mul => RecOp::Mul { lhs, rhs, dst },
        BinaryKind::Div => RecOp::Div { lhs, rhs, dst },
        BinaryKind::Min => RecOp::Min { lhs, rhs, dst },
        BinaryKind::Max => RecOp::Max { lhs, rhs, dst },
        BinaryKind::RemEuclid => RecOp::RemEuclid { lhs, rhs, dst },
        BinaryKind::Pow => RecOp::Pow { lhs, rhs, dst },
    }
}

fn make_unary_rec_op(kind: UnaryKind, src: u16, dst: u16) -> RecOp {
    match kind {
        UnaryKind::Move => RecOp::Move { src, dst },
        UnaryKind::Neg => RecOp::Neg { src, dst },
        UnaryKind::Abs => RecOp::Abs { src, dst },
        other => RecOp::UnaryMath {
            kind: other,
            src,
            dst,
        },
    }
}

fn make_ternary_rec_op(kind: TernaryKind, a: u16, b: u16, c: u16, dst: u16) -> RecOp {
    match kind {
        TernaryKind::Fma => RecOp::Fma { a, b, c, dst },
        TernaryKind::Clamp => RecOp::Clamp { a, b, c, dst },
        TernaryKind::Lerp => RecOp::Lerp { a, b, c, dst },
    }
}

struct RecBuildCtx<'a> {
    locs: LocTable,
    arena: &'a SolverArena,
    indexed_slots: &'a [usize],
    write_counts: &'a BTreeMap<(bool, usize), usize>,
    hoisted_map: &'a BTreeMap<(bool, usize, usize), u16>,
    seed_map: BTreeMap<(bool, usize, usize), u8>,
    hoisted_seeds: Vec<HoistedRngSeed>,
    const_inits: Vec<(u16, f64)>,
    voice_idx_locs: Vec<u16>,
    raw_ops: Vec<RecOp>,
    jump_targets: Vec<(usize, usize)>,
    has_v4_ops: bool,
    raw_s1_slots: Vec<u16>,
}

impl<'a> RecBuildCtx<'a> {
    fn emit_const_or_splat(&mut self, op: DecodedOp, in_jump: bool) -> Option<bool> {
        match op {
            DecodedOp::ConstV4 { dst, val } | DecodedOp::ConstS1 { dst, val } => {
                let poly = matches!(op, DecodedOp::ConstV4 { .. });
                let d = self.locs.reg(poly, dst)?;
                if !in_jump && self.write_counts.get(&(poly, dst)).copied().unwrap_or(0) == 1 {
                    self.const_inits.push((d, val));
                    self.locs.const_vals.insert(d, val);
                } else {
                    self.raw_ops.push(RecOp::Const { dst: d, val });
                }
                Some(true)
            }
            DecodedOp::VoiceIndexV4 { dst } => {
                self.has_v4_ops = true;
                let d = self.locs.reg(true, dst)?;
                if !in_jump && self.write_counts.get(&(true, dst)).copied().unwrap_or(0) == 1 {
                    self.voice_idx_locs.push(d);
                    Some(true)
                } else {
                    None
                }
            }
            DecodedOp::SplatS1ToV4 { src, dst } => {
                let s = self.locs.reg(false, src)?;
                let d = self.locs.reg(true, dst)?;
                self.raw_ops.push(RecOp::Move { src: s, dst: d });
                Some(true)
            }
            _ => Some(false),
        }
    }

    fn emit_state_or_noise(&mut self, op: DecodedOp) -> Option<bool> {
        match op {
            DecodedOp::StateReadV4 { slot, offset, dst }
            | DecodedOp::StateReadS1 { slot, offset, dst } => {
                let poly = matches!(op, DecodedOp::StateReadV4 { .. });
                let d = self.locs.reg(poly, dst)?;
                if let Some(&st_loc) = self.hoisted_map.get(&(poly, slot, offset)) {
                    self.raw_ops.push(RecOp::Move {
                        src: st_loc,
                        dst: d,
                    });
                    Some(true)
                } else if !poly {
                    let s_u16 = u16::try_from(slot).ok()?;
                    if !self.raw_s1_slots.contains(&s_u16) {
                        self.raw_s1_slots.push(s_u16);
                    }
                    self.raw_ops.push(RecOp::LoadRawStateS1 {
                        slot: s_u16,
                        offset: u16::try_from(offset).ok()?,
                        dst: d,
                    });
                    Some(true)
                } else {
                    None
                }
            }
            DecodedOp::StateWriteV4 { slot, offset, src }
            | DecodedOp::StateWriteS1 { slot, offset, src } => {
                let poly = matches!(op, DecodedOp::StateWriteV4 { .. });
                let s = self.locs.reg(poly, src)?;
                if let Some(&st_loc) = self.hoisted_map.get(&(poly, slot, offset)) {
                    self.raw_ops.push(RecOp::Move {
                        src: s,
                        dst: st_loc,
                    });
                    Some(true)
                } else if !poly {
                    self.raw_ops.push(RecOp::StoreRawStateS1 {
                        slot: u16::try_from(slot).ok()?,
                        offset: u16::try_from(offset).ok()?,
                        src: s,
                    });
                    Some(true)
                } else {
                    None
                }
            }
            DecodedOp::StateIndexReadV4 {
                slot,
                base,
                max_len,
                idx,
                dst,
            }
            | DecodedOp::StateIndexReadS1 {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let poly = matches!(op, DecodedOp::StateIndexReadV4 { .. });
                let ix = self.locs.reg(poly, idx)?;
                let d = self.locs.reg(poly, dst)?;
                let s_u16 = u16::try_from(slot).ok()?;
                if !poly && !self.raw_s1_slots.contains(&s_u16) {
                    self.raw_s1_slots.push(s_u16);
                }
                self.raw_ops.push(RecOp::StateIdxRead {
                    slot: s_u16,
                    base: u32::try_from(base).ok()?,
                    max_len: u32::try_from(max_len).ok()?,
                    idx: ix,
                    dst: d,
                });
                Some(true)
            }
            DecodedOp::StateIndexWriteS1 {
                slot,
                base,
                max_len,
                idx,
                src,
            } => {
                let ix = self.locs.reg(false, idx)?;
                let s = self.locs.reg(false, src)?;
                self.raw_ops.push(RecOp::StateIdxWrite {
                    slot: u16::try_from(slot).ok()?,
                    base: u32::try_from(base).ok()?,
                    max_len: u32::try_from(max_len).ok()?,
                    idx: ix,
                    src: s,
                });
                Some(true)
            }
            DecodedOp::NoiseBipolarV4 { slot, offset, dst }
            | DecodedOp::NoiseBipolarS1 { slot, offset, dst } => {
                if self.indexed_slots.contains(&slot) {
                    return None;
                }
                let poly = matches!(op, DecodedOp::NoiseBipolarV4 { .. });
                let d = self.locs.reg(poly, dst)?;
                let s_idx = if let Some(&existing) = self.seed_map.get(&(poly, slot, offset)) {
                    existing
                } else {
                    if self.hoisted_seeds.len() >= MAX_REC_SEEDS {
                        return None;
                    }
                    let id = self.hoisted_seeds.len() as u8;
                    self.seed_map.insert((poly, slot, offset), id);
                    self.hoisted_seeds.push(HoistedRngSeed {
                        poly,
                        slot: u16::try_from(slot).ok()?,
                        offset: u16::try_from(offset).ok()?,
                        seed_idx: id,
                    });
                    id
                };
                self.raw_ops.push(RecOp::Noise {
                    seed_idx: s_idx,
                    dst: d,
                });
                Some(true)
            }
            _ => Some(false),
        }
    }

    fn emit_alu_or_jump(
        &mut self,
        op: DecodedOp,
        i: usize,
        slice_len: usize,
        inside_jump_until: &mut usize,
    ) -> Option<()> {
        match op {
            DecodedOp::UnaryV4 { kind, src, dst } | DecodedOp::UnaryS1 { kind, src, dst } => {
                let poly = matches!(op, DecodedOp::UnaryV4 { .. });
                let s = self.locs.reg(poly, src)?;
                let d = self.locs.reg(poly, dst)?;
                self.raw_ops.push(make_unary_rec_op(kind, s, d));
            }
            DecodedOp::BinaryV4 {
                kind,
                lhs,
                rhs,
                dst,
            }
            | DecodedOp::BinaryS1 {
                kind,
                lhs,
                rhs,
                dst,
            } => {
                let poly = matches!(op, DecodedOp::BinaryV4 { .. });
                let l = self.locs.reg(poly, lhs)?;
                let r = self.locs.reg(poly, rhs)?;
                let d = self.locs.reg(poly, dst)?;
                self.raw_ops.push(make_binary_rec_op(kind, l, r, d));
            }
            DecodedOp::TernaryV4 { kind, a, b, c, dst }
            | DecodedOp::TernaryS1 { kind, a, b, c, dst } => {
                let poly = matches!(op, DecodedOp::TernaryV4 { .. });
                let la = self.locs.reg(poly, a)?;
                let lb = self.locs.reg(poly, b)?;
                let lc = self.locs.reg(poly, c)?;
                let d = self.locs.reg(poly, dst)?;
                self.raw_ops.push(make_ternary_rec_op(kind, la, lb, lc, d));
            }
            DecodedOp::SelectV4 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            }
            | DecodedOp::SelectS1 {
                cmp,
                lhs,
                rhs,
                t,
                f,
                dst,
            } => {
                let poly = matches!(op, DecodedOp::SelectV4 { .. });
                let l = self.locs.reg(poly, lhs)?;
                let r = self.locs.reg(poly, rhs)?;
                let lt = self.locs.reg(poly, t)?;
                let lf = self.locs.reg(poly, f)?;
                let d = self.locs.reg(poly, dst)?;
                let rop = make_select_rec_op(cmp, l, r, lt, lf, d, &self.locs.const_vals);
                self.raw_ops.push(rop);
            }
            DecodedOp::JumpIfLeS1 { lhs, rhs, skip } => {
                let tgt = i + 1 + skip;
                if tgt > slice_len {
                    return None;
                }
                *inside_jump_until = (*inside_jump_until).max(tgt);
                let l = self.locs.reg(false, lhs)?;
                let r = self.locs.reg(false, rhs)?;
                let raw_idx = self.raw_ops.len();
                self.raw_ops.push(RecOp::JumpIfLe {
                    lhs: l,
                    rhs: r,
                    skip: 0,
                });
                self.jump_targets.push((raw_idx, tgt));
            }
            DecodedOp::Jump { skip } => {
                let tgt = i + 1 + skip;
                if tgt > slice_len {
                    return None;
                }
                *inside_jump_until = (*inside_jump_until).max(tgt);
                let raw_idx = self.raw_ops.len();
                self.raw_ops.push(RecOp::Jump { skip: 0 });
                self.jump_targets.push((raw_idx, tgt));
            }
            DecodedOp::Solver(sop) => self.emit_solver_rec_op(sop)?,
            _ => return None,
        }
        Some(())
    }

    fn emit_solver_rec_op(&mut self, sop: SolverOp) -> Option<()> {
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
                let poly = matches!(sop, SolverOp::TableLerpV4 { .. });
                let p = self.locs.reg(poly, pos)?;
                let d = self.locs.reg(poly, dst)?;
                self.raw_ops.push(RecOp::TableLerp {
                    slot: u16::try_from(table_slot).ok()?,
                    offset: u32::try_from(offset).ok()?,
                    len: u32::try_from(len).ok()?,
                    pos: p,
                    dst: d,
                });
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
                let poly = matches!(sop, SolverOp::PiecewiseCurveV4 { .. });
                let lx = self.locs.reg(poly, x)?;
                let d = self.locs.reg(poly, dst)?;
                self.raw_ops.push(RecOp::PiecewiseCurve {
                    slot: u16::try_from(table_slot).ok()?,
                    count: u16::try_from(count).ok()?,
                    x: lx,
                    dst: d,
                });
            }
            SolverOp::ChordArpS1(idx) => {
                let c = self.arena.chord_arps[idx];
                let oct = self.locs.reg(false, c.octaves_reg)?;
                let rep = self.locs.reg(false, c.repeats_reg)?;
                let inh = self.locs.reg(false, c.inherit_reg)?;
                let tick = self.locs.reg(false, c.tick_reg)?;
                let rst = self.locs.reg(false, c.reset_reg)?;
                let d_res = self.locs.reg(false, c.dst_res)?;
                let d_pit = self.locs.reg(false, c.dst_pitch)?;
                let d_vel = self.locs.reg(false, c.dst_vel)?;
                self.raw_ops.push(RecOp::ChordArp {
                    idx: u16::try_from(idx).ok()?,
                    oct,
                    rep,
                    inh,
                    tick,
                    rst,
                    d_res,
                    d_pit,
                    d_vel,
                });
            }
            _ => return None,
        }
        Some(())
    }
}

struct SliceStateMeta {
    has_v4_ops: bool,
    indexed_slots: Vec<usize>,
    write_counts: BTreeMap<(bool, usize), usize>,
    state_writes: BTreeMap<(bool, usize, usize), bool>,
}

fn scan_slice_state_metadata(slice: &[DecodedOp], arena: &SolverArena) -> SliceStateMeta {
    let mut indexed_slots: Vec<usize> = Vec::new();
    let mut write_counts: BTreeMap<(bool, usize), usize> = BTreeMap::new();
    let mut state_writes: BTreeMap<(bool, usize, usize), bool> = BTreeMap::new();
    let mut has_v4_ops = false;
    let mut acc = OpAccess::default();

    for &op in slice {
        inspect_op(op, arena, &mut acc);
        has_v4_ops |= !acc.r_v4.is_empty() || !acc.w_v4.is_empty();
        for &r in &acc.w_s1 {
            *write_counts.entry((false, r)).or_default() += 1;
        }
        for &r in &acc.w_v4 {
            *write_counts.entry((true, r)).or_default() += 1;
        }
        match op {
            DecodedOp::StateIndexReadV4 { slot, .. }
            | DecodedOp::StateIndexReadS1 { slot, .. }
            | DecodedOp::StateIndexWriteS1 { slot, .. } => {
                if !indexed_slots.contains(&slot) {
                    indexed_slots.push(slot);
                }
            }
            DecodedOp::Solver(_) => {
                for &s in acc.r_st.iter().chain(acc.w_st.iter()) {
                    if !indexed_slots.contains(&s) {
                        indexed_slots.push(s);
                    }
                }
            }
            DecodedOp::StateReadV4 { slot, offset, .. } => {
                state_writes.entry((true, slot, offset)).or_insert(false);
            }
            DecodedOp::StateWriteV4 { slot, offset, .. } => {
                state_writes.insert((true, slot, offset), true);
            }
            DecodedOp::StateReadS1 { slot, offset, .. } => {
                state_writes.entry((false, slot, offset)).or_insert(false);
            }
            DecodedOp::StateWriteS1 { slot, offset, .. } => {
                state_writes.insert((false, slot, offset), true);
            }
            _ => {}
        }
    }
    SliceStateMeta {
        has_v4_ops,
        indexed_slots,
        write_counts,
        state_writes,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn try_compile_recurrence(
    all_ops: &[DecodedOp],
    start: usize,
    end: usize,
    arena: &SolverArena,
    live_after_s1: &[bool],
    live_after_v4: &[bool],
) -> Option<CompiledRec> {
    let slice = &all_ops[start..=end];
    let SliceStateMeta {
        has_v4_ops: has_v4_init,
        indexed_slots,
        write_counts,
        state_writes,
    } = scan_slice_state_metadata(slice, arena);
    let mut locs = LocTable::new();
    let mut hoisted_map: BTreeMap<(bool, usize, usize), u16> = BTreeMap::new();
    let mut hoisted_states: Vec<HoistedScalarState> = Vec::new();
    for (&(poly, slot, offset), &written) in &state_writes {
        if indexed_slots.contains(&slot) {
            if poly {
                return None;
            }
            continue;
        }
        if !poly && !written {
            continue;
        }
        let loc = locs.alloc_anon()?;
        hoisted_map.insert((poly, slot, offset), loc);
        hoisted_states.push(HoistedScalarState {
            poly,
            slot: u16::try_from(slot).ok()?,
            offset: u16::try_from(offset).ok()?,
            loc,
            written,
        });
    }

    let mut bctx = RecBuildCtx {
        locs,
        arena,
        indexed_slots: &indexed_slots,
        write_counts: &write_counts,
        hoisted_map: &hoisted_map,
        seed_map: BTreeMap::new(),
        hoisted_seeds: Vec::new(),
        const_inits: Vec::new(),
        voice_idx_locs: Vec::new(),
        raw_ops: Vec::with_capacity(slice.len()),
        jump_targets: Vec::new(),
        has_v4_ops: has_v4_init,
        raw_s1_slots: Vec::new(),
    };

    let mut wrote_so_far: BTreeMap<(bool, usize), bool> = BTreeMap::new();
    let mut ext_in_set: BTreeMap<(bool, usize), u16> = BTreeMap::new();
    let mut ext_out_set: BTreeMap<(bool, usize), u16> = BTreeMap::new();
    let mut orig_to_raw = vec![0_usize; slice.len() + 1];
    let mut inside_jump_until = 0_usize;
    let mut acc = OpAccess::default();

    for (i, &op) in slice.iter().enumerate() {
        orig_to_raw[i] = bctx.raw_ops.len();
        let in_jump = i < inside_jump_until;
        inspect_op(op, arena, &mut acc);
        for &r in &acc.r_s1 {
            let l = bctx.locs.reg(false, r)?;
            if !wrote_so_far.get(&(false, r)).copied().unwrap_or(false) {
                ext_in_set.entry((false, r)).or_insert(l);
            }
        }
        for &r in &acc.r_v4 {
            let l = bctx.locs.reg(true, r)?;
            if !wrote_so_far.get(&(true, r)).copied().unwrap_or(false) {
                ext_in_set.entry((true, r)).or_insert(l);
            }
        }
        for &r in &acc.w_s1 {
            let l = bctx.locs.reg(false, r)?;
            if !in_jump {
                wrote_so_far.insert((false, r), true);
            } else {
                ext_in_set.entry((false, r)).or_insert(l);
            }
            ext_out_set.insert((false, r), l);
        }
        for &r in &acc.w_v4 {
            let l = bctx.locs.reg(true, r)?;
            if !in_jump {
                wrote_so_far.insert((true, r), true);
            } else {
                ext_in_set.entry((true, r)).or_insert(l);
            }
            ext_out_set.insert((true, r), l);
        }

        if !bctx.emit_const_or_splat(op, in_jump)? && !bctx.emit_state_or_noise(op)? {
            bctx.emit_alu_or_jump(op, i, slice.len(), &mut inside_jump_until)?;
        }
    }
    orig_to_raw[slice.len()] = bctx.raw_ops.len();

    finalize_compiled_rec(
        bctx,
        hoisted_states,
        ext_in_set,
        ext_out_set,
        &orig_to_raw,
        live_after_s1,
        live_after_v4,
    )
}

#[allow(clippy::too_many_arguments)]
fn finalize_compiled_rec(
    mut bctx: RecBuildCtx<'_>,
    hoisted_states: Vec<HoistedScalarState>,
    ext_in_set: BTreeMap<(bool, usize), u16>,
    ext_out_set: BTreeMap<(bool, usize), u16>,
    orig_to_raw: &[usize],
    live_after_s1: &[bool],
    live_after_v4: &[bool],
) -> Option<CompiledRec> {
    let raw_jumps: Vec<(usize, usize)> = bctx
        .jump_targets
        .into_iter()
        .map(|(src_raw, orig_tgt)| (src_raw, orig_to_raw[orig_tgt]))
        .collect();
    patch_rec_jumps(&mut bctx.raw_ops, &raw_jumps)?;
    let ops = bctx.raw_ops;
    let out_entries: Vec<((bool, usize), u16)> = ext_out_set.into_iter().collect();

    let mut ext_ins = Vec::with_capacity(ext_in_set.len());
    for ((poly, r), loc) in ext_in_set {
        ext_ins.push(RecExtIo {
            poly,
            reg: u16::try_from(r).ok()?,
            loc,
        });
    }
    let mut fast_outs = Vec::new();
    let mut full_outs = Vec::with_capacity(out_entries.len());
    for ((poly, r), loc) in out_entries {
        let io = RecExtIo {
            poly,
            reg: u16::try_from(r).ok()?,
            loc,
        };
        full_outs.push(io);
        let live = if poly {
            live_after_v4.get(r).copied().unwrap_or(true)
        } else {
            live_after_s1.get(r).copied().unwrap_or(true)
        };
        if live {
            fast_outs.push(io);
        }
    }

    Some(CompiledRec {
        has_v4_ops: bctx.has_v4_ops,
        raw_s1_slots: bctx.raw_s1_slots,
        const_inits: bctx.const_inits,
        voice_idx_locs: bctx.voice_idx_locs,
        hoisted_states,
        hoisted_seeds: bctx.hoisted_seeds,
        ext_ins,
        fast_outs,
        full_outs,
        ops,
    })
}

#[inline(always)]
unsafe fn step_rec_alu_op(op: RecOp, loc: &mut [f64; MAX_REC_LOCALS]) -> bool {
    unsafe {
        match op {
            RecOp::Const { dst, val } => *loc.get_unchecked_mut(dst as usize) = val,
            RecOp::Move { src, dst } => {
                *loc.get_unchecked_mut(dst as usize) = *loc.get_unchecked(src as usize);
            }
            RecOp::Neg { src, dst } => {
                *loc.get_unchecked_mut(dst as usize) = -*loc.get_unchecked(src as usize);
            }
            RecOp::Abs { src, dst } => {
                *loc.get_unchecked_mut(dst as usize) = (*loc.get_unchecked(src as usize)).abs();
            }
            RecOp::UnaryMath { kind, src, dst } => {
                let v = eval_unary_s1(kind, *loc.get_unchecked(src as usize));
                *loc.get_unchecked_mut(dst as usize) = v;
            }
            RecOp::Add { lhs, rhs, dst } => {
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(lhs as usize) + *loc.get_unchecked(rhs as usize);
            }
            RecOp::Sub { lhs, rhs, dst } => {
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(lhs as usize) - *loc.get_unchecked(rhs as usize);
            }
            RecOp::Mul { lhs, rhs, dst } => {
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(lhs as usize) * *loc.get_unchecked(rhs as usize);
            }
            RecOp::Div { lhs, rhs, dst } => {
                let b = *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) = if b == 0.0 {
                    0.0
                } else {
                    *loc.get_unchecked(lhs as usize) / b
                };
            }
            RecOp::Min { lhs, rhs, dst } => {
                let a = *loc.get_unchecked(lhs as usize);
                let b = *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) = if a < b { a } else { b };
            }
            RecOp::Max { lhs, rhs, dst } => {
                let a = *loc.get_unchecked(lhs as usize);
                let b = *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) = if a > b { a } else { b };
            }
            RecOp::RemEuclid { lhs, rhs, dst } => {
                let v = eval_binary_s1(
                    BinaryKind::RemEuclid,
                    *loc.get_unchecked(lhs as usize),
                    *loc.get_unchecked(rhs as usize),
                );
                *loc.get_unchecked_mut(dst as usize) = v;
            }
            RecOp::Pow { lhs, rhs, dst } => {
                let v = math::pow_s(
                    *loc.get_unchecked(lhs as usize),
                    *loc.get_unchecked(rhs as usize),
                );
                *loc.get_unchecked_mut(dst as usize) = v;
            }
            RecOp::Fma { a, b, c, dst } => {
                *loc.get_unchecked_mut(dst as usize) = *loc.get_unchecked(a as usize)
                    * *loc.get_unchecked(b as usize)
                    + *loc.get_unchecked(c as usize);
            }
            RecOp::Clamp { a, b, c, dst } => {
                let v = (*loc.get_unchecked(a as usize)).clamp(
                    *loc.get_unchecked(b as usize),
                    *loc.get_unchecked(c as usize),
                );
                *loc.get_unchecked_mut(dst as usize) = v;
            }
            RecOp::Lerp { a, b, c, dst } => {
                let va = *loc.get_unchecked(a as usize);
                let vb = *loc.get_unchecked(b as usize);
                let vc = *loc.get_unchecked(c as usize);
                *loc.get_unchecked_mut(dst as usize) = if vc == 0.0 {
                    va
                } else if vc == 1.0 {
                    vb
                } else {
                    va + (vb - va) * vc
                };
            }
            _ => return false,
        }
        true
    }
}

#[inline(never)]
unsafe fn step_rec_misc_solver(
    op: RecOp,
    loc: &mut [f64; MAX_REC_LOCALS],
    seeds: &mut [u64; MAX_REC_SEEDS],
    states: &mut [StateSlot],
    arena: &SolverArena,
    pc: &mut usize,
) {
    unsafe {
        match op {
            RecOp::LoadRawStateS1 { slot, offset, dst } => {
                *loc.get_unchecked_mut(dst as usize) = states[slot as usize].data[offset as usize];
            }
            RecOp::StoreRawStateS1 { slot, offset, src } => {
                states[slot as usize].data[offset as usize] = *loc.get_unchecked(src as usize);
            }
            RecOp::StateIdxRead {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let k = (math::floor_s(*loc.get_unchecked(idx as usize)) as isize)
                    .clamp(0, (max_len as isize) - 1) as usize;
                *loc.get_unchecked_mut(dst as usize) =
                    states[slot as usize].data[(base as usize) + k];
            }
            RecOp::StateIdxWrite {
                slot,
                base,
                max_len,
                idx,
                src,
            } => {
                let k = (math::floor_s(*loc.get_unchecked(idx as usize)) as isize)
                    .clamp(0, (max_len as isize) - 1) as usize;
                states[slot as usize].data[(base as usize) + k] = *loc.get_unchecked(src as usize);
            }
            RecOp::TableLerp {
                slot,
                offset,
                len,
                pos,
                dst,
            } => {
                let s = offset as usize;
                let tbl = &states[slot as usize].data[s..s + (len as usize)];
                *loc.get_unchecked_mut(dst as usize) =
                    delays::table_lerp(tbl, *loc.get_unchecked(pos as usize));
            }
            RecOp::PiecewiseCurve {
                slot,
                count,
                x,
                dst,
            } => {
                let c = count as usize;
                let tbl = &states[slot as usize].data[..c * 3];
                *loc.get_unchecked_mut(dst as usize) =
                    delays::piecewise_curve(tbl, c, *loc.get_unchecked(x as usize));
            }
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
            } => {
                let d = arena.chord_arps[idx as usize];
                let (st, ev_pkt, notes) =
                    split_two_mut_and_ref(states, d.state_slot, d.event_slot, d.notes_slot);
                let (res, pitch, vel) = routing::step_chord_arp(
                    st,
                    notes,
                    ev_pkt,
                    d.order_mode,
                    d.latch,
                    d.retrigger,
                    *loc.get_unchecked(oct as usize),
                    *loc.get_unchecked(rep as usize),
                    *loc.get_unchecked(inh as usize),
                    *loc.get_unchecked(tick as usize) > 0.5,
                    *loc.get_unchecked(rst as usize) > 0.5,
                );
                *loc.get_unchecked_mut(d_res as usize) = res;
                *loc.get_unchecked_mut(d_pit as usize) = pitch;
                *loc.get_unchecked_mut(d_vel as usize) = vel;
            }
            RecOp::Noise { seed_idx, dst } => {
                let v = xorshift64_bipolar_s(seeds.get_unchecked_mut(seed_idx as usize));
                *loc.get_unchecked_mut(dst as usize) = v;
            }
            RecOp::JumpIfLe { lhs, rhs, skip } => {
                if should_jump_le(
                    *loc.get_unchecked(lhs as usize),
                    *loc.get_unchecked(rhs as usize),
                ) {
                    *pc += skip as usize;
                }
            }
            RecOp::Jump { skip } => *pc += skip as usize,
            _ => {}
        }
    }
}

#[inline(always)]
unsafe fn step_rec_select_or_misc(
    op: RecOp,
    loc: &mut [f64; MAX_REC_LOCALS],
    seeds: &mut [u64; MAX_REC_SEEDS],
    states: &mut [StateSlot],
    arena: &SolverArena,
    pc: &mut usize,
) {
    unsafe {
        match op {
            RecOp::CmpGt01 { lhs, rhs, dst } => {
                *loc.get_unchecked_mut(dst as usize) =
                    if *loc.get_unchecked(lhs as usize) > *loc.get_unchecked(rhs as usize) {
                        1.0
                    } else {
                        0.0
                    };
            }
            RecOp::CmpLt01 { lhs, rhs, dst } => {
                *loc.get_unchecked_mut(dst as usize) =
                    if *loc.get_unchecked(lhs as usize) < *loc.get_unchecked(rhs as usize) {
                        1.0
                    } else {
                        0.0
                    };
            }
            RecOp::SelectEq {
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                let c = *loc.get_unchecked(lhs as usize) == *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(if c { t } else { fv } as usize);
            }
            RecOp::SelectNe {
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                let c = *loc.get_unchecked(lhs as usize) != *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(if c { t } else { fv } as usize);
            }
            RecOp::SelectLt {
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                let c = *loc.get_unchecked(lhs as usize) < *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(if c { t } else { fv } as usize);
            }
            RecOp::SelectLe {
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                let c = *loc.get_unchecked(lhs as usize) <= *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(if c { t } else { fv } as usize);
            }
            RecOp::SelectGt {
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                let c = *loc.get_unchecked(lhs as usize) > *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(if c { t } else { fv } as usize);
            }
            RecOp::SelectGe {
                lhs,
                rhs,
                t,
                f: fv,
                dst,
            } => {
                let c = *loc.get_unchecked(lhs as usize) >= *loc.get_unchecked(rhs as usize);
                *loc.get_unchecked_mut(dst as usize) =
                    *loc.get_unchecked(if c { t } else { fv } as usize);
            }
            _ => step_rec_misc_solver(op, loc, seeds, states, arena, pc),
        }
    }
}

fn apply_kind2_frame(
    states: &mut [StateSlot],
    ext_kind2_cols: &[(usize, usize, usize)],
    ext_stride: usize,
    ext_stream: &[f64],
    ext_frames: usize,
    abs_frame: usize,
) {
    if abs_frame >= ext_frames || ext_kind2_cols.is_empty() || ext_stride == 0 {
        return;
    }
    let base = abs_frame * ext_stride;
    for &(col, target, sub) in ext_kind2_cols {
        if let Some(slot) = states.get_mut(target)
            && sub < slot.data.len()
        {
            slot.data[sub] = ext_stream[base + col];
        }
    }
}

fn init_rec_locals(
    rec: &CompiledRec,
    states: &[StateSlot],
    active_lane: usize,
    loc: &mut [f64; MAX_REC_LOCALS],
    seeds: &mut [u64; MAX_REC_SEEDS],
) {
    for &(l, val) in &rec.const_inits {
        unsafe { *loc.get_unchecked_mut(l as usize) = val };
    }
    let lane_f = active_lane as f64;
    for &l in &rec.voice_idx_locs {
        unsafe { *loc.get_unchecked_mut(l as usize) = lane_f };
    }
    for hs in &rec.hoisted_states {
        let st = &states[hs.slot as usize];
        let off = if hs.poly {
            active_lane * (st.group_stride >> 2) + (hs.offset as usize)
        } else {
            hs.offset as usize
        };
        unsafe { *loc.get_unchecked_mut(hs.loc as usize) = st.data[off] };
    }
    for rng in &rec.hoisted_seeds {
        let st = &states[rng.slot as usize];
        let off = if rng.poly {
            (rng.offset as usize) + active_lane
        } else {
            rng.offset as usize
        };
        let raw = st.data[off].to_bits();
        seeds[rng.seed_idx as usize] = if raw == 0 {
            if rng.poly {
                0x9E37_79B9_7F4A_7C15_u64.wrapping_add((active_lane as u64) * 2) | 1
            } else {
                0x9E37_79B9_7F4A_7C15_u64
            }
        } else {
            raw
        };
    }
}

fn flush_rec_states(
    rec: &CompiledRec,
    states: &mut [StateSlot],
    active_lane: usize,
    loc: &[f64; MAX_REC_LOCALS],
    seeds: &[u64; MAX_REC_SEEDS],
) {
    for hs in &rec.hoisted_states {
        if hs.written {
            let st = &mut states[hs.slot as usize];
            let off = if hs.poly {
                active_lane * (st.group_stride >> 2) + (hs.offset as usize)
            } else {
                hs.offset as usize
            };
            st.data[off] = unsafe { *loc.get_unchecked(hs.loc as usize) };
        }
    }
    for rng in &rec.hoisted_seeds {
        let st = &mut states[rng.slot as usize];
        let off = if rng.poly {
            (rng.offset as usize) + active_lane
        } else {
            rng.offset as usize
        };
        st.data[off] = f64::from_bits(seeds[rng.seed_idx as usize]);
    }
}

#[inline(always)]
unsafe fn exec_rec_ops_frame(
    ops: &[RecOp],
    loc: &mut [f64; MAX_REC_LOCALS],
    seeds: &mut [u64; MAX_REC_SEEDS],
    states: &mut [StateSlot],
    arena: &SolverArena,
) {
    let ops_len = ops.len();
    let mut pc = 0_usize;
    while pc < ops_len {
        let op = unsafe { *ops.get_unchecked(pc) };
        pc += 1;
        unsafe {
            if !step_rec_alu_op(op, loc) {
                step_rec_select_or_misc(op, loc, seeds, states, arena, &mut pc);
            }
        }
    }
}

pub struct RecBlockCtx<'a> {
    pub s1_blk: &'a mut [[f64; BLK]],
    pub v4_blk: &'a mut [[f64; BLK]],
    pub regs_v4: &'a [F64x4],
    pub states: &'a mut [StateSlot],
    pub arena: &'a SolverArena,
    pub ext_kind2_cols: &'a [(usize, usize, usize)],
    pub ext_kind2_slots: &'a [bool],
    pub ext_stride: usize,
    pub ext_stream: &'a [f64],
    pub ext_frames: usize,
    pub frame_start: usize,
    pub active_lane: usize,
    pub poly_sleeping: bool,
    pub full_commit: bool,
    pub has_kind2: bool,
}

pub fn exec_compiled_rec(
    rec: &CompiledRec,
    loc: &mut [f64; MAX_REC_LOCALS],
    seeds: &mut [u64; MAX_REC_SEEDS],
    ctx: &mut RecBlockCtx<'_>,
) -> bool {
    let poly_sleeping = ctx.poly_sleeping;
    let full_commit = ctx.full_commit;
    let active_lane = ctx.active_lane;
    if poly_sleeping && rec.has_v4_ops {
        let only_poly_outs = rec.fast_outs.iter().all(|o| o.poly);
        let any_shared_state = rec.hoisted_states.iter().any(|s| !s.poly && s.written)
            || rec.hoisted_seeds.iter().any(|s| !s.poly);
        return only_poly_outs && !any_shared_state;
    }

    let need_kind2 = ctx.has_kind2
        && rec.raw_s1_slots.iter().any(|&s| {
            ctx.ext_kind2_slots
                .get(s as usize)
                .copied()
                .unwrap_or(false)
        });

    let outs = if full_commit {
        rec.full_outs.as_slice()
    } else {
        rec.fast_outs.as_slice()
    };
    let ops = rec.ops.as_slice();
    init_rec_locals(rec, ctx.states, active_lane, loc, seeds);

    let s1_ptr = ctx.s1_blk.as_mut_ptr();
    let v4_ptr = ctx.v4_blk.as_mut_ptr();

    for f in 0..BLK {
        if need_kind2 {
            apply_kind2_frame(
                ctx.states,
                ctx.ext_kind2_cols,
                ctx.ext_stride,
                ctx.ext_stream,
                ctx.ext_frames,
                ctx.frame_start + f,
            );
        }
        for io in &rec.ext_ins {
            let val = unsafe {
                if io.poly {
                    (*v4_ptr.add(io.reg as usize))[f]
                } else {
                    (*s1_ptr.add(io.reg as usize))[f]
                }
            };
            unsafe { *loc.get_unchecked_mut(io.loc as usize) = val };
        }

        unsafe { exec_rec_ops_frame(ops, loc, seeds, ctx.states, ctx.arena) };

        for io in outs {
            let val = unsafe { *loc.get_unchecked(io.loc as usize) };
            unsafe {
                if io.poly {
                    (*v4_ptr.add(io.reg as usize))[f] = val;
                } else {
                    (*s1_ptr.add(io.reg as usize))[f] = val;
                }
            }
        }
    }

    flush_rec_states(rec, ctx.states, active_lane, loc, seeds);
    true
}

#[inline(always)]
pub(crate) unsafe fn load4(p: *const f64, off: usize) -> F64x4 {
    unsafe { F64x4::load_ptr(p.add(off)) }
}

#[inline(always)]
pub(crate) unsafe fn store4(p: *mut f64, off: usize, v: F64x4) {
    unsafe { v.store_ptr(p.add(off)) };
}

#[inline(always)]
pub(crate) unsafe fn simd16_add(lp: *const f64, rp: *const f64, dp: *mut f64) {
    unsafe {
        for c in 0..(BLK / 4) {
            let off = c * 4;
            store4(dp, off, load4(lp, off) + load4(rp, off));
        }
    }
}

#[inline(always)]
pub(crate) unsafe fn simd16_sub(lp: *const f64, rp: *const f64, dp: *mut f64) {
    unsafe {
        for c in 0..(BLK / 4) {
            let off = c * 4;
            store4(dp, off, load4(lp, off) - load4(rp, off));
        }
    }
}

#[inline(always)]
pub(crate) unsafe fn simd16_mul(lp: *const f64, rp: *const f64, dp: *mut f64) {
    unsafe {
        for c in 0..(BLK / 4) {
            let off = c * 4;
            store4(dp, off, load4(lp, off) * load4(rp, off));
        }
    }
}

#[inline(always)]
pub(crate) unsafe fn simd16_fma(ap: *const f64, bp: *const f64, cp: *const f64, dp: *mut f64) {
    unsafe {
        for c in 0..(BLK / 4) {
            let off = c * 4;
            store4(dp, off, load4(ap, off).fma(load4(bp, off), load4(cp, off)));
        }
    }
}

#[inline(never)]
unsafe fn simd16_unary_math(kind: UnaryKind, sp: *const f64, dp: *mut f64) {
    unsafe {
        for c in 0..(BLK / 4) {
            let b = c * 4;
            store4(dp, b, eval_unary_v4(kind, load4(sp, b)));
        }
    }
}

#[inline(always)]
pub(crate) unsafe fn simd16_unary(kind: UnaryKind, sp: *const f64, dp: *mut f64) {
    unsafe {
        match kind {
            UnaryKind::Move => {
                if sp != dp {
                    core::ptr::copy_nonoverlapping(sp, dp, BLK);
                }
            }
            UnaryKind::Neg => {
                let z = F64x4::zero();
                for c in 0..(BLK / 4) {
                    let off = c * 4;
                    store4(dp, off, z - load4(sp, off));
                }
            }
            UnaryKind::Abs => {
                for c in 0..(BLK / 4) {
                    let off = c * 4;
                    store4(dp, off, load4(sp, off).abs());
                }
            }
            other => simd16_unary_math(other, sp, dp),
        }
    }
}

#[inline(never)]
unsafe fn simd16_binary_math(kind: BinaryKind, lp: *const f64, rp: *const f64, dp: *mut f64) {
    unsafe {
        for c in 0..(BLK / 4) {
            let b = c * 4;
            store4(dp, b, eval_binary_v4(kind, load4(lp, b), load4(rp, b)));
        }
    }
}

#[inline(always)]
pub(crate) unsafe fn simd16_binary(kind: BinaryKind, lp: *const f64, rp: *const f64, dp: *mut f64) {
    unsafe {
        match kind {
            BinaryKind::Add => simd16_add(lp, rp, dp),
            BinaryKind::Sub => simd16_sub(lp, rp, dp),
            BinaryKind::Mul => simd16_mul(lp, rp, dp),
            BinaryKind::Min => {
                for c in 0..(BLK / 4) {
                    let off = c * 4;
                    store4(dp, off, load4(lp, off).min(load4(rp, off)));
                }
            }
            BinaryKind::Max => {
                for c in 0..(BLK / 4) {
                    let off = c * 4;
                    store4(dp, off, load4(lp, off).max(load4(rp, off)));
                }
            }
            other => simd16_binary_math(other, lp, rp, dp),
        }
    }
}

#[inline(always)]
pub(crate) unsafe fn simd16_ternary(
    kind: TernaryKind,
    ap: *const f64,
    bp: *const f64,
    cp: *const f64,
    dp: *mut f64,
) {
    unsafe {
        if matches!(kind, TernaryKind::Fma) {
            simd16_fma(ap, bp, cp, dp);
            return;
        }
        for k in 0..(BLK / 4) {
            let off = k * 4;
            let v = eval_ternary_v4(kind, load4(ap, off), load4(bp, off), load4(cp, off));
            store4(dp, off, v);
        }
    }
}

#[inline(always)]
pub(crate) unsafe fn simd16_select(
    cmp: CmpKind,
    lp: *const f64,
    rp: *const f64,
    tp: *const f64,
    fp: *const f64,
    dp: *mut f64,
) {
    unsafe {
        for k in 0..(BLK / 4) {
            let off = k * 4;
            let v = eval_select_v4(
                cmp,
                load4(lp, off),
                load4(rp, off),
                load4(tp, off),
                load4(fp, off),
            );
            store4(dp, off, v);
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum FlatVecOp {
    ConstV4 {
        dst: u16,
        val: f64,
    },
    ConstS1 {
        dst: u16,
        val: f64,
    },
    VoiceIndexV4 {
        dst: u16,
    },
    SplatS1ToV4 {
        src: u16,
        dst: u16,
    },
    StateReadV4 {
        slot: u16,
        offset: u16,
        dst: u16,
    },
    StateWriteV4 {
        slot: u16,
        offset: u16,
        src: u16,
    },
    StateReadS1 {
        slot: u16,
        offset: u16,
        dst: u16,
    },
    StateWriteS1 {
        slot: u16,
        offset: u16,
        src: u16,
    },
    ExtractLaneToS1 {
        src: u16,
        lane: u8,
        dst: u16,
    },
    StateIdxReadV4 {
        slot: u16,
        base: u32,
        max_len: u32,
        idx: u16,
        dst: u16,
    },
    StateIdxReadS1 {
        slot: u16,
        base: u32,
        max_len: u32,
        idx: u16,
        dst: u16,
    },
    AddV4 {
        l: u16,
        r: u16,
        d: u16,
    },
    SubV4 {
        l: u16,
        r: u16,
        d: u16,
    },
    MulV4 {
        l: u16,
        r: u16,
        d: u16,
    },
    AddS1 {
        l: u16,
        r: u16,
        d: u16,
    },
    SubS1 {
        l: u16,
        r: u16,
        d: u16,
    },
    MulS1 {
        l: u16,
        r: u16,
        d: u16,
    },
    BinaryV4 {
        kind: BinaryKind,
        l: u16,
        r: u16,
        d: u16,
    },
    BinaryS1 {
        kind: BinaryKind,
        l: u16,
        r: u16,
        d: u16,
    },
    UnaryV4 {
        kind: UnaryKind,
        s: u16,
        d: u16,
    },
    UnaryS1 {
        kind: UnaryKind,
        s: u16,
        d: u16,
    },
    FmaV4 {
        a: u16,
        b: u16,
        c: u16,
        d: u16,
    },
    FmaS1 {
        a: u16,
        b: u16,
        c: u16,
        d: u16,
    },
    TernaryV4 {
        kind: TernaryKind,
        a: u16,
        b: u16,
        c: u16,
        d: u16,
    },
    TernaryS1 {
        kind: TernaryKind,
        a: u16,
        b: u16,
        c: u16,
        d: u16,
    },
    SelectV4 {
        cmp: CmpKind,
        l: u16,
        r: u16,
        t: u16,
        f: u16,
        d: u16,
    },
    SelectS1 {
        cmp: CmpKind,
        l: u16,
        r: u16,
        t: u16,
        f: u16,
        d: u16,
    },
}

impl FlatVecOp {
    #[inline(always)]
    pub fn is_poly(self) -> bool {
        matches!(
            self,
            Self::ConstV4 { .. }
                | Self::VoiceIndexV4 { .. }
                | Self::SplatS1ToV4 { .. }
                | Self::StateReadV4 { .. }
                | Self::StateWriteV4 { .. }
                | Self::StateIdxReadV4 { .. }
                | Self::AddV4 { .. }
                | Self::SubV4 { .. }
                | Self::MulV4 { .. }
                | Self::BinaryV4 { .. }
                | Self::UnaryV4 { .. }
                | Self::FmaV4 { .. }
                | Self::TernaryV4 { .. }
                | Self::SelectV4 { .. }
        )
    }
}

fn u16_ok(x: usize) -> Option<u16> {
    u16::try_from(x).ok()
}

fn try_make_flat_vec_state_or_const(op: DecodedOp) -> Option<FlatVecOp> {
    Some(match op {
        DecodedOp::ConstV4 { dst, val } => FlatVecOp::ConstV4 {
            dst: u16_ok(dst)?,
            val,
        },
        DecodedOp::ConstS1 { dst, val } => FlatVecOp::ConstS1 {
            dst: u16_ok(dst)?,
            val,
        },
        DecodedOp::VoiceIndexV4 { dst } => FlatVecOp::VoiceIndexV4 { dst: u16_ok(dst)? },
        DecodedOp::SplatS1ToV4 { src, dst } => FlatVecOp::SplatS1ToV4 {
            src: u16_ok(src)?,
            dst: u16_ok(dst)?,
        },
        DecodedOp::StateReadV4 { slot, offset, dst } => FlatVecOp::StateReadV4 {
            slot: u16_ok(slot)?,
            offset: u16_ok(offset)?,
            dst: u16_ok(dst)?,
        },
        DecodedOp::StateWriteV4 { slot, offset, src } => FlatVecOp::StateWriteV4 {
            slot: u16_ok(slot)?,
            offset: u16_ok(offset)?,
            src: u16_ok(src)?,
        },
        DecodedOp::StateReadS1 { slot, offset, dst } => FlatVecOp::StateReadS1 {
            slot: u16_ok(slot)?,
            offset: u16_ok(offset)?,
            dst: u16_ok(dst)?,
        },
        DecodedOp::StateWriteS1 { slot, offset, src } => FlatVecOp::StateWriteS1 {
            slot: u16_ok(slot)?,
            offset: u16_ok(offset)?,
            src: u16_ok(src)?,
        },
        DecodedOp::ExtractLaneToS1 { src, lane, dst } => FlatVecOp::ExtractLaneToS1 {
            src: u16_ok(src)?,
            lane: u8::try_from(lane).ok()?,
            dst: u16_ok(dst)?,
        },
        DecodedOp::StateIndexReadV4 {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => FlatVecOp::StateIdxReadV4 {
            slot: u16_ok(slot)?,
            base: u32::try_from(base).ok()?,
            max_len: u32::try_from(max_len).ok()?,
            idx: u16_ok(idx)?,
            dst: u16_ok(dst)?,
        },
        DecodedOp::StateIndexReadS1 {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => FlatVecOp::StateIdxReadS1 {
            slot: u16_ok(slot)?,
            base: u32::try_from(base).ok()?,
            max_len: u32::try_from(max_len).ok()?,
            idx: u16_ok(idx)?,
            dst: u16_ok(dst)?,
        },
        _ => return None,
    })
}

pub fn try_make_flat_vec_op(op: DecodedOp) -> Option<FlatVecOp> {
    if let Some(v) = try_make_flat_vec_state_or_const(op) {
        return Some(v);
    }
    Some(match op {
        DecodedOp::BinaryV4 {
            kind,
            lhs,
            rhs,
            dst,
        } => {
            let (l, r, d) = (u16_ok(lhs)?, u16_ok(rhs)?, u16_ok(dst)?);
            match kind {
                BinaryKind::Add => FlatVecOp::AddV4 { l, r, d },
                BinaryKind::Sub => FlatVecOp::SubV4 { l, r, d },
                BinaryKind::Mul => FlatVecOp::MulV4 { l, r, d },
                _ => FlatVecOp::BinaryV4 { kind, l, r, d },
            }
        }
        DecodedOp::BinaryS1 {
            kind,
            lhs,
            rhs,
            dst,
        } => {
            let (l, r, d) = (u16_ok(lhs)?, u16_ok(rhs)?, u16_ok(dst)?);
            match kind {
                BinaryKind::Add => FlatVecOp::AddS1 { l, r, d },
                BinaryKind::Sub => FlatVecOp::SubS1 { l, r, d },
                BinaryKind::Mul => FlatVecOp::MulS1 { l, r, d },
                _ => FlatVecOp::BinaryS1 { kind, l, r, d },
            }
        }
        DecodedOp::UnaryV4 { kind, src, dst } => FlatVecOp::UnaryV4 {
            kind,
            s: u16_ok(src)?,
            d: u16_ok(dst)?,
        },
        DecodedOp::UnaryS1 { kind, src, dst } => FlatVecOp::UnaryS1 {
            kind,
            s: u16_ok(src)?,
            d: u16_ok(dst)?,
        },
        DecodedOp::TernaryV4 { kind, a, b, c, dst } => {
            let (a, b, c, d) = (u16_ok(a)?, u16_ok(b)?, u16_ok(c)?, u16_ok(dst)?);
            if matches!(kind, TernaryKind::Fma) {
                FlatVecOp::FmaV4 { a, b, c, d }
            } else {
                FlatVecOp::TernaryV4 { kind, a, b, c, d }
            }
        }
        DecodedOp::TernaryS1 { kind, a, b, c, dst } => {
            let (a, b, c, d) = (u16_ok(a)?, u16_ok(b)?, u16_ok(c)?, u16_ok(dst)?);
            if matches!(kind, TernaryKind::Fma) {
                FlatVecOp::FmaS1 { a, b, c, d }
            } else {
                FlatVecOp::TernaryS1 { kind, a, b, c, d }
            }
        }
        DecodedOp::SelectV4 {
            cmp,
            lhs,
            rhs,
            t,
            f,
            dst,
        } => FlatVecOp::SelectV4 {
            cmp,
            l: u16_ok(lhs)?,
            r: u16_ok(rhs)?,
            t: u16_ok(t)?,
            f: u16_ok(f)?,
            d: u16_ok(dst)?,
        },
        DecodedOp::SelectS1 {
            cmp,
            lhs,
            rhs,
            t,
            f,
            dst,
        } => FlatVecOp::SelectS1 {
            cmp,
            l: u16_ok(lhs)?,
            r: u16_ok(rhs)?,
            t: u16_ok(t)?,
            f: u16_ok(f)?,
            d: u16_ok(dst)?,
        },
        _ => return None,
    })
}

#[inline(always)]
unsafe fn step_flat_vec_alu(vop: FlatVecOp, s1_p: *mut [f64; BLK], v4_p: *mut [f64; BLK]) -> bool {
    unsafe {
        match vop {
            FlatVecOp::AddV4 { l, r, d } => simd16_add(
                (*v4_p.add(l as usize)).as_ptr(),
                (*v4_p.add(r as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::SubV4 { l, r, d } => simd16_sub(
                (*v4_p.add(l as usize)).as_ptr(),
                (*v4_p.add(r as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::MulV4 { l, r, d } => simd16_mul(
                (*v4_p.add(l as usize)).as_ptr(),
                (*v4_p.add(r as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::AddS1 { l, r, d } => simd16_add(
                (*s1_p.add(l as usize)).as_ptr(),
                (*s1_p.add(r as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::SubS1 { l, r, d } => simd16_sub(
                (*s1_p.add(l as usize)).as_ptr(),
                (*s1_p.add(r as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::MulS1 { l, r, d } => simd16_mul(
                (*s1_p.add(l as usize)).as_ptr(),
                (*s1_p.add(r as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::FmaV4 { a, b, c, d } => simd16_fma(
                (*v4_p.add(a as usize)).as_ptr(),
                (*v4_p.add(b as usize)).as_ptr(),
                (*v4_p.add(c as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::FmaS1 { a, b, c, d } => simd16_fma(
                (*s1_p.add(a as usize)).as_ptr(),
                (*s1_p.add(b as usize)).as_ptr(),
                (*s1_p.add(c as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::BinaryV4 { kind, l, r, d } => simd16_binary(
                kind,
                (*v4_p.add(l as usize)).as_ptr(),
                (*v4_p.add(r as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::BinaryS1 { kind, l, r, d } => simd16_binary(
                kind,
                (*s1_p.add(l as usize)).as_ptr(),
                (*s1_p.add(r as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::UnaryV4 { kind, s, d } => simd16_unary(
                kind,
                (*v4_p.add(s as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::UnaryS1 { kind, s, d } => simd16_unary(
                kind,
                (*s1_p.add(s as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::TernaryV4 { kind, a, b, c, d } => simd16_ternary(
                kind,
                (*v4_p.add(a as usize)).as_ptr(),
                (*v4_p.add(b as usize)).as_ptr(),
                (*v4_p.add(c as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::TernaryS1 { kind, a, b, c, d } => simd16_ternary(
                kind,
                (*s1_p.add(a as usize)).as_ptr(),
                (*s1_p.add(b as usize)).as_ptr(),
                (*s1_p.add(c as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::SelectV4 { cmp, l, r, t, f, d } => simd16_select(
                cmp,
                (*v4_p.add(l as usize)).as_ptr(),
                (*v4_p.add(r as usize)).as_ptr(),
                (*v4_p.add(t as usize)).as_ptr(),
                (*v4_p.add(f as usize)).as_ptr(),
                (*v4_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::SelectS1 { cmp, l, r, t, f, d } => simd16_select(
                cmp,
                (*s1_p.add(l as usize)).as_ptr(),
                (*s1_p.add(r as usize)).as_ptr(),
                (*s1_p.add(t as usize)).as_ptr(),
                (*s1_p.add(f as usize)).as_ptr(),
                (*s1_p.add(d as usize)).as_mut_ptr(),
            ),
            FlatVecOp::SplatS1ToV4 { src, dst } => {
                *v4_p.add(dst as usize) = *s1_p.add(src as usize);
            }
            _ => return false,
        }
        true
    }
}

#[inline(always)]
unsafe fn exec_state_idx_read16(
    tbl: &[f64],
    max_len: usize,
    b_p: *mut [f64; BLK],
    idx: usize,
    dst: usize,
) {
    let max_i = (max_len - 1) as isize;
    unsafe {
        let idx_p = (*b_p.add(idx)).as_ptr();
        let mut out = [0.0; BLK];
        for (f, o) in out.iter_mut().enumerate() {
            let k = (math::floor_s(*idx_p.add(f)) as isize).clamp(0, max_i) as usize;
            *o = tbl[k];
        }
        *b_p.add(dst) = out;
    }
}

#[inline(never)]
unsafe fn step_flat_vec_non_alu(vop: FlatVecOp, ctx: &mut RecBlockCtx<'_>, lane_f: f64) {
    let s1_p = ctx.s1_blk.as_mut_ptr();
    let v4_p = ctx.v4_blk.as_mut_ptr();
    let active_lane = ctx.active_lane;
    unsafe {
        match vop {
            FlatVecOp::ConstV4 { dst, val } => *v4_p.add(dst as usize) = [val; BLK],
            FlatVecOp::ConstS1 { dst, val } => *s1_p.add(dst as usize) = [val; BLK],
            FlatVecOp::VoiceIndexV4 { dst } => *v4_p.add(dst as usize) = [lane_f; BLK],
            FlatVecOp::StateReadV4 { slot, offset, dst } => {
                let st = &ctx.states[slot as usize];
                let v = st.data[active_lane * (st.group_stride >> 2) + (offset as usize)];
                *v4_p.add(dst as usize) = [v; BLK];
            }
            FlatVecOp::StateWriteV4 { slot, offset, src } => {
                let st = &mut ctx.states[slot as usize];
                let idx = active_lane * (st.group_stride >> 2) + (offset as usize);
                st.data[idx] = (*v4_p.add(src as usize))[BLK - 1];
            }
            FlatVecOp::StateReadS1 { slot, offset, dst } => {
                let s_idx = slot as usize;
                let d = dst as usize;
                if ctx.has_kind2 && ctx.ext_kind2_slots.get(s_idx).copied().unwrap_or(false) {
                    for f in 0..BLK {
                        apply_kind2_frame(
                            ctx.states,
                            ctx.ext_kind2_cols,
                            ctx.ext_stride,
                            ctx.ext_stream,
                            ctx.ext_frames,
                            ctx.frame_start + f,
                        );
                        (*s1_p.add(d))[f] = ctx.states[s_idx].data[offset as usize];
                    }
                } else {
                    *s1_p.add(d) = [ctx.states[s_idx].data[offset as usize]; BLK];
                }
            }
            FlatVecOp::StateWriteS1 { slot, offset, src } => {
                ctx.states[slot as usize].data[offset as usize] =
                    (*s1_p.add(src as usize))[BLK - 1];
            }
            FlatVecOp::ExtractLaneToS1 { src, lane, dst } => {
                let req = lane as usize;
                let s = src as usize;
                let d = dst as usize;
                if req == active_lane && !ctx.poly_sleeping {
                    *s1_p.add(d) = *v4_p.add(s);
                } else {
                    *s1_p.add(d) = [ctx.regs_v4[s].lane(req); BLK];
                }
            }
            FlatVecOp::StateIdxReadV4 {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let b = base as usize;
                let m = max_len as usize;
                let tbl = &ctx.states[slot as usize].data[b..b + m];
                exec_state_idx_read16(tbl, m, v4_p, idx as usize, dst as usize);
            }
            FlatVecOp::StateIdxReadS1 {
                slot,
                base,
                max_len,
                idx,
                dst,
            } => {
                let b = base as usize;
                let m = max_len as usize;
                let tbl = &ctx.states[slot as usize].data[b..b + m];
                exec_state_idx_read16(tbl, m, s1_p, idx as usize, dst as usize);
            }
            _ => {}
        }
    }
}

pub fn exec_flat_vec_batch(batch: &[FlatVecOp], ctx: &mut RecBlockCtx<'_>) {
    let s1_p = ctx.s1_blk.as_mut_ptr();
    let v4_p = ctx.v4_blk.as_mut_ptr();
    let lane_f = ctx.active_lane as f64;
    let poly_sleeping = ctx.poly_sleeping;
    for &vop in batch {
        if poly_sleeping && vop.is_poly() {
            continue;
        }
        unsafe {
            if !step_flat_vec_alu(vop, s1_p, v4_p) {
                step_flat_vec_non_alu(vop, ctx, lane_f);
            }
        }
    }
}
