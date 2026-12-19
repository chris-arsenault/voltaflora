//! Load-time precompiled L1 stack-register micro-executor for scalar recurrences (`CompiledRec`)
//! and flattened unrolled `4 x F64x4` (`8 x f64x2`) SIMD vector batches (`FlatVecOp`).

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use crate::math;
use crate::opt::{BLK, OpAccess, inspect_op};
use crate::rec_kernels::{
    FastRecKernel, exec_fast_kernel, fuse_multi_selects, is_uniform16, propagate_rec_moves,
    try_detect_fast_kernel, try_stationary_fast_kernel,
};
pub use crate::simd::F64x4;
use crate::simd::xorshift64_bipolar_s;
use crate::solvers::{SolverArena, SolverOp, delays, routing, split_two_mut_and_ref};
use crate::vm::{
    BinaryKind, CmpKind, DecodedOp, StateSlot, TernaryKind, UnaryKind, eval_binary_s1,
    eval_binary_v4, eval_select_s1, eval_select_v4, eval_ternary_s1, eval_ternary_v4,
    eval_unary_s1, eval_unary_v4, should_jump_le,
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
    SelectGt2 {
        lhs: u16,
        rhs: u16,
        t0: u16,
        f0: u16,
        d0: u16,
        t1: u16,
        f1: u16,
        d1: u16,
    },
    SelectLt2 {
        lhs: u16,
        rhs: u16,
        t0: u16,
        f0: u16,
        d0: u16,
        t1: u16,
        f1: u16,
        d1: u16,
    },
    SelectGt3 {
        lhs: u16,
        rhs: u16,
        t0: u16,
        f0: u16,
        d0: u16,
        t1: u16,
        f1: u16,
        d1: u16,
        t2: u16,
        f2: u16,
        d2: u16,
    },
    SelectLt3 {
        lhs: u16,
        rhs: u16,
        t0: u16,
        f0: u16,
        d0: u16,
        t1: u16,
        f1: u16,
        d1: u16,
        t2: u16,
        f2: u16,
        d2: u16,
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
    pub kernel: Option<FastRecKernel>,
    pub has_v4_ops: bool,
    pub can_stationary_skip: bool,
    pub chord_arp_op: Option<(u16, u16, u16)>,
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

fn fuse_adjacent_selects(raw_ops: &[RecOp], jump_targets: &[(usize, usize)]) -> Option<Vec<RecOp>> {
    let n = raw_ops.len();
    let mut is_target = vec![false; n + 1];
    for &(_, tgt) in jump_targets {
        if tgt <= n {
            is_target[tgt] = true;
        }
    }
    let mut raw_to_final = vec![0_usize; n + 1];
    let mut out = Vec::with_capacity(n);
    let mut i = 0_usize;
    while i < n {
        raw_to_final[i] = out.len();
        if i + 1 < n && !is_target[i + 1] {
            match (raw_ops[i], raw_ops[i + 1]) {
                (
                    RecOp::SelectGt {
                        lhs: l0,
                        rhs: r0,
                        t: t0,
                        f: f0,
                        dst: d0,
                    },
                    RecOp::SelectGt {
                        lhs: l1,
                        rhs: r1,
                        t: t1,
                        f: f1,
                        dst: d1,
                    },
                ) if l0 == l1 && r0 == r1 && d0 != l0 && d0 != r0 && d0 != t1 && d0 != f1 => {
                    out.push(RecOp::SelectGt2 {
                        lhs: l0,
                        rhs: r0,
                        t0,
                        f0,
                        d0,
                        t1,
                        f1,
                        d1,
                    });
                    raw_to_final[i + 1] = out.len();
                    i += 2;
                    continue;
                }
                (
                    RecOp::SelectLt {
                        lhs: l0,
                        rhs: r0,
                        t: t0,
                        f: f0,
                        dst: d0,
                    },
                    RecOp::SelectLt {
                        lhs: l1,
                        rhs: r1,
                        t: t1,
                        f: f1,
                        dst: d1,
                    },
                ) if l0 == l1 && r0 == r1 && d0 != l0 && d0 != r0 && d0 != t1 && d0 != f1 => {
                    out.push(RecOp::SelectLt2 {
                        lhs: l0,
                        rhs: r0,
                        t0,
                        f0,
                        d0,
                        t1,
                        f1,
                        d1,
                    });
                    raw_to_final[i + 1] = out.len();
                    i += 2;
                    continue;
                }
                _ => {}
            }
        }
        out.push(raw_ops[i]);
        i += 1;
    }
    raw_to_final[n] = out.len();

    for &(raw_src, raw_tgt) in jump_targets {
        let fin_src = raw_to_final[raw_src];
        let fin_tgt = raw_to_final[raw_tgt];
        if fin_tgt < fin_src + 1 {
            return None;
        }
        let skip = u16::try_from(fin_tgt - (fin_src + 1)).ok()?;
        match &mut out[fin_src] {
            RecOp::JumpIfLe { skip: s, .. } | RecOp::Jump { skip: s } => *s = skip,
            _ => return None,
        }
    }
    Some(out)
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
    let fast_kernel = try_detect_fast_kernel(slice, &indexed_slots, live_after_s1, live_after_v4);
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
        fast_kernel,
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
    bctx: RecBuildCtx<'_>,
    fast_kernel: Option<FastRecKernel>,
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

    let mut out_entries: Vec<((bool, usize), u16)> = ext_out_set.into_iter().collect();
    let ops = if raw_jumps.is_empty() {
        let hoisted_locs: Vec<u16> = hoisted_states.iter().map(|h| h.loc).collect();
        let mut out_locs: Vec<u16> = out_entries.iter().map(|&(_, l)| l).collect();
        let prop = propagate_rec_moves(
            &bctx.raw_ops,
            &raw_jumps,
            bctx.locs.next_loc as usize,
            &hoisted_locs,
            &mut out_locs,
        );
        for (entry, new_loc) in out_entries.iter_mut().zip(out_locs) {
            entry.1 = new_loc;
        }
        fuse_multi_selects(&prop, false).into_vec()
    } else {
        fuse_adjacent_selects(&bctx.raw_ops, &raw_jumps)?
    };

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

    let mut chord_arp_op: Option<(u16, u16, u16)> = None;
    let mut chord_arp_count = 0_usize;
    let mut has_impure_op = false;
    for op in &ops {
        match *op {
            RecOp::StoreRawStateS1 { .. } | RecOp::StateIdxWrite { .. } | RecOp::Noise { .. } => {
                has_impure_op = true;
            }
            RecOp::ChordArp { idx, tick, rst, .. } => {
                chord_arp_count += 1;
                chord_arp_op = Some((idx, tick, rst));
            }
            _ => {}
        }
    }
    if chord_arp_count > 1 {
        chord_arp_op = None;
    }
    let can_stationary_skip =
        bctx.hoisted_seeds.is_empty() && !has_impure_op && chord_arp_count <= 1;

    Some(CompiledRec {
        kernel: fast_kernel,
        has_v4_ops: bctx.has_v4_ops,
        can_stationary_skip,
        chord_arp_op,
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
            RecOp::SelectGt2 {
                lhs,
                rhs,
                t0,
                f0,
                d0,
                t1,
                f1,
                d1,
            } => {
                if *loc.get_unchecked(lhs as usize) > *loc.get_unchecked(rhs as usize) {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(t0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(t1 as usize);
                } else {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(f0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(f1 as usize);
                }
            }
            RecOp::SelectLt2 {
                lhs,
                rhs,
                t0,
                f0,
                d0,
                t1,
                f1,
                d1,
            } => {
                if *loc.get_unchecked(lhs as usize) < *loc.get_unchecked(rhs as usize) {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(t0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(t1 as usize);
                } else {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(f0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(f1 as usize);
                }
            }
            RecOp::SelectGt3 {
                lhs,
                rhs,
                t0,
                f0,
                d0,
                t1,
                f1,
                d1,
                t2,
                f2,
                d2,
            } => {
                if *loc.get_unchecked(lhs as usize) > *loc.get_unchecked(rhs as usize) {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(t0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(t1 as usize);
                    *loc.get_unchecked_mut(d2 as usize) = *loc.get_unchecked(t2 as usize);
                } else {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(f0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(f1 as usize);
                    *loc.get_unchecked_mut(d2 as usize) = *loc.get_unchecked(f2 as usize);
                }
            }
            RecOp::SelectLt3 {
                lhs,
                rhs,
                t0,
                f0,
                d0,
                t1,
                f1,
                d1,
                t2,
                f2,
                d2,
            } => {
                if *loc.get_unchecked(lhs as usize) < *loc.get_unchecked(rhs as usize) {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(t0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(t1 as usize);
                    *loc.get_unchecked_mut(d2 as usize) = *loc.get_unchecked(t2 as usize);
                } else {
                    *loc.get_unchecked_mut(d0 as usize) = *loc.get_unchecked(f0 as usize);
                    *loc.get_unchecked_mut(d1 as usize) = *loc.get_unchecked(f1 as usize);
                    *loc.get_unchecked_mut(d2 as usize) = *loc.get_unchecked(f2 as usize);
                }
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
fn mat_rec_inputs(
    ext_ins: &[RecExtIo],
    s1_blk: &mut [[f64; BLK]],
    s1_uni: &mut [u8],
    v4_blk: &mut [[f64; BLK]],
    v4_uni: &mut [u8],
    poly_sleeping: bool,
) {
    for io in ext_ins {
        let r = io.reg as usize;
        if io.poly {
            if !poly_sleeping && v4_uni[r] == 1 {
                v4_blk[r] = [v4_blk[r][0]; BLK];
                v4_uni[r] = 2;
            }
        } else if s1_uni[r] == 1 {
            s1_blk[r] = [s1_blk[r][0]; BLK];
            s1_uni[r] = 2;
        }
    }
}

#[inline(always)]
fn tag_rec_outputs(
    outs: &[RecExtIo],
    s1_blk: &[[f64; BLK]],
    s1_uni: &mut [u8],
    v4_blk: &[[f64; BLK]],
    v4_uni: &mut [u8],
    poly_sleeping: bool,
) {
    for io in outs {
        let r = io.reg as usize;
        if io.poly {
            if !poly_sleeping {
                let p = v4_blk[r].as_ptr();
                v4_uni[r] = if unsafe { (*p).to_bits() == (*p.add(1)).to_bits() && is_uniform16(p) }
                {
                    2
                } else {
                    0
                };
            }
        } else {
            let p = s1_blk[r].as_ptr();
            s1_uni[r] = if unsafe { (*p).to_bits() == (*p.add(1)).to_bits() && is_uniform16(p) } {
                2
            } else {
                0
            };
        }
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

fn hoisted_states_unchanged(
    rec: &CompiledRec,
    states: &[StateSlot],
    active_lane: usize,
    loc: &[f64; MAX_REC_LOCALS],
) -> bool {
    for hs in &rec.hoisted_states {
        if hs.written {
            let st = &states[hs.slot as usize];
            let off = if hs.poly {
                active_lane * (st.group_stride >> 2) + (hs.offset as usize)
            } else {
                hs.offset as usize
            };
            let new_bits = unsafe { *loc.get_unchecked(hs.loc as usize) }.to_bits();
            if new_bits != st.data[off].to_bits() {
                return false;
            }
        }
    }
    true
}

pub struct RecBlockCtx<'a> {
    pub s1_blk: &'a mut [[f64; BLK]],
    pub s1_uni: &'a mut [u8],
    pub v4_blk: &'a mut [[f64; BLK]],
    pub v4_uni: &'a mut [u8],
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
        if !full_commit && only_poly_outs && !any_shared_state {
            return true;
        }
    }

    let need_kind2 = ctx.has_kind2
        && rec.raw_s1_slots.iter().any(|&s| {
            ctx.ext_kind2_slots
                .get(s as usize)
                .copied()
                .unwrap_or(false)
        });
    if let Some(ref kernel) = rec.kernel
        && !full_commit
        && !need_kind2
    {
        if try_stationary_fast_kernel(
            kernel,
            ctx.s1_blk,
            ctx.s1_uni,
            ctx.v4_blk,
            ctx.v4_uni,
            ctx.states,
            active_lane,
        ) {
            return true;
        }
        mat_rec_inputs(
            &rec.ext_ins,
            ctx.s1_blk,
            ctx.s1_uni,
            ctx.v4_blk,
            ctx.v4_uni,
            poly_sleeping,
        );
        let ok = exec_fast_kernel(
            kernel,
            ctx.s1_blk,
            ctx.v4_blk,
            ctx.states,
            active_lane,
            poly_sleeping,
            full_commit,
        );
        if ok {
            tag_rec_outputs(
                &rec.fast_outs,
                ctx.s1_blk,
                ctx.s1_uni,
                ctx.v4_blk,
                ctx.v4_uni,
                poly_sleeping,
            );
        }
        return ok;
    }
    if poly_sleeping && rec.has_v4_ops {
        let only_poly_outs = rec.fast_outs.iter().all(|o| o.poly);
        let any_shared_state = rec.hoisted_states.iter().any(|s| !s.poly && s.written)
            || rec.hoisted_seeds.iter().any(|s| !s.poly);
        return only_poly_outs && !any_shared_state;
    }

    let outs = if full_commit {
        rec.full_outs.as_slice()
    } else {
        rec.fast_outs.as_slice()
    };
    let ops = rec.ops.as_slice();
    let all_ext_uni = !need_kind2
        && rec.can_stationary_skip
        && rec.ext_ins.iter().all(|io| {
            if io.poly {
                ctx.v4_uni[io.reg as usize] != 0
            } else {
                ctx.s1_uni[io.reg as usize] != 0
            }
        });

    init_rec_locals(rec, ctx.states, active_lane, loc, seeds);

    let start_frame = if all_ext_uni {
        for io in &rec.ext_ins {
            let val = if io.poly {
                ctx.v4_blk[io.reg as usize][0]
            } else {
                ctx.s1_blk[io.reg as usize][0]
            };
            unsafe { *loc.get_unchecked_mut(io.loc as usize) = val };
        }
        let arp_pre = rec.chord_arp_op.map(|(arp_idx, _, _)| {
            let slot = ctx.arena.chord_arps[arp_idx as usize].state_slot;
            let hdr: [u64; 7] = core::array::from_fn(|k| ctx.states[slot].data[k].to_bits());
            (slot, hdr)
        });
        unsafe { exec_rec_ops_frame(ops, loc, seeds, ctx.states, ctx.arena) };
        let arp_stationary = match (rec.chord_arp_op, arp_pre) {
            (Some((_, tick_l, rst_l)), Some((slot, hdr))) => {
                let tick_v = unsafe { *loc.get_unchecked(tick_l as usize) };
                let rst_v = unsafe { *loc.get_unchecked(rst_l as usize) };
                should_jump_le(tick_v, 0.5)
                    && should_jump_le(rst_v, 0.5)
                    && (0..7).all(|k| ctx.states[slot].data[k].to_bits() == hdr[k])
            }
            _ => true,
        };
        if arp_stationary && hoisted_states_unchanged(rec, ctx.states, active_lane, loc) {
            for io in outs {
                let val = unsafe { *loc.get_unchecked(io.loc as usize) };
                let r = io.reg as usize;
                if io.poly {
                    ctx.v4_blk[r][0] = val;
                    ctx.v4_uni[r] = 1;
                } else {
                    ctx.s1_blk[r][0] = val;
                    ctx.s1_uni[r] = 1;
                }
            }
            return true;
        }
        mat_rec_inputs(
            &rec.ext_ins,
            ctx.s1_blk,
            ctx.s1_uni,
            ctx.v4_blk,
            ctx.v4_uni,
            poly_sleeping,
        );
        for io in outs {
            let val = unsafe { *loc.get_unchecked(io.loc as usize) };
            if io.poly {
                ctx.v4_blk[io.reg as usize][0] = val;
            } else {
                ctx.s1_blk[io.reg as usize][0] = val;
            }
        }
        1_usize
    } else {
        mat_rec_inputs(
            &rec.ext_ins,
            ctx.s1_blk,
            ctx.s1_uni,
            ctx.v4_blk,
            ctx.v4_uni,
            poly_sleeping,
        );
        0_usize
    };

    let s1_ptr = ctx.s1_blk.as_mut_ptr();
    let v4_ptr = ctx.v4_blk.as_mut_ptr();

    for f in start_frame..BLK {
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
    tag_rec_outputs(
        outs,
        ctx.s1_blk,
        ctx.s1_uni,
        ctx.v4_blk,
        ctx.v4_uni,
        poly_sleeping,
    );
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
        if is_uniform16(sp) {
            let y = eval_unary_s1(kind, *sp);
            *(dp as *mut [f64; BLK]) = [y; BLK];
        } else {
            for c in 0..(BLK / 4) {
                let b = c * 4;
                store4(dp, b, eval_unary_v4(kind, load4(sp, b)));
            }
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
        if is_uniform16(lp) && is_uniform16(rp) {
            let y = eval_binary_s1(kind, *lp, *rp);
            *(dp as *mut [f64; BLK]) = [y; BLK];
        } else if is_uniform16(rp) {
            let r0 = *rp;
            match kind {
                BinaryKind::Div => {
                    if r0 == 0.0 {
                        *(dp as *mut [f64; BLK]) = [0.0; BLK];
                    } else {
                        let rv = F64x4::splat(r0);
                        for c in 0..(BLK / 4) {
                            let b = c * 4;
                            store4(dp, b, load4(lp, b) / rv);
                        }
                    }
                }
                BinaryKind::Pow if r0 == 0.0 => {
                    *(dp as *mut [f64; BLK]) = [1.0; BLK];
                }
                BinaryKind::Pow if r0 == 1.0 => {
                    let z = F64x4::zero();
                    for c in 0..(BLK / 4) {
                        let b = c * 4;
                        store4(dp, b, load4(lp, b).max(z));
                    }
                }
                BinaryKind::Pow if r0 == 2.0 => {
                    let z = F64x4::zero();
                    for c in 0..(BLK / 4) {
                        let b = c * 4;
                        let a = load4(lp, b).max(z);
                        store4(dp, b, a * a);
                    }
                }
                BinaryKind::RemEuclid if r0 == 1.0 => {
                    let z = F64x4::zero();
                    for c in 0..(BLK / 4) {
                        let b = c * 4;
                        let a = load4(lp, b);
                        store4(dp, b, (a - a.floor()) + z);
                    }
                }
                _ => {
                    let rv = F64x4::splat(r0);
                    for c in 0..(BLK / 4) {
                        let b = c * 4;
                        store4(dp, b, eval_binary_v4(kind, load4(lp, b), rv));
                    }
                }
            }
        } else {
            for c in 0..(BLK / 4) {
                let b = c * 4;
                store4(dp, b, eval_binary_v4(kind, load4(lp, b), load4(rp, b)));
            }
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
        match kind {
            TernaryKind::Fma => simd16_fma(ap, bp, cp, dp),
            TernaryKind::Lerp if is_uniform16(cp) => {
                let c0 = *cp;
                if c0 == 0.0 {
                    if ap != dp {
                        core::ptr::copy_nonoverlapping(ap, dp, BLK);
                    }
                } else if c0 == 1.0 {
                    if bp != dp {
                        core::ptr::copy_nonoverlapping(bp, dp, BLK);
                    }
                } else {
                    let cv = F64x4::splat(c0);
                    for k in 0..(BLK / 4) {
                        let off = k * 4;
                        let a = load4(ap, off);
                        let b = load4(bp, off);
                        store4(dp, off, a + (b - a) * cv);
                    }
                }
            }
            TernaryKind::Clamp if is_uniform16(ap) && is_uniform16(bp) && is_uniform16(cp) => {
                *(dp as *mut [f64; BLK]) = [eval_ternary_s1(kind, *ap, *bp, *cp); BLK];
            }
            _ => {
                for k in 0..(BLK / 4) {
                    let off = k * 4;
                    let v = eval_ternary_v4(kind, load4(ap, off), load4(bp, off), load4(cp, off));
                    store4(dp, off, v);
                }
            }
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
        if is_uniform16(lp) && is_uniform16(rp) {
            let take_true = eval_select_s1(cmp, *lp, *rp, 1.0, 0.0) > 0.5;
            let src = if take_true { tp } else { fp };
            if src != dp {
                core::ptr::copy_nonoverlapping(src, dp, BLK);
            }
            return;
        }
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
pub(crate) unsafe fn ensure_mat16(b_p: *mut [f64; BLK], u_p: *mut u8, r: usize) {
    unsafe {
        if *u_p.add(r) == 1 {
            let v = (*b_p.add(r))[0];
            *b_p.add(r) = [v; BLK];
            *u_p.add(r) = 2;
        }
    }
}

#[inline(always)]
unsafe fn vec_add(b_p: *mut [f64; BLK], u_p: *mut u8, l: usize, r: usize, d: usize) {
    unsafe {
        let ul = *u_p.add(l);
        let ur = *u_p.add(r);
        if ul != 0 && ur != 0 {
            let y = (*b_p.add(l))[0] + (*b_p.add(r))[0];
            (*b_p.add(d))[0] = y;
            *u_p.add(d) = 1;
        } else if ul != 0 {
            let lv = F64x4::splat((*b_p.add(l))[0]);
            let rp = (*b_p.add(r)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for c in 0..(BLK / 4) {
                let off = c * 4;
                store4(dp, off, lv + load4(rp, off));
            }
            *u_p.add(d) = 0;
        } else if ur != 0 {
            let rv = F64x4::splat((*b_p.add(r))[0]);
            let lp = (*b_p.add(l)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for c in 0..(BLK / 4) {
                let off = c * 4;
                store4(dp, off, load4(lp, off) + rv);
            }
            *u_p.add(d) = 0;
        } else {
            simd16_add(
                (*b_p.add(l)).as_ptr(),
                (*b_p.add(r)).as_ptr(),
                (*b_p.add(d)).as_mut_ptr(),
            );
            *u_p.add(d) = 0;
        }
    }
}

#[inline(always)]
unsafe fn vec_sub(b_p: *mut [f64; BLK], u_p: *mut u8, l: usize, r: usize, d: usize) {
    unsafe {
        let ul = *u_p.add(l);
        let ur = *u_p.add(r);
        if ul != 0 && ur != 0 {
            let y = (*b_p.add(l))[0] - (*b_p.add(r))[0];
            (*b_p.add(d))[0] = y;
            *u_p.add(d) = 1;
        } else if ul != 0 {
            let lv = F64x4::splat((*b_p.add(l))[0]);
            let rp = (*b_p.add(r)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for c in 0..(BLK / 4) {
                let off = c * 4;
                store4(dp, off, lv - load4(rp, off));
            }
            *u_p.add(d) = 0;
        } else if ur != 0 {
            let rv = F64x4::splat((*b_p.add(r))[0]);
            let lp = (*b_p.add(l)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for c in 0..(BLK / 4) {
                let off = c * 4;
                store4(dp, off, load4(lp, off) - rv);
            }
            *u_p.add(d) = 0;
        } else {
            simd16_sub(
                (*b_p.add(l)).as_ptr(),
                (*b_p.add(r)).as_ptr(),
                (*b_p.add(d)).as_mut_ptr(),
            );
            *u_p.add(d) = 0;
        }
    }
}

#[inline(always)]
unsafe fn vec_mul(b_p: *mut [f64; BLK], u_p: *mut u8, l: usize, r: usize, d: usize) {
    unsafe {
        let ul = *u_p.add(l);
        let ur = *u_p.add(r);
        if ul != 0 && ur != 0 {
            let y = (*b_p.add(l))[0] * (*b_p.add(r))[0];
            (*b_p.add(d))[0] = y;
            *u_p.add(d) = 1;
        } else if ul != 0 {
            let lv = F64x4::splat((*b_p.add(l))[0]);
            let rp = (*b_p.add(r)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for c in 0..(BLK / 4) {
                let off = c * 4;
                store4(dp, off, lv * load4(rp, off));
            }
            *u_p.add(d) = 0;
        } else if ur != 0 {
            let rv = F64x4::splat((*b_p.add(r))[0]);
            let lp = (*b_p.add(l)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for c in 0..(BLK / 4) {
                let off = c * 4;
                store4(dp, off, load4(lp, off) * rv);
            }
            *u_p.add(d) = 0;
        } else {
            simd16_mul(
                (*b_p.add(l)).as_ptr(),
                (*b_p.add(r)).as_ptr(),
                (*b_p.add(d)).as_mut_ptr(),
            );
            *u_p.add(d) = 0;
        }
    }
}

#[inline(always)]
unsafe fn vec_fma(b_p: *mut [f64; BLK], u_p: *mut u8, a: usize, b: usize, c: usize, d: usize) {
    unsafe {
        let ua = *u_p.add(a);
        let ub = *u_p.add(b);
        let uc = *u_p.add(c);
        if ua != 0 && ub != 0 && uc != 0 {
            let y = (*b_p.add(a))[0] * (*b_p.add(b))[0] + (*b_p.add(c))[0];
            (*b_p.add(d))[0] = y;
            *u_p.add(d) = 1;
        } else if ua != 0 && uc != 0 {
            let av = F64x4::splat((*b_p.add(a))[0]);
            let cv = F64x4::splat((*b_p.add(c))[0]);
            let bp = (*b_p.add(b)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for k in 0..(BLK / 4) {
                let off = k * 4;
                store4(dp, off, av.fma(load4(bp, off), cv));
            }
            *u_p.add(d) = 0;
        } else if ub != 0 && uc != 0 {
            let bv = F64x4::splat((*b_p.add(b))[0]);
            let cv = F64x4::splat((*b_p.add(c))[0]);
            let ap = (*b_p.add(a)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for k in 0..(BLK / 4) {
                let off = k * 4;
                store4(dp, off, load4(ap, off).fma(bv, cv));
            }
            *u_p.add(d) = 0;
        } else {
            ensure_mat16(b_p, u_p, a);
            ensure_mat16(b_p, u_p, b);
            ensure_mat16(b_p, u_p, c);
            simd16_fma(
                (*b_p.add(a)).as_ptr(),
                (*b_p.add(b)).as_ptr(),
                (*b_p.add(c)).as_ptr(),
                (*b_p.add(d)).as_mut_ptr(),
            );
            *u_p.add(d) = 0;
        }
    }
}

#[inline(never)]
unsafe fn vec_binary_varying(
    b_p: *mut [f64; BLK],
    u_p: *mut u8,
    kind: BinaryKind,
    l: usize,
    r: usize,
    d: usize,
) {
    unsafe {
        let ul = *u_p.add(l);
        let ur = *u_p.add(r);
        match kind {
            BinaryKind::Div if ur != 0 => {
                let r0 = (*b_p.add(r))[0];
                if (1e-100..=1e100).contains(&r0.abs()) {
                    let inv = F64x4::splat(1.0 / r0);
                    let lp = (*b_p.add(l)).as_ptr();
                    let dp = (*b_p.add(d)).as_mut_ptr();
                    for c in 0..(BLK / 4) {
                        let off = c * 4;
                        store4(dp, off, load4(lp, off) * inv);
                    }
                    *u_p.add(d) = 0;
                    return;
                }
            }
            BinaryKind::Min if ul != 0 || ur != 0 => {
                let (cv, vp) = if ul != 0 {
                    (F64x4::splat((*b_p.add(l))[0]), (*b_p.add(r)).as_ptr())
                } else {
                    (F64x4::splat((*b_p.add(r))[0]), (*b_p.add(l)).as_ptr())
                };
                let dp = (*b_p.add(d)).as_mut_ptr();
                for c in 0..(BLK / 4) {
                    let off = c * 4;
                    store4(dp, off, load4(vp, off).min(cv));
                }
                *u_p.add(d) = 0;
                return;
            }
            BinaryKind::Max if ul != 0 || ur != 0 => {
                let (cv, vp) = if ul != 0 {
                    (F64x4::splat((*b_p.add(l))[0]), (*b_p.add(r)).as_ptr())
                } else {
                    (F64x4::splat((*b_p.add(r))[0]), (*b_p.add(l)).as_ptr())
                };
                let dp = (*b_p.add(d)).as_mut_ptr();
                for c in 0..(BLK / 4) {
                    let off = c * 4;
                    store4(dp, off, load4(vp, off).max(cv));
                }
                *u_p.add(d) = 0;
                return;
            }
            _ => {}
        }
        ensure_mat16(b_p, u_p, l);
        ensure_mat16(b_p, u_p, r);
        simd16_binary(
            kind,
            (*b_p.add(l)).as_ptr(),
            (*b_p.add(r)).as_ptr(),
            (*b_p.add(d)).as_mut_ptr(),
        );
        *u_p.add(d) = 0;
    }
}

#[inline(always)]
unsafe fn vec_binary(
    b_p: *mut [f64; BLK],
    u_p: *mut u8,
    kind: BinaryKind,
    l: usize,
    r: usize,
    d: usize,
) {
    unsafe {
        if *u_p.add(l) != 0 && *u_p.add(r) != 0 {
            let y = eval_binary_s1(kind, (*b_p.add(l))[0], (*b_p.add(r))[0]);
            (*b_p.add(d))[0] = y;
            *u_p.add(d) = 1;
        } else {
            vec_binary_varying(b_p, u_p, kind, l, r, d);
        }
    }
}

#[inline(always)]
unsafe fn vec_unary(b_p: *mut [f64; BLK], u_p: *mut u8, kind: UnaryKind, s: usize, d: usize) {
    unsafe {
        if *u_p.add(s) != 0 {
            let y = eval_unary_s1(kind, (*b_p.add(s))[0]);
            (*b_p.add(d))[0] = y;
            *u_p.add(d) = 1;
        } else {
            simd16_unary(kind, (*b_p.add(s)).as_ptr(), (*b_p.add(d)).as_mut_ptr());
            *u_p.add(d) = 0;
        }
    }
}

#[inline(always)]
unsafe fn vec_ternary(
    b_p: *mut [f64; BLK],
    u_p: *mut u8,
    kind: TernaryKind,
    a: usize,
    b: usize,
    c: usize,
    d: usize,
) {
    unsafe {
        let ua = *u_p.add(a);
        let ub = *u_p.add(b);
        let uc = *u_p.add(c);
        if ua != 0 && ub != 0 && uc != 0 {
            let y = eval_ternary_s1(kind, (*b_p.add(a))[0], (*b_p.add(b))[0], (*b_p.add(c))[0]);
            (*b_p.add(d))[0] = y;
            *u_p.add(d) = 1;
            return;
        }
        if matches!(kind, TernaryKind::Lerp) && uc != 0 {
            let c0 = (*b_p.add(c))[0];
            if c0 == 0.0 {
                if ua != 0 {
                    (*b_p.add(d))[0] = (*b_p.add(a))[0];
                    *u_p.add(d) = 1;
                } else {
                    if a != d {
                        *b_p.add(d) = *b_p.add(a);
                    }
                    *u_p.add(d) = 0;
                }
                return;
            }
            if c0 == 1.0 {
                if ub != 0 {
                    (*b_p.add(d))[0] = (*b_p.add(b))[0];
                    *u_p.add(d) = 1;
                } else {
                    if b != d {
                        *b_p.add(d) = *b_p.add(b);
                    }
                    *u_p.add(d) = 0;
                }
                return;
            }
        } else if matches!(kind, TernaryKind::Clamp) && ub != 0 && uc != 0 {
            let lo = F64x4::splat((*b_p.add(b))[0]);
            let hi = F64x4::splat((*b_p.add(c))[0]);
            let ap = (*b_p.add(a)).as_ptr();
            let dp = (*b_p.add(d)).as_mut_ptr();
            for k in 0..(BLK / 4) {
                let off = k * 4;
                store4(dp, off, load4(ap, off).clamp(lo, hi));
            }
            *u_p.add(d) = 0;
            return;
        }
        ensure_mat16(b_p, u_p, a);
        ensure_mat16(b_p, u_p, b);
        ensure_mat16(b_p, u_p, c);
        simd16_ternary(
            kind,
            (*b_p.add(a)).as_ptr(),
            (*b_p.add(b)).as_ptr(),
            (*b_p.add(c)).as_ptr(),
            (*b_p.add(d)).as_mut_ptr(),
        );
        *u_p.add(d) = 0;
    }
}

#[inline(always)]
#[allow(clippy::too_many_arguments)]
unsafe fn vec_select(
    b_p: *mut [f64; BLK],
    u_p: *mut u8,
    cmp: CmpKind,
    l: usize,
    r: usize,
    t: usize,
    f: usize,
    d: usize,
) {
    unsafe {
        if *u_p.add(l) != 0 && *u_p.add(r) != 0 {
            let take_t = eval_select_s1(cmp, (*b_p.add(l))[0], (*b_p.add(r))[0], 1.0, 0.0) > 0.5;
            let src = if take_t { t } else { f };
            if *u_p.add(src) != 0 {
                (*b_p.add(d))[0] = (*b_p.add(src))[0];
                *u_p.add(d) = 1;
            } else {
                if src != d {
                    *b_p.add(d) = *b_p.add(src);
                }
                *u_p.add(d) = 0;
            }
            return;
        }
        ensure_mat16(b_p, u_p, l);
        ensure_mat16(b_p, u_p, r);
        ensure_mat16(b_p, u_p, t);
        ensure_mat16(b_p, u_p, f);
        simd16_select(
            cmp,
            (*b_p.add(l)).as_ptr(),
            (*b_p.add(r)).as_ptr(),
            (*b_p.add(t)).as_ptr(),
            (*b_p.add(f)).as_ptr(),
            (*b_p.add(d)).as_mut_ptr(),
        );
        *u_p.add(d) = 0;
    }
}

#[inline(always)]
unsafe fn step_flat_vec_alu(
    vop: FlatVecOp,
    s1_p: *mut [f64; BLK],
    s1_u: *mut u8,
    v4_p: *mut [f64; BLK],
    v4_u: *mut u8,
) -> bool {
    unsafe {
        match vop {
            FlatVecOp::AddV4 { l, r, d } => vec_add(v4_p, v4_u, l as usize, r as usize, d as usize),
            FlatVecOp::SubV4 { l, r, d } => vec_sub(v4_p, v4_u, l as usize, r as usize, d as usize),
            FlatVecOp::MulV4 { l, r, d } => vec_mul(v4_p, v4_u, l as usize, r as usize, d as usize),
            FlatVecOp::AddS1 { l, r, d } => vec_add(s1_p, s1_u, l as usize, r as usize, d as usize),
            FlatVecOp::SubS1 { l, r, d } => vec_sub(s1_p, s1_u, l as usize, r as usize, d as usize),
            FlatVecOp::MulS1 { l, r, d } => vec_mul(s1_p, s1_u, l as usize, r as usize, d as usize),
            FlatVecOp::FmaV4 { a, b, c, d } => {
                vec_fma(v4_p, v4_u, a as usize, b as usize, c as usize, d as usize);
            }
            FlatVecOp::FmaS1 { a, b, c, d } => {
                vec_fma(s1_p, s1_u, a as usize, b as usize, c as usize, d as usize);
            }
            FlatVecOp::BinaryV4 { kind, l, r, d } => {
                vec_binary(v4_p, v4_u, kind, l as usize, r as usize, d as usize);
            }
            FlatVecOp::BinaryS1 { kind, l, r, d } => {
                vec_binary(s1_p, s1_u, kind, l as usize, r as usize, d as usize);
            }
            FlatVecOp::UnaryV4 { kind, s, d } => {
                vec_unary(v4_p, v4_u, kind, s as usize, d as usize);
            }
            FlatVecOp::UnaryS1 { kind, s, d } => {
                vec_unary(s1_p, s1_u, kind, s as usize, d as usize);
            }
            FlatVecOp::TernaryV4 { kind, a, b, c, d } => {
                vec_ternary(
                    v4_p, v4_u, kind, a as usize, b as usize, c as usize, d as usize,
                );
            }
            FlatVecOp::TernaryS1 { kind, a, b, c, d } => {
                vec_ternary(
                    s1_p, s1_u, kind, a as usize, b as usize, c as usize, d as usize,
                );
            }
            FlatVecOp::SelectV4 { cmp, l, r, t, f, d } => {
                vec_select(
                    v4_p, v4_u, cmp, l as usize, r as usize, t as usize, f as usize, d as usize,
                );
            }
            FlatVecOp::SelectS1 { cmp, l, r, t, f, d } => {
                vec_select(
                    s1_p, s1_u, cmp, l as usize, r as usize, t as usize, f as usize, d as usize,
                );
            }
            FlatVecOp::SplatS1ToV4 { src, dst } => {
                let s = src as usize;
                let d = dst as usize;
                if *s1_u.add(s) != 0 {
                    (*v4_p.add(d))[0] = (*s1_p.add(s))[0];
                    *v4_u.add(d) = 1;
                } else {
                    *v4_p.add(d) = *s1_p.add(s);
                    *v4_u.add(d) = 0;
                }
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
    u_p: *mut u8,
    idx: usize,
    dst: usize,
) {
    let max_i = (max_len - 1) as isize;
    unsafe {
        if *u_p.add(idx) != 0 {
            let k = (math::floor_s((*b_p.add(idx))[0]) as isize).clamp(0, max_i) as usize;
            (*b_p.add(dst))[0] = tbl[k];
            *u_p.add(dst) = 1;
            return;
        }
        let idx_p = (*b_p.add(idx)).as_ptr();
        if is_uniform16(idx_p) {
            let k = (math::floor_s(*idx_p) as isize).clamp(0, max_i) as usize;
            (*b_p.add(dst))[0] = tbl[k];
            *u_p.add(dst) = 1;
            return;
        }
        let mut out = [0.0; BLK];
        for (f, o) in out.iter_mut().enumerate() {
            let k = (math::floor_s(*idx_p.add(f)) as isize).clamp(0, max_i) as usize;
            *o = tbl[k];
        }
        *b_p.add(dst) = out;
        *u_p.add(dst) = 0;
    }
}

#[inline(never)]
unsafe fn step_flat_vec_non_alu(vop: FlatVecOp, ctx: &mut RecBlockCtx<'_>, lane_f: f64) {
    let s1_p = ctx.s1_blk.as_mut_ptr();
    let s1_u = ctx.s1_uni.as_mut_ptr();
    let v4_p = ctx.v4_blk.as_mut_ptr();
    let v4_u = ctx.v4_uni.as_mut_ptr();
    let active_lane = ctx.active_lane;
    unsafe {
        match vop {
            FlatVecOp::ConstV4 { dst, val } => {
                (*v4_p.add(dst as usize))[0] = val;
                *v4_u.add(dst as usize) = 1;
            }
            FlatVecOp::ConstS1 { dst, val } => {
                (*s1_p.add(dst as usize))[0] = val;
                *s1_u.add(dst as usize) = 1;
            }
            FlatVecOp::VoiceIndexV4 { dst } => {
                (*v4_p.add(dst as usize))[0] = lane_f;
                *v4_u.add(dst as usize) = 1;
            }
            FlatVecOp::StateReadV4 { slot, offset, dst } => {
                let st = &ctx.states[slot as usize];
                let v = st.data[active_lane * (st.group_stride >> 2) + (offset as usize)];
                (*v4_p.add(dst as usize))[0] = v;
                *v4_u.add(dst as usize) = 1;
            }
            FlatVecOp::StateWriteV4 { slot, offset, src } => {
                let st = &mut ctx.states[slot as usize];
                let idx = active_lane * (st.group_stride >> 2) + (offset as usize);
                let s = src as usize;
                let v = if *v4_u.add(s) == 1 {
                    (*v4_p.add(s))[0]
                } else {
                    (*v4_p.add(s))[BLK - 1]
                };
                st.data[idx] = v;
            }
            FlatVecOp::StateReadS1 { slot, offset, dst } => {
                let s_idx = slot as usize;
                let d = dst as usize;
                if ctx.has_kind2 && ctx.ext_kind2_slots.get(s_idx).copied().unwrap_or(false) {
                    let mut first_bits = 0_u64;
                    let mut same = true;
                    for f in 0..BLK {
                        apply_kind2_frame(
                            ctx.states,
                            ctx.ext_kind2_cols,
                            ctx.ext_stride,
                            ctx.ext_stream,
                            ctx.ext_frames,
                            ctx.frame_start + f,
                        );
                        let v = ctx.states[s_idx].data[offset as usize];
                        (*s1_p.add(d))[f] = v;
                        if f == 0 {
                            first_bits = v.to_bits();
                        } else if v.to_bits() != first_bits {
                            same = false;
                        }
                    }
                    *s1_u.add(d) = if same { 2 } else { 0 };
                } else {
                    (*s1_p.add(d))[0] = ctx.states[s_idx].data[offset as usize];
                    *s1_u.add(d) = 1;
                }
            }
            FlatVecOp::StateWriteS1 { slot, offset, src } => {
                let s = src as usize;
                let v = if *s1_u.add(s) == 1 {
                    (*s1_p.add(s))[0]
                } else {
                    (*s1_p.add(s))[BLK - 1]
                };
                ctx.states[slot as usize].data[offset as usize] = v;
            }
            FlatVecOp::ExtractLaneToS1 { src, lane, dst } => {
                let req = lane as usize;
                let s = src as usize;
                let d = dst as usize;
                if req == active_lane && !ctx.poly_sleeping {
                    if *v4_u.add(s) != 0 {
                        (*s1_p.add(d))[0] = (*v4_p.add(s))[0];
                        *s1_u.add(d) = 1;
                    } else {
                        *s1_p.add(d) = *v4_p.add(s);
                        *s1_u.add(d) = 0;
                    }
                } else {
                    (*s1_p.add(d))[0] = ctx.regs_v4[s].lane(req);
                    *s1_u.add(d) = 1;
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
                exec_state_idx_read16(tbl, m, v4_p, v4_u, idx as usize, dst as usize);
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
                exec_state_idx_read16(tbl, m, s1_p, s1_u, idx as usize, dst as usize);
            }
            _ => {}
        }
    }
}

pub fn exec_flat_vec_batch(batch: &[FlatVecOp], ctx: &mut RecBlockCtx<'_>) {
    let s1_p = ctx.s1_blk.as_mut_ptr();
    let s1_u = ctx.s1_uni.as_mut_ptr();
    let v4_p = ctx.v4_blk.as_mut_ptr();
    let v4_u = ctx.v4_uni.as_mut_ptr();
    let lane_f = ctx.active_lane as f64;
    let poly_sleeping = ctx.poly_sleeping;
    for &vop in batch {
        if poly_sleeping && vop.is_poly() {
            continue;
        }
        unsafe {
            if !step_flat_vec_alu(vop, s1_p, s1_u, v4_p, v4_u) {
                step_flat_vec_non_alu(vop, ctx, lane_f);
            }
        }
    }
}
