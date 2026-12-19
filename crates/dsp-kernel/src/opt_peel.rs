//! Fine-grained `(slot, offset)` state disambiguation, 3-way `(P, C, S)` DAG recurrence
//! peeling, decoupleable delay-ring detection, and linear-scan L1 block register coloring.

use alloc::boxed::Box;
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::vec;
use alloc::vec::Vec;

use crate::fast_rec::{FlatVecOp, try_compile_recurrence, try_make_flat_vec_op};
use crate::opt::{
    BlockStep, DelayLagCheck, MultiLaneSplit, OpAccess, PlanStage, ReduceSpec, inspect_op,
};
use crate::solvers::{SolverArena, SolverOp};
use crate::vm::{DecodedOp, ModulatedParam, ParamSpec};

const WHOLE_OFFSET: u64 = 0xFFFF_FFFF;
pub const MIN_BLOCK_DELAY_LAG: f64 = (crate::opt::BLK + 4) as f64;
const MIN_DECOUPLE_DELAY_CAP: usize = crate::opt::BLK * 2 + 8;

#[inline(always)]
fn state_key(slot: usize, offset: u64) -> u64 {
    ((slot as u64) << 32) | offset
}

#[derive(Clone, Copy, Default)]
struct DelayCand {
    touched: bool,
    only_delay: bool,
    cap: usize,
    reads: usize,
    max_read_pos: usize,
    writes: usize,
    write_pos: usize,
    write_top_level: bool,
}

pub(crate) struct SliceStateInfo {
    pub(crate) whole_slot: Vec<bool>,
    pub(crate) delay_slots: Vec<bool>,
    pub(crate) spans: Vec<(usize, usize)>,
}

fn scalar_state_field(op: DecodedOp) -> Option<(usize, usize, bool, bool)> {
    match op {
        DecodedOp::StateReadV4 { slot, offset, .. }
        | DecodedOp::StateReadS1 { slot, offset, .. } => Some((slot, offset, true, false)),
        DecodedOp::StateWriteV4 { slot, offset, .. }
        | DecodedOp::StateWriteS1 { slot, offset, .. } => Some((slot, offset, false, true)),
        DecodedOp::NoiseBipolarV4 { slot, offset, .. }
        | DecodedOp::NoiseBipolarS1 { slot, offset, .. } => Some((slot, offset, true, true)),
        _ => None,
    }
}

pub(crate) fn analyze_slice_states(
    ops: &[DecodedOp],
    base_idx: usize,
    end_excl: usize,
    arena: &SolverArena,
    num_states: usize,
    ignore_delays: &[bool],
) -> SliceStateInfo {
    let mut whole_slot = vec![false; num_states];
    let mut cands = vec![
        DelayCand {
            only_delay: true,
            ..DelayCand::default()
        };
        num_states
    ];
    let mut jump_end = base_idx;
    let mut acc = OpAccess::default();

    for (idx, &op) in ops.iter().enumerate().take(end_excl).skip(base_idx) {
        let top_level = idx >= jump_end;
        match op {
            DecodedOp::JumpIfLeS1 { skip, .. } | DecodedOp::Jump { skip } if skip > 0 => {
                jump_end = jump_end.max((idx + skip + 1).min(end_excl));
            }
            _ => {}
        }
        if let Some((slot, _, _, _)) = scalar_state_field(op) {
            cands[slot].touched = true;
            cands[slot].only_delay = false;
            continue;
        }
        inspect_op(op, arena, &mut acc);
        for &s in acc.r_st.iter().chain(acc.w_st.iter()) {
            whole_slot[s] = true;
            cands[s].touched = true;
        }
        match op {
            DecodedOp::Solver(
                SolverOp::DelayReadV4 { slot, cap, .. } | SolverOp::DelayReadS1 { slot, cap, .. },
            ) => {
                let c = &mut cands[slot];
                if c.cap == 0 {
                    c.cap = cap;
                } else if c.cap != cap {
                    c.only_delay = false;
                }
                c.reads += 1;
                c.max_read_pos = c.max_read_pos.max(idx);
            }
            DecodedOp::Solver(
                SolverOp::DelayWriteV4 { slot, cap, .. } | SolverOp::DelayWriteS1 { slot, cap, .. },
            ) => {
                let c = &mut cands[slot];
                if c.cap == 0 {
                    c.cap = cap;
                } else if c.cap != cap {
                    c.only_delay = false;
                }
                c.writes += 1;
                c.write_pos = idx;
                c.write_top_level = top_level;
            }
            _ => {
                for &s in acc.r_st.iter().chain(acc.w_st.iter()) {
                    cands[s].only_delay = false;
                }
            }
        }
    }

    let mut delay_slots = vec![false; num_states];
    for s in 0..num_states {
        let c = cands[s];
        let ignored = ignore_delays.get(s).copied().unwrap_or(false);
        if !ignored
            && c.touched
            && c.only_delay
            && c.cap >= MIN_DECOUPLE_DELAY_CAP
            && c.reads >= 1
            && c.writes == 1
            && c.write_top_level
            && c.max_read_pos < c.write_pos
        {
            delay_slots[s] = true;
        }
    }

    let mut track: BTreeMap<u64, (usize, usize, bool, bool)> = BTreeMap::new();
    let mut touch = |key: u64, idx: usize, rd: bool, wr: bool| {
        let entry = track.entry(key).or_insert((idx, idx, false, false));
        entry.0 = entry.0.min(idx);
        entry.1 = entry.1.max(idx);
        entry.2 |= rd;
        entry.3 |= wr;
    };

    for (idx, &op) in ops.iter().enumerate().take(end_excl).skip(base_idx) {
        if let Some((slot, off, rd, wr)) = scalar_state_field(op) {
            let key_off = if whole_slot[slot] {
                WHOLE_OFFSET
            } else {
                off as u64
            };
            touch(state_key(slot, key_off), idx, rd, wr);
            continue;
        }
        inspect_op(op, arena, &mut acc);
        for &s in &acc.r_st {
            if !ignore_delays.get(s).copied().unwrap_or(false) {
                touch(state_key(s, WHOLE_OFFSET), idx, true, false);
            }
        }
        for &s in &acc.w_st {
            if !ignore_delays.get(s).copied().unwrap_or(false) {
                touch(state_key(s, WHOLE_OFFSET), idx, false, true);
            }
        }
    }

    let mut spans = Vec::new();
    for &(first, last, rd, wr) in track.values() {
        if rd && wr && first < last {
            spans.push((first, last));
        }
    }
    SliceStateInfo {
        whole_slot,
        delay_slots,
        spans,
    }
}

#[derive(Clone)]
enum CompoundItem {
    Single(DecodedOp),
    Branch {
        lhs: usize,
        rhs: usize,
        then_ops: Vec<DecodedOp>,
        else_ops: Vec<DecodedOp>,
    },
    RawSlice(Vec<DecodedOp>),
}

#[derive(Default)]
struct ItemDeps {
    r_s1: Vec<usize>,
    w_s1: Vec<usize>,
    r_v4: Vec<usize>,
    w_v4: Vec<usize>,
    r_st: Vec<u64>,
    w_st: Vec<u64>,
    delay_r: Vec<usize>,
    delay_w: Vec<usize>,
    ext_effect: bool,
}

fn push_unique<T: Copy + PartialEq>(v: &mut Vec<T>, x: T) {
    if !v.contains(&x) {
        v.push(x);
    }
}

fn record_op_into_item_deps(
    op: DecodedOp,
    arena: &SolverArena,
    whole_slot: &[bool],
    acc: &mut OpAccess,
    out: &mut ItemDeps,
) {
    inspect_op(op, arena, acc);
    for &r in &acc.r_s1 {
        push_unique(&mut out.r_s1, r);
    }
    for &r in &acc.w_s1 {
        push_unique(&mut out.w_s1, r);
    }
    for &r in &acc.r_v4 {
        push_unique(&mut out.r_v4, r);
    }
    for &r in &acc.w_v4 {
        push_unique(&mut out.w_v4, r);
    }
    out.ext_effect |= acc.ext_effect;

    if let Some((slot, off, rd, wr)) = scalar_state_field(op) {
        let key = state_key(
            slot,
            if whole_slot[slot] {
                WHOLE_OFFSET
            } else {
                off as u64
            },
        );
        if rd {
            push_unique(&mut out.r_st, key);
        }
        if wr {
            push_unique(&mut out.w_st, key);
        }
        return;
    }
    match op {
        DecodedOp::Solver(
            SolverOp::DelayReadV4 { slot, .. } | SolverOp::DelayReadS1 { slot, .. },
        ) => push_unique(&mut out.delay_r, slot),
        DecodedOp::Solver(
            SolverOp::DelayWriteV4 { slot, .. } | SolverOp::DelayWriteS1 { slot, .. },
        ) => push_unique(&mut out.delay_w, slot),
        _ => {}
    }
    for &s in &acc.r_st {
        push_unique(&mut out.r_st, state_key(s, WHOLE_OFFSET));
    }
    for &s in &acc.w_st {
        push_unique(&mut out.w_st, state_key(s, WHOLE_OFFSET));
    }
}

fn build_item_deps(item: &CompoundItem, arena: &SolverArena, whole_slot: &[bool]) -> ItemDeps {
    let mut out = ItemDeps::default();
    let mut acc = OpAccess::default();
    match item {
        CompoundItem::Single(op) => {
            record_op_into_item_deps(*op, arena, whole_slot, &mut acc, &mut out);
        }
        CompoundItem::Branch {
            lhs,
            rhs,
            then_ops,
            else_ops,
        } => {
            push_unique(&mut out.r_s1, *lhs);
            push_unique(&mut out.r_s1, *rhs);
            for &op in then_ops.iter().chain(else_ops.iter()) {
                record_op_into_item_deps(op, arena, whole_slot, &mut acc, &mut out);
            }
        }
        CompoundItem::RawSlice(slice) => {
            for &op in slice {
                record_op_into_item_deps(op, arena, whole_slot, &mut acc, &mut out);
            }
        }
    }
    out
}

fn intersects<T: PartialEq>(a: &[T], b: &[T]) -> bool {
    a.iter().any(|x| b.contains(x))
}

fn has_item_edge(u: &ItemDeps, v: &ItemDeps) -> bool {
    u.ext_effect
        || v.ext_effect
        || intersects(&u.w_s1, &v.r_s1)
        || intersects(&u.w_s1, &v.w_s1)
        || intersects(&u.r_s1, &v.w_s1)
        || intersects(&u.w_v4, &v.r_v4)
        || intersects(&u.w_v4, &v.w_v4)
        || intersects(&u.r_v4, &v.w_v4)
        || intersects(&u.w_st, &v.r_st)
        || intersects(&u.w_st, &v.w_st)
        || intersects(&u.r_st, &v.w_st)
}

/// Exact 3-way DAG partition `(P = V \ D, C = D ∩ A, S = D \ A)` preserving relative order.
fn partition_items_pcs(
    items: &[CompoundItem],
    deps: &[ItemDeps],
    readers: &[bool],
    writers: &[bool],
) -> (Vec<CompoundItem>, Vec<CompoundItem>, Vec<CompoundItem>) {
    let n = items.len();
    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    for u in 0..n {
        for v in (u + 1)..n {
            if has_item_edge(&deps[u], &deps[v]) {
                adj[u].push(v);
            }
        }
    }

    let mut in_d = readers.to_vec();
    for u in 0..n {
        if in_d[u] {
            for &v in &adj[u] {
                in_d[v] = true;
            }
        }
    }

    let mut in_a = writers.to_vec();
    for u in (0..n).rev() {
        if !in_a[u] && adj[u].iter().any(|&v| in_a[v]) {
            in_a[u] = true;
        }
    }

    let mut p = Vec::new();
    let mut c = Vec::new();
    let mut s = Vec::new();
    for i in 0..n {
        if !in_d[i] {
            p.push(items[i].clone());
        } else if in_a[i] {
            c.push(items[i].clone());
        } else {
            s.push(items[i].clone());
        }
    }
    (p, c, s)
}

fn parse_compound_items(
    ops: &[DecodedOp],
    arena: &SolverArena,
    num_states: usize,
) -> Vec<CompoundItem> {
    let mut out = Vec::new();
    let mut i = 0_usize;
    while i < ops.len() {
        match ops[i] {
            DecodedOp::JumpIfLeS1 { lhs, rhs, skip: s1 } if s1 > 0 && i + s1 < ops.len() => {
                if let DecodedOp::Jump { skip: s2 } = ops[i + s1]
                    && i + s1 + 1 + s2 <= ops.len()
                {
                    let then_ops = peel_segment_ops(&ops[i + 1..i + s1], arena, num_states);
                    let else_ops =
                        peel_segment_ops(&ops[i + s1 + 1..i + s1 + 1 + s2], arena, num_states);
                    out.push(CompoundItem::Branch {
                        lhs,
                        rhs,
                        then_ops,
                        else_ops,
                    });
                    i += s1 + 1 + s2;
                    continue;
                }
                let end = (i + s1).min(ops.len() - 1);
                out.push(CompoundItem::RawSlice(ops[i..=end].to_vec()));
                i = end + 1;
            }
            DecodedOp::Jump { skip } if skip > 0 => {
                let end = (i + skip).min(ops.len() - 1);
                out.push(CompoundItem::RawSlice(ops[i..=end].to_vec()));
                i = end + 1;
            }
            op => {
                out.push(CompoundItem::Single(op));
                i += 1;
            }
        }
    }
    out
}

fn emit_compound_item(item: CompoundItem, out: &mut Vec<DecodedOp>) {
    match item {
        CompoundItem::Single(op) => out.push(op),
        CompoundItem::Branch {
            lhs,
            rhs,
            mut then_ops,
            mut else_ops,
        } => {
            out.push(DecodedOp::JumpIfLeS1 {
                lhs,
                rhs,
                skip: then_ops.len() + 1,
            });
            out.append(&mut then_ops);
            out.push(DecodedOp::Jump {
                skip: else_ops.len(),
            });
            out.append(&mut else_ops);
        }
        CompoundItem::RawSlice(mut slice) => out.append(&mut slice),
    }
}

struct TarjanState {
    idx: usize,
    dfn: Vec<usize>,
    low: Vec<usize>,
    on_stack: Vec<bool>,
    stack: Vec<usize>,
    comp_of: Vec<usize>,
    comps: Vec<Vec<usize>>,
}

fn tarjan_dfs(u: usize, adj: &[Vec<usize>], st: &mut TarjanState) {
    st.dfn[u] = st.idx;
    st.low[u] = st.idx;
    st.idx += 1;
    st.stack.push(u);
    st.on_stack[u] = true;

    for &v in &adj[u] {
        if st.dfn[v] == usize::MAX {
            tarjan_dfs(v, adj, st);
            st.low[u] = st.low[u].min(st.low[v]);
        } else if st.on_stack[v] {
            st.low[u] = st.low[u].min(st.dfn[v]);
        }
    }

    if st.low[u] == st.dfn[u] {
        let cid = st.comps.len();
        let mut comp = Vec::new();
        while let Some(w) = st.stack.pop() {
            st.on_stack[w] = false;
            st.comp_of[w] = cid;
            comp.push(w);
            if w == u {
                break;
            }
        }
        comp.sort_unstable();
        st.comps.push(comp);
    }
}

fn topo_order_sccs(n: usize, adj: &[Vec<usize>], st: &TarjanState) -> Vec<usize> {
    let c_len = st.comps.len();
    let mut c_adj: Vec<Vec<usize>> = vec![Vec::new(); c_len];
    let mut indeg = vec![0_usize; c_len];
    for (u, nbrs) in adj.iter().enumerate().take(n) {
        let cu = st.comp_of[u];
        for &v in nbrs {
            let cv = st.comp_of[v];
            if cu != cv && !c_adj[cu].contains(&cv) {
                c_adj[cu].push(cv);
                indeg[cv] += 1;
            }
        }
    }
    let mut ready: BTreeSet<(usize, usize)> = BTreeSet::new();
    for (cid, &deg) in indeg.iter().enumerate() {
        if deg == 0 {
            ready.insert((st.comps[cid][0], cid));
        }
    }
    let mut order = Vec::with_capacity(c_len);
    while let Some(&(_, cid)) = ready.iter().next() {
        ready.remove(&(st.comps[cid][0], cid));
        order.push(cid);
        for &nxt in &c_adj[cid] {
            indeg[nxt] -= 1;
            if indeg[nxt] == 0 {
                ready.insert((st.comps[nxt][0], nxt));
            }
        }
    }
    order
}

fn peel_item_span_state(
    items: &[CompoundItem],
    arena: &SolverArena,
    whole_slot: &[bool],
) -> Vec<CompoundItem> {
    let n = items.len();
    if !(3..=300).contains(&n) {
        return items.to_vec();
    }
    let deps: Vec<ItemDeps> = items
        .iter()
        .map(|it| build_item_deps(it, arena, whole_slot))
        .collect();

    let mut key_touches: BTreeMap<u64, Vec<usize>> = BTreeMap::new();
    for (i, d) in deps.iter().enumerate() {
        for &k in d.r_st.iter().chain(d.w_st.iter()) {
            let list = key_touches.entry(k).or_default();
            if list.last().copied() != Some(i) {
                list.push(i);
            }
        }
    }
    if !key_touches.values().any(|v| v.len() >= 2) {
        return items.to_vec();
    }

    let mut adj: Vec<Vec<usize>> = vec![Vec::new(); n];
    for u in 0..n {
        for v in (u + 1)..n {
            if has_item_edge(&deps[u], &deps[v]) {
                adj[u].push(v);
            }
        }
    }
    for touches in key_touches.values() {
        if touches.len() >= 2 {
            for w in touches.windows(2) {
                push_unique(&mut adj[w[0]], w[1]);
            }
            push_unique(&mut adj[*touches.last().unwrap()], touches[0]);
        }
    }

    let mut st = TarjanState {
        idx: 0,
        dfn: vec![usize::MAX; n],
        low: vec![0; n],
        on_stack: vec![false; n],
        stack: Vec::with_capacity(n),
        comp_of: vec![0; n],
        comps: Vec::new(),
    };
    for u in 0..n {
        if st.dfn[u] == usize::MAX {
            tarjan_dfs(u, &adj, &mut st);
        }
    }
    if st.comps.len() <= 1 {
        return items.to_vec();
    }

    let comp_order = topo_order_sccs(n, &adj, &st);
    let mut out = Vec::with_capacity(n);
    for cid in comp_order {
        for &item_idx in &st.comps[cid] {
            out.push(items[item_idx].clone());
        }
    }
    out
}

fn peel_item_span(
    items: &[CompoundItem],
    arena: &SolverArena,
    whole_slot: &[bool],
    delay_slots: &[bool],
) -> Vec<CompoundItem> {
    if items.len() < 3 || items.len() > 350 {
        return items.to_vec();
    }
    let deps: Vec<ItemDeps> = items
        .iter()
        .map(|it| build_item_deps(it, arena, whole_slot))
        .collect();
    let has_delay = deps.iter().any(|d| {
        d.delay_w
            .iter()
            .any(|&s| delay_slots.get(s).copied().unwrap_or(false))
    });
    if has_delay {
        let readers: Vec<bool> = deps
            .iter()
            .map(|d| {
                d.delay_r
                    .iter()
                    .any(|&s| delay_slots.get(s).copied().unwrap_or(false))
            })
            .collect();
        let writers: Vec<bool> = deps
            .iter()
            .map(|d| {
                d.delay_w
                    .iter()
                    .any(|&s| delay_slots.get(s).copied().unwrap_or(false))
            })
            .collect();
        if readers.iter().any(|&b| b) && writers.iter().any(|&b| b) {
            let (p, mut c, s) = partition_items_pcs(items, &deps, &readers, &writers);
            let mut out = peel_item_list(p, arena, whole_slot, &[]);
            out.append(&mut c);
            let mut s_peeled = peel_item_list(s, arena, whole_slot, &[]);
            out.append(&mut s_peeled);
            return out;
        }
    }
    peel_item_span_state(items, arena, whole_slot)
}

fn peel_item_list(
    items: Vec<CompoundItem>,
    arena: &SolverArena,
    whole_slot: &[bool],
    delay_slots: &[bool],
) -> Vec<CompoundItem> {
    if items.len() < 3 {
        return items;
    }
    let deps: Vec<ItemDeps> = items
        .iter()
        .map(|it| build_item_deps(it, arena, whole_slot))
        .collect();
    let mut track: BTreeMap<u64, (usize, usize, bool, bool)> = BTreeMap::new();
    for (idx, d) in deps.iter().enumerate() {
        for &k in &d.r_st {
            let e = track.entry(k).or_insert((idx, idx, false, false));
            e.0 = e.0.min(idx);
            e.1 = e.1.max(idx);
            e.2 = true;
        }
        for &k in &d.w_st {
            let e = track.entry(k).or_insert((idx, idx, false, false));
            e.0 = e.0.min(idx);
            e.1 = e.1.max(idx);
            e.3 = true;
        }
    }
    let mut spans: Vec<(usize, usize)> = track
        .values()
        .filter(|&&(f, l, rd, wr)| rd && wr && f < l)
        .map(|&(f, l, _, _)| (f, l))
        .collect();
    if spans.is_empty() {
        return items;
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

    let mut out = Vec::with_capacity(items.len());
    let mut cursor = 0_usize;
    for (l, r) in merged {
        while cursor < l {
            out.push(items[cursor].clone());
            cursor += 1;
        }
        let mut peeled = peel_item_span(&items[l..=r], arena, whole_slot, delay_slots);
        out.append(&mut peeled);
        cursor = r + 1;
    }
    while cursor < items.len() {
        out.push(items[cursor].clone());
        cursor += 1;
    }
    out
}

pub(crate) fn peel_segment_ops(
    ops: &[DecodedOp],
    arena: &SolverArena,
    num_states: usize,
) -> Vec<DecodedOp> {
    if ops.len() < 3 {
        return ops.to_vec();
    }
    let info = analyze_slice_states(ops, 0, ops.len(), arena, num_states, &[]);
    let items = parse_compound_items(ops, arena, num_states);
    let peeled = peel_item_list(items, arena, &info.whole_slot, &info.delay_slots);
    let mut out = Vec::with_capacity(ops.len());
    for it in peeled {
        emit_compound_item(it, &mut out);
    }
    out
}

/// Checks if `[l..=r]` contains decoupleable delay slots whose `lag` registers are never written
/// inside `[l..=r]`, returning `(active_delay_slots_mask, lag_checks)`.
pub(crate) fn try_extract_delay_checks(
    ops: &[DecodedOp],
    l: usize,
    r: usize,
    arena: &SolverArena,
    delay_slots: &[bool],
) -> Option<(Vec<bool>, Vec<DelayLagCheck>)> {
    let mut active = vec![false; delay_slots.len()];
    let mut any_active = false;
    let mut wrote_s1 = Vec::new();
    let mut wrote_v4 = Vec::new();
    let mut acc = OpAccess::default();

    for &op in &ops[l..=r] {
        inspect_op(op, arena, &mut acc);
        wrote_s1.extend_from_slice(&acc.w_s1);
        wrote_v4.extend_from_slice(&acc.w_v4);
        if let DecodedOp::Solver(
            SolverOp::DelayWriteV4 { slot, .. } | SolverOp::DelayWriteS1 { slot, .. },
        ) = op
            && delay_slots.get(slot).copied().unwrap_or(false)
        {
            active[slot] = true;
            any_active = true;
        }
    }
    if !any_active {
        return None;
    }

    let mut checks = Vec::new();
    for &op in &ops[l..=r] {
        match op {
            DecodedOp::Solver(SolverOp::DelayReadV4 { slot, cap, lag, .. }) if active[slot] => {
                if wrote_v4.contains(&lag) || cap < MIN_DECOUPLE_DELAY_CAP {
                    return None;
                }
                checks.push(DelayLagCheck {
                    poly: true,
                    lag_reg: lag,
                    min_lag: MIN_BLOCK_DELAY_LAG,
                    max_lag: (cap - 2) as f64,
                });
            }
            DecodedOp::Solver(SolverOp::DelayReadS1 { slot, cap, lag, .. }) if active[slot] => {
                if wrote_s1.contains(&lag) || cap < MIN_DECOUPLE_DELAY_CAP {
                    return None;
                }
                checks.push(DelayLagCheck {
                    poly: false,
                    lag_reg: lag,
                    min_lag: MIN_BLOCK_DELAY_LAG,
                    max_lag: (cap - 2) as f64,
                });
            }
            _ => {}
        }
    }
    if checks.is_empty() {
        return None;
    }
    Some((active, checks))
}

fn linear_scan_color_map(
    num_regs: usize,
    pinned: &[bool],
    first_touch: &[usize],
    last_touch: &[usize],
) -> Vec<usize> {
    let mut map: Vec<usize> = (0..num_regs).collect();
    let free_pool: Vec<usize> = (0..num_regs).filter(|&r| !pinned[r]).collect();
    if free_pool.len() <= 8 {
        return map;
    }
    let mut intervals: Vec<(usize, usize, usize)> = (0..num_regs)
        .filter(|&r| !pinned[r] && first_touch[r] != usize::MAX)
        .map(|r| (first_touch[r], last_touch[r], r))
        .collect();
    intervals.sort_unstable_by_key(|&(s, e, r)| (s, e, r));

    let mut active: Vec<(usize, usize)> = Vec::new(); // (end_pos, pool_idx)
    let mut avail: Vec<usize> = (0..free_pool.len()).rev().collect();

    for (start, end, orig_r) in intervals {
        let mut i = 0;
        while i < active.len() {
            if active[i].0 < start {
                let (_, p_idx) = active.swap_remove(i);
                avail.push(p_idx);
            } else {
                i += 1;
            }
        }
        // Pick lowest pool_idx for tightest L1 cache packing.
        if let Some((best_pos, &best_p)) = avail.iter().enumerate().min_by_key(|&(_, &p)| p) {
            avail.swap_remove(best_pos);
            map[orig_r] = free_pool[best_p];
            active.push((end, best_p));
        }
    }
    map
}

fn remap_solver_op(
    sop: SolverOp,
    map_s1: &[usize],
    map_v4: &[usize],
    arena_used: &mut bool,
) -> SolverOp {
    match sop {
        SolverOp::DelayReadV4 {
            slot,
            cap,
            lag,
            interp,
            dst,
        } => SolverOp::DelayReadV4 {
            slot,
            cap,
            lag: map_v4[lag],
            interp,
            dst: map_v4[dst],
        },
        SolverOp::DelayReadS1 {
            slot,
            cap,
            lag,
            interp,
            dst,
        } => SolverOp::DelayReadS1 {
            slot,
            cap,
            lag: map_s1[lag],
            interp,
            dst: map_s1[dst],
        },
        SolverOp::DelayWriteV4 { slot, cap, src } => SolverOp::DelayWriteV4 {
            slot,
            cap,
            src: map_v4[src],
        },
        SolverOp::DelayWriteS1 { slot, cap, src } => SolverOp::DelayWriteS1 {
            slot,
            cap,
            src: map_s1[src],
        },
        SolverOp::TableLerpV4 {
            table_slot,
            offset,
            len,
            pos,
            dst,
        } => SolverOp::TableLerpV4 {
            table_slot,
            offset,
            len,
            pos: map_v4[pos],
            dst: map_v4[dst],
        },
        SolverOp::TableLerpS1 {
            table_slot,
            offset,
            len,
            pos,
            dst,
        } => SolverOp::TableLerpS1 {
            table_slot,
            offset,
            len,
            pos: map_s1[pos],
            dst: map_s1[dst],
        },
        SolverOp::PiecewiseCurveV4 {
            table_slot,
            count,
            x,
            dst,
        } => SolverOp::PiecewiseCurveV4 {
            table_slot,
            count,
            x: map_v4[x],
            dst: map_v4[dst],
        },
        SolverOp::PiecewiseCurveS1 {
            table_slot,
            count,
            x,
            dst,
        } => SolverOp::PiecewiseCurveS1 {
            table_slot,
            count,
            x: map_s1[x],
            dst: map_s1[dst],
        },
        SolverOp::Allpass1ChainV4 {
            slot,
            offset,
            stages,
            x,
            k,
            dst,
        } => SolverOp::Allpass1ChainV4 {
            slot,
            offset,
            stages,
            x: map_v4[x],
            k: map_v4[k],
            dst: map_v4[dst],
        },
        SolverOp::Allpass1ChainS1 {
            slot,
            offset,
            stages,
            x,
            k,
            dst,
        } => SolverOp::Allpass1ChainS1 {
            slot,
            offset,
            stages,
            x: map_s1[x],
            k: map_s1[k],
            dst: map_s1[dst],
        },
        SolverOp::Allpass2ChainV4 {
            slot,
            offset,
            branch,
            x,
            dst,
        } => SolverOp::Allpass2ChainV4 {
            slot,
            offset,
            branch,
            x: map_v4[x],
            dst: map_v4[dst],
        },
        SolverOp::Allpass2ChainS1 {
            slot,
            offset,
            branch,
            x,
            dst,
        } => SolverOp::Allpass2ChainS1 {
            slot,
            offset,
            branch,
            x: map_s1[x],
            dst: map_s1[dst],
        },
        SolverOp::ModalBankV4 {
            slot,
            modes,
            drive,
            power_limit,
            dst_im,
            dst_re,
        } => SolverOp::ModalBankV4 {
            slot,
            modes,
            drive: map_v4[drive],
            power_limit,
            dst_im: map_v4[dst_im],
            dst_re: map_v4[dst_re],
        },
        SolverOp::ModalBankS1 {
            slot,
            modes,
            drive,
            power_limit,
            dst_im,
            dst_re,
        } => SolverOp::ModalBankS1 {
            slot,
            modes,
            drive: map_s1[drive],
            power_limit,
            dst_im: map_s1[dst_im],
            dst_re: map_s1[dst_re],
        },
        other => {
            *arena_used = true;
            other
        }
    }
}

fn remap_decoded_op(op: DecodedOp, map_s1: &[usize], map_v4: &[usize]) -> DecodedOp {
    match op {
        DecodedOp::ConstV4 { dst, val } => DecodedOp::ConstV4 {
            dst: map_v4[dst],
            val,
        },
        DecodedOp::ConstS1 { dst, val } => DecodedOp::ConstS1 {
            dst: map_s1[dst],
            val,
        },
        DecodedOp::VoiceIndexV4 { dst } => DecodedOp::VoiceIndexV4 { dst: map_v4[dst] },
        DecodedOp::SplatS1ToV4 { src, dst } => DecodedOp::SplatS1ToV4 {
            src: map_s1[src],
            dst: map_v4[dst],
        },
        DecodedOp::WriteLaneFromS1 { src, lane, dst } => DecodedOp::WriteLaneFromS1 {
            src: map_s1[src],
            lane,
            dst: map_v4[dst],
        },
        DecodedOp::ExtractLaneToS1 { src, lane, dst } => DecodedOp::ExtractLaneToS1 {
            src: map_v4[src],
            lane,
            dst: map_s1[dst],
        },
        DecodedOp::ReduceV4ToS1 { src, method, dst } => DecodedOp::ReduceV4ToS1 {
            src: map_v4[src],
            method,
            dst: map_s1[dst],
        },
        DecodedOp::StateReadV4 { slot, offset, dst } => DecodedOp::StateReadV4 {
            slot,
            offset,
            dst: map_v4[dst],
        },
        DecodedOp::StateWriteV4 { slot, offset, src } => DecodedOp::StateWriteV4 {
            slot,
            offset,
            src: map_v4[src],
        },
        DecodedOp::StateReadS1 { slot, offset, dst } => DecodedOp::StateReadS1 {
            slot,
            offset,
            dst: map_s1[dst],
        },
        DecodedOp::StateWriteS1 { slot, offset, src } => DecodedOp::StateWriteS1 {
            slot,
            offset,
            src: map_s1[src],
        },
        DecodedOp::StateIndexReadV4 {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => DecodedOp::StateIndexReadV4 {
            slot,
            base,
            max_len,
            idx: map_v4[idx],
            dst: map_v4[dst],
        },
        DecodedOp::StateIndexReadS1 {
            slot,
            base,
            max_len,
            idx,
            dst,
        } => DecodedOp::StateIndexReadS1 {
            slot,
            base,
            max_len,
            idx: map_s1[idx],
            dst: map_s1[dst],
        },
        DecodedOp::StateIndexWriteS1 {
            slot,
            base,
            max_len,
            idx,
            src,
        } => DecodedOp::StateIndexWriteS1 {
            slot,
            base,
            max_len,
            idx: map_s1[idx],
            src: map_s1[src],
        },
        DecodedOp::NoiseBipolarV4 { slot, offset, dst } => DecodedOp::NoiseBipolarV4 {
            slot,
            offset,
            dst: map_v4[dst],
        },
        DecodedOp::NoiseBipolarS1 { slot, offset, dst } => DecodedOp::NoiseBipolarS1 {
            slot,
            offset,
            dst: map_s1[dst],
        },
        DecodedOp::UnaryV4 { kind, src, dst } => DecodedOp::UnaryV4 {
            kind,
            src: map_v4[src],
            dst: map_v4[dst],
        },
        DecodedOp::UnaryS1 { kind, src, dst } => DecodedOp::UnaryS1 {
            kind,
            src: map_s1[src],
            dst: map_s1[dst],
        },
        DecodedOp::BinaryV4 {
            kind,
            lhs,
            rhs,
            dst,
        } => DecodedOp::BinaryV4 {
            kind,
            lhs: map_v4[lhs],
            rhs: map_v4[rhs],
            dst: map_v4[dst],
        },
        DecodedOp::BinaryS1 {
            kind,
            lhs,
            rhs,
            dst,
        } => DecodedOp::BinaryS1 {
            kind,
            lhs: map_s1[lhs],
            rhs: map_s1[rhs],
            dst: map_s1[dst],
        },
        DecodedOp::TernaryV4 { kind, a, b, c, dst } => DecodedOp::TernaryV4 {
            kind,
            a: map_v4[a],
            b: map_v4[b],
            c: map_v4[c],
            dst: map_v4[dst],
        },
        DecodedOp::TernaryS1 { kind, a, b, c, dst } => DecodedOp::TernaryS1 {
            kind,
            a: map_s1[a],
            b: map_s1[b],
            c: map_s1[c],
            dst: map_s1[dst],
        },
        DecodedOp::SelectV4 {
            cmp,
            lhs,
            rhs,
            t,
            f,
            dst,
        } => DecodedOp::SelectV4 {
            cmp,
            lhs: map_v4[lhs],
            rhs: map_v4[rhs],
            t: map_v4[t],
            f: map_v4[f],
            dst: map_v4[dst],
        },
        DecodedOp::SelectS1 {
            cmp,
            lhs,
            rhs,
            t,
            f,
            dst,
        } => DecodedOp::SelectS1 {
            cmp,
            lhs: map_s1[lhs],
            rhs: map_s1[rhs],
            t: map_s1[t],
            f: map_s1[f],
            dst: map_s1[dst],
        },
        DecodedOp::JumpIfLeS1 { lhs, rhs, skip } => DecodedOp::JumpIfLeS1 {
            lhs: map_s1[lhs],
            rhs: map_s1[rhs],
            skip,
        },
        DecodedOp::Jump { skip } => DecodedOp::Jump { skip },
        DecodedOp::Solver(sop) => {
            let mut unused = false;
            DecodedOp::Solver(remap_solver_op(sop, map_s1, map_v4, &mut unused))
        }
    }
}

fn remap_steps(steps: &[BlockStep], map_s1: &[usize], map_v4: &[usize]) -> Vec<BlockStep> {
    steps
        .iter()
        .map(|st| match st {
            BlockStep::EvalModParam { .. }
            | BlockStep::Recurrence { .. }
            | BlockStep::VecBatch(_) => st.clone(),
            BlockStep::SingleOp(op) => BlockStep::SingleOp(remap_decoded_op(*op, map_s1, map_v4)),
            BlockStep::DelayRead16 {
                poly,
                slot,
                cap,
                lag,
                interp,
                dst,
            } => BlockStep::DelayRead16 {
                poly: *poly,
                slot: *slot,
                cap: *cap,
                lag: if *poly { map_v4[*lag] } else { map_s1[*lag] },
                interp: *interp,
                dst: if *poly { map_v4[*dst] } else { map_s1[*dst] },
            },
            BlockStep::DelayWrite16 {
                poly,
                slot,
                cap,
                src,
            } => BlockStep::DelayWrite16 {
                poly: *poly,
                slot: *slot,
                cap: *cap,
                src: if *poly { map_v4[*src] } else { map_s1[*src] },
            },
            BlockStep::UniformBranch {
                lhs,
                rhs,
                start,
                end,
                then_steps,
                else_steps,
            } => BlockStep::UniformBranch {
                lhs: map_s1[*lhs],
                rhs: map_s1[*rhs],
                start: *start,
                end: *end,
                then_steps: remap_steps(then_steps, map_s1, map_v4),
                else_steps: remap_steps(else_steps, map_s1, map_v4),
            },
            BlockStep::GuardedDelay {
                checks,
                fast_steps,
                start,
                end,
            } => BlockStep::GuardedDelay {
                checks: checks
                    .iter()
                    .map(|c| DelayLagCheck {
                        poly: c.poly,
                        lag_reg: if c.poly {
                            map_v4[c.lag_reg]
                        } else {
                            map_s1[c.lag_reg]
                        },
                        min_lag: c.min_lag,
                        max_lag: c.max_lag,
                    })
                    .collect(),
                fast_steps: remap_steps(fast_steps, map_s1, map_v4),
                start: *start,
                end: *end,
            },
        })
        .collect()
}

fn expand_loop_ranges(
    steps: &[BlockStep],
    first_s1: &mut [usize],
    last_s1: &mut [usize],
    first_v4: &mut [usize],
    last_v4: &mut [usize],
) {
    for st in steps {
        match st {
            BlockStep::Recurrence { start, end, .. } => {
                for r in 0..first_s1.len() {
                    if first_s1[r] <= *end && last_s1[r] >= *start {
                        first_s1[r] = first_s1[r].min(*start);
                        last_s1[r] = last_s1[r].max(*end);
                    }
                }
                for r in 0..first_v4.len() {
                    if first_v4[r] <= *end && last_v4[r] >= *start {
                        first_v4[r] = first_v4[r].min(*start);
                        last_v4[r] = last_v4[r].max(*end);
                    }
                }
            }
            BlockStep::GuardedDelay {
                fast_steps,
                start,
                end,
                ..
            } => {
                expand_loop_ranges(fast_steps, first_s1, last_s1, first_v4, last_v4);
                for r in 0..first_s1.len() {
                    if first_s1[r] <= *end && last_s1[r] >= *start {
                        first_s1[r] = first_s1[r].min(*start);
                        last_s1[r] = last_s1[r].max(*end);
                    }
                }
                for r in 0..first_v4.len() {
                    if first_v4[r] <= *end && last_v4[r] >= *start {
                        first_v4[r] = first_v4[r].min(*start);
                        last_v4[r] = last_v4[r].max(*end);
                    }
                }
            }
            BlockStep::UniformBranch {
                then_steps,
                else_steps,
                ..
            } => {
                expand_loop_ranges(then_steps, first_s1, last_s1, first_v4, last_v4);
                expand_loop_ranges(else_steps, first_s1, last_s1, first_v4, last_v4);
            }
            _ => {}
        }
    }
}

/// Builds L1-colored `(colored_ops, colored_stages)` by mapping purely intra-block temporary
/// registers onto the lowest non-pinned slots. Arena-referenced registers (such as `SvfZdf`,
/// `Biquad`, `Fdn8`, or cold solvers whose register numbers live inside `SolverArena`) are pinned
/// automatically so `SolverArena` requires zero mutation.
pub(crate) fn build_colored_execution(
    sample_ops: &[DecodedOp],
    stages: &[PlanStage],
    arena: &SolverArena,
    mut pin_s1: Vec<bool>,
    mut pin_v4: Vec<bool>,
) -> (Vec<DecodedOp>, Vec<PlanStage>, Vec<bool>, Vec<bool>) {
    let num_s1 = pin_s1.len();
    let num_v4 = pin_v4.len();
    let mut first_s1 = vec![usize::MAX; num_s1];
    let mut last_s1 = vec![0_usize; num_s1];
    let mut first_v4 = vec![usize::MAX; num_v4];
    let mut last_v4 = vec![0_usize; num_v4];
    let dummy_s1: Vec<usize> = (0..num_s1).collect();
    let dummy_v4: Vec<usize> = (0..num_v4).collect();
    let mut acc = OpAccess::default();

    for (idx, &op) in sample_ops.iter().enumerate() {
        inspect_op(op, arena, &mut acc);
        let mut uses_arena = false;
        if let DecodedOp::Solver(sop) = op {
            let _ = remap_solver_op(sop, &dummy_s1, &dummy_v4, &mut uses_arena);
        }
        for &r in acc.r_s1.iter().chain(acc.w_s1.iter()) {
            first_s1[r] = first_s1[r].min(idx);
            last_s1[r] = last_s1[r].max(idx);
            if uses_arena {
                pin_s1[r] = true;
            }
        }
        if let DecodedOp::SplatS1ToV4 { src, .. } = op {
            first_s1[src] = 0;
            last_s1[src] = sample_ops.len();
        }
        if let DecodedOp::JumpIfLeS1 { lhs, rhs, .. } = op {
            first_s1[lhs] = 0;
            last_s1[lhs] = sample_ops.len();
            first_s1[rhs] = 0;
            last_s1[rhs] = sample_ops.len();
        }
        for &r in acc.r_v4.iter().chain(acc.w_v4.iter()) {
            first_v4[r] = first_v4[r].min(idx);
            last_v4[r] = last_v4[r].max(idx);
            if uses_arena {
                pin_v4[r] = true;
            }
        }
    }

    for stg in stages {
        if let PlanStage::Sample { steps } = stg {
            expand_loop_ranges(
                steps,
                &mut first_s1,
                &mut last_s1,
                &mut first_v4,
                &mut last_v4,
            );
        }
    }

    let map_s1 = linear_scan_color_map(num_s1, &pin_s1, &first_s1, &last_s1);
    let map_v4 = linear_scan_color_map(num_v4, &pin_v4, &first_v4, &last_v4);

    let colored_ops: Vec<DecodedOp> = sample_ops
        .iter()
        .map(|&op| remap_decoded_op(op, &map_s1, &map_v4))
        .collect();
    let colored_stages: Vec<PlanStage> = stages
        .iter()
        .map(|stg| match stg {
            PlanStage::Tick {
                seg_idx,
                sync_s1,
                sync_v4,
                out_s1,
                out_v4,
            } => PlanStage::Tick {
                seg_idx: *seg_idx,
                sync_s1: sync_s1.clone(),
                sync_v4: sync_v4.clone(),
                out_s1: out_s1.iter().copied().filter(|&r| pin_s1[r]).collect(),
                out_v4: out_v4.iter().copied().filter(|&r| pin_v4[r]).collect(),
            },
            PlanStage::Sample { steps } => PlanStage::Sample {
                steps: remap_steps(steps, &map_s1, &map_v4),
            },
        })
        .collect();
    (colored_ops, colored_stages, pin_s1, pin_v4)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn scan_liveness_slice(
    ops: &[DecodedOp],
    mut i: usize,
    limit: usize,
    arena: &SolverArena,
    live_s1: &mut [bool],
    live_v4: &mut [bool],
    killed_s1: &mut [bool],
    killed_v4: &mut [bool],
) {
    let mut acc = OpAccess::default();
    while i < limit {
        if let DecodedOp::JumpIfLeS1 { lhs, rhs, skip: s1 } = ops[i]
            && s1 > 0
            && i + 1 + s1 <= limit
        {
            if !killed_s1[lhs] {
                live_s1[lhs] = true;
            }
            if !killed_s1[rhs] {
                live_s1[rhs] = true;
            }
            let j_mid = i + s1;
            if let DecodedOp::Jump { skip: s2 } = ops[j_mid]
                && j_mid + 1 + s2 <= limit
            {
                let mut kt_s1 = killed_s1.to_vec();
                let mut kt_v4 = killed_v4.to_vec();
                let mut ke_s1 = killed_s1.to_vec();
                let mut ke_v4 = killed_v4.to_vec();
                scan_liveness_slice(
                    ops,
                    i + 1,
                    j_mid,
                    arena,
                    live_s1,
                    live_v4,
                    &mut kt_s1,
                    &mut kt_v4,
                );
                scan_liveness_slice(
                    ops,
                    j_mid + 1,
                    j_mid + 1 + s2,
                    arena,
                    live_s1,
                    live_v4,
                    &mut ke_s1,
                    &mut ke_v4,
                );
                for r in 0..killed_s1.len() {
                    killed_s1[r] = kt_s1[r] && ke_s1[r];
                }
                for r in 0..killed_v4.len() {
                    killed_v4[r] = kt_v4[r] && ke_v4[r];
                }
                i = j_mid + 1 + s2;
                continue;
            }
            let mut kt_s1 = killed_s1.to_vec();
            let mut kt_v4 = killed_v4.to_vec();
            scan_liveness_slice(
                ops,
                i + 1,
                i + 1 + s1,
                arena,
                live_s1,
                live_v4,
                &mut kt_s1,
                &mut kt_v4,
            );
            i += 1 + s1;
            continue;
        }
        if let DecodedOp::Jump { skip } = ops[i]
            && skip > 0
            && i + 1 + skip <= limit
        {
            i += 1 + skip;
            continue;
        }
        inspect_op(ops[i], arena, &mut acc);
        for &r in &acc.r_s1 {
            if !killed_s1[r] {
                live_s1[r] = true;
            }
        }
        for &r in &acc.r_v4 {
            if !killed_v4[r] {
                live_v4[r] = true;
            }
        }
        for &r in &acc.w_s1 {
            killed_s1[r] = true;
        }
        for &r in &acc.w_v4 {
            killed_v4[r] = true;
        }
        i += 1;
    }
}

fn compute_live_after_end(
    ops: &[DecodedOp],
    end: usize,
    arena: &SolverArena,
    pin_s1: &[bool],
    pin_v4: &[bool],
) -> (Vec<bool>, Vec<bool>) {
    let mut live_s1 = vec![false; pin_s1.len()];
    let mut live_v4 = vec![false; pin_v4.len()];
    let mut killed_s1 = vec![false; pin_s1.len()];
    let mut killed_v4 = vec![false; pin_v4.len()];
    if end + 1 < ops.len() {
        scan_liveness_slice(
            ops,
            end + 1,
            ops.len(),
            arena,
            &mut live_s1,
            &mut live_v4,
            &mut killed_s1,
            &mut killed_v4,
        );
    }
    for r in 0..pin_s1.len() {
        if pin_s1[r] && !killed_s1[r] {
            live_s1[r] = true;
        }
    }
    for r in 0..pin_v4.len() {
        if pin_v4[r] && !killed_v4[r] {
            live_v4[r] = true;
        }
    }
    (live_s1, live_v4)
}

fn attach_steps_recs(
    ops: &[DecodedOp],
    steps: &mut [BlockStep],
    arena: &SolverArena,
    pin_s1: &[bool],
    pin_v4: &[bool],
) {
    for st in steps {
        match st {
            BlockStep::Recurrence {
                start,
                end,
                compiled,
            } => {
                let (live_s1, live_v4) = compute_live_after_end(ops, *end, arena, pin_s1, pin_v4);
                *compiled = try_compile_recurrence(ops, *start, *end, arena, &live_s1, &live_v4)
                    .map(Box::new);
            }
            BlockStep::UniformBranch {
                then_steps,
                else_steps,
                ..
            } => {
                attach_steps_recs(ops, then_steps, arena, pin_s1, pin_v4);
                attach_steps_recs(ops, else_steps, arena, pin_s1, pin_v4);
            }
            BlockStep::GuardedDelay { fast_steps, .. } => {
                attach_steps_recs(ops, fast_steps, arena, pin_s1, pin_v4);
            }
            _ => {}
        }
    }
}

fn batch_step_vec_ops(steps: &mut Vec<BlockStep>) {
    for st in steps.iter_mut() {
        match st {
            BlockStep::UniformBranch {
                then_steps,
                else_steps,
                ..
            } => {
                batch_step_vec_ops(then_steps);
                batch_step_vec_ops(else_steps);
            }
            BlockStep::GuardedDelay { fast_steps, .. } => {
                batch_step_vec_ops(fast_steps);
            }
            _ => {}
        }
    }
    let old = core::mem::take(steps);
    let mut out = Vec::with_capacity(old.len());
    let mut pending_vec: Vec<FlatVecOp> = Vec::new();
    let flush = |out: &mut Vec<BlockStep>, pv: &mut Vec<FlatVecOp>| {
        if !pv.is_empty() {
            let boxed = core::mem::take(pv).into_boxed_slice();
            out.push(BlockStep::VecBatch(boxed));
        }
    };
    for st in old {
        if let BlockStep::SingleOp(op) = st
            && let Some(vop) = try_make_flat_vec_op(op)
        {
            pending_vec.push(vop);
            continue;
        }
        flush(&mut out, &mut pending_vec);
        out.push(st);
    }
    flush(&mut out, &mut pending_vec);
    *steps = out;
}

pub(crate) fn attach_compiled_recurrences(
    ops: &[DecodedOp],
    stages: &mut [PlanStage],
    arena: &SolverArena,
    pin_s1: &[bool],
    pin_v4: &[bool],
) {
    for stg in stages {
        if let PlanStage::Sample { steps } = stg {
            attach_steps_recs(ops, steps, arena, pin_s1, pin_v4);
            batch_step_vec_ops(steps);
        }
    }
}

fn is_poly_prefix_op_safe(op: DecodedOp, written_states: &[bool]) -> bool {
    match op {
        DecodedOp::StateWriteS1 { .. }
        | DecodedOp::StateIndexWriteS1 { .. }
        | DecodedOp::NoiseBipolarS1 { .. }
        | DecodedOp::ReduceV4ToS1 { .. }
        | DecodedOp::ExtractLaneToS1 { .. }
        | DecodedOp::WriteLaneFromS1 { .. } => false,
        DecodedOp::StateReadS1 { slot, .. } | DecodedOp::StateIndexReadS1 { slot, .. } => {
            !written_states.get(slot).copied().unwrap_or(true)
        }
        DecodedOp::Solver(SolverOp::VoiceAllocateV4 { .. }) => false,
        DecodedOp::Solver(sop) => {
            matches!(
                sop,
                SolverOp::TableLerpS1 { .. }
                    | SolverOp::PiecewiseCurveS1 { .. }
                    | SolverOp::CoupledNetV4(_)
                    | SolverOp::FftConvolverV4 { .. }
                    | SolverOp::SamplePlayV4(_)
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
        _ => true,
    }
}

fn is_flat_vec_poly_safe(vop: FlatVecOp, written_states: &[bool]) -> bool {
    match vop {
        FlatVecOp::StateWriteS1 { .. } | FlatVecOp::ExtractLaneToS1 { .. } => false,
        FlatVecOp::StateReadS1 { slot, .. } | FlatVecOp::StateIdxReadS1 { slot, .. } => {
            !written_states.get(slot as usize).copied().unwrap_or(true)
        }
        _ => true,
    }
}

fn is_flat_vec_shared_safe(vop: FlatVecOp) -> bool {
    !vop.is_poly() && !matches!(vop, FlatVecOp::ExtractLaneToS1 { .. })
}

fn is_poly_prefix_step_safe(
    step: &BlockStep,
    ops: &[DecodedOp],
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    written_states: &[bool],
) -> bool {
    match step {
        BlockStep::EvalModParam { mp_idx, .. } => modulated_params
            .get(*mp_idx)
            .and_then(|mp| param_specs.get(mp.param_idx))
            .is_some_and(|sp| sp.is_v4),
        BlockStep::DelayRead16 { poly, .. } | BlockStep::DelayWrite16 { poly, .. } => *poly,
        BlockStep::SingleOp(op) => is_poly_prefix_op_safe(*op, written_states),
        BlockStep::VecBatch(batch) => batch
            .iter()
            .all(|&vop| is_flat_vec_poly_safe(vop, written_states)),
        BlockStep::Recurrence { start, end, .. } | BlockStep::GuardedDelay { start, end, .. } => {
            ops[*start..=*end]
                .iter()
                .all(|&op| is_poly_prefix_op_safe(op, written_states))
        }
        BlockStep::UniformBranch {
            start,
            end,
            then_steps,
            else_steps,
            ..
        } => {
            ops[*start..=*end]
                .iter()
                .all(|&op| is_poly_prefix_op_safe(op, written_states))
                && then_steps.iter().all(|s| {
                    is_poly_prefix_step_safe(s, ops, param_specs, modulated_params, written_states)
                })
                && else_steps.iter().all(|s| {
                    is_poly_prefix_step_safe(s, ops, param_specs, modulated_params, written_states)
                })
        }
    }
}

fn is_shared_suffix_op_safe(op: DecodedOp, arena: &SolverArena) -> bool {
    let mut acc = OpAccess::default();
    inspect_op(op, arena, &mut acc);
    if !acc.r_v4.is_empty() || !acc.w_v4.is_empty() {
        return false;
    }
    !matches!(
        op,
        DecodedOp::ConstV4 { .. }
            | DecodedOp::VoiceIndexV4 { .. }
            | DecodedOp::SplatS1ToV4 { .. }
            | DecodedOp::StateReadV4 { .. }
            | DecodedOp::StateWriteV4 { .. }
            | DecodedOp::StateIndexReadV4 { .. }
            | DecodedOp::NoiseBipolarV4 { .. }
            | DecodedOp::ReduceV4ToS1 { .. }
            | DecodedOp::ExtractLaneToS1 { .. }
            | DecodedOp::WriteLaneFromS1 { .. }
    )
}

fn is_shared_suffix_step_safe(
    step: &BlockStep,
    ops: &[DecodedOp],
    arena: &SolverArena,
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
) -> bool {
    match step {
        BlockStep::EvalModParam { mp_idx, .. } => modulated_params.get(*mp_idx).is_some_and(|mp| {
            param_specs.get(mp.param_idx).is_some_and(|sp| !sp.is_v4)
                && !mp
                    .routes
                    .iter()
                    .any(|r| r.src_is_v4 || (r.has_side && r.side_is_v4))
        }),
        BlockStep::DelayRead16 { poly, .. } | BlockStep::DelayWrite16 { poly, .. } => !*poly,
        BlockStep::SingleOp(op) => is_shared_suffix_op_safe(*op, arena),
        BlockStep::VecBatch(batch) => batch.iter().all(|&vop| is_flat_vec_shared_safe(vop)),
        BlockStep::Recurrence { start, end, .. } | BlockStep::GuardedDelay { start, end, .. } => {
            ops[*start..=*end]
                .iter()
                .all(|&op| is_shared_suffix_op_safe(op, arena))
        }
        BlockStep::UniformBranch {
            start,
            end,
            then_steps,
            else_steps,
            ..
        } => {
            ops[*start..=*end]
                .iter()
                .all(|&op| is_shared_suffix_op_safe(op, arena))
                && then_steps.iter().all(|s| {
                    is_shared_suffix_step_safe(s, ops, arena, param_specs, modulated_params)
                })
                && else_steps.iter().all(|s| {
                    is_shared_suffix_step_safe(s, ops, arena, param_specs, modulated_params)
                })
        }
    }
}

fn collect_step_s1_touch(
    step: &BlockStep,
    ops: &[DecodedOp],
    arena: &SolverArena,
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    reads: &mut Vec<usize>,
    writes: &mut Vec<usize>,
) {
    match step {
        BlockStep::EvalModParam { mp_idx, .. } => {
            if let Some(mp) = modulated_params.get(*mp_idx) {
                for r in &mp.routes {
                    if !r.src_is_v4 {
                        reads.push(r.src_reg);
                    }
                    if r.has_side && !r.side_is_v4 {
                        reads.push(r.side_reg);
                    }
                }
                if let Some(sp) = param_specs.get(mp.param_idx)
                    && !sp.is_v4
                {
                    writes.push(sp.out_reg);
                }
            }
        }
        BlockStep::DelayRead16 {
            poly: false,
            lag,
            dst,
            ..
        } => {
            reads.push(*lag);
            writes.push(*dst);
        }
        BlockStep::DelayWrite16 {
            poly: false, src, ..
        } => reads.push(*src),
        BlockStep::SingleOp(op) => {
            let mut acc = OpAccess::default();
            inspect_op(*op, arena, &mut acc);
            reads.extend_from_slice(&acc.r_s1);
            writes.extend_from_slice(&acc.w_s1);
        }
        BlockStep::VecBatch(batch) => {
            for &vop in batch.iter() {
                match vop {
                    FlatVecOp::ConstS1 { dst, .. } | FlatVecOp::StateReadS1 { dst, .. } => {
                        writes.push(dst as usize);
                    }
                    FlatVecOp::StateWriteS1 { src, .. } | FlatVecOp::SplatS1ToV4 { src, .. } => {
                        reads.push(src as usize);
                    }
                    FlatVecOp::StateIdxReadS1 { idx, dst, .. } => {
                        reads.push(idx as usize);
                        writes.push(dst as usize);
                    }
                    FlatVecOp::AddS1 { l, r, d }
                    | FlatVecOp::SubS1 { l, r, d }
                    | FlatVecOp::MulS1 { l, r, d }
                    | FlatVecOp::BinaryS1 { l, r, d, .. } => {
                        reads.push(l as usize);
                        reads.push(r as usize);
                        writes.push(d as usize);
                    }
                    FlatVecOp::UnaryS1 { s, d, .. } => {
                        reads.push(s as usize);
                        writes.push(d as usize);
                    }
                    FlatVecOp::FmaS1 { a, b, c, d } | FlatVecOp::TernaryS1 { a, b, c, d, .. } => {
                        reads.extend_from_slice(&[a as usize, b as usize, c as usize]);
                        writes.push(d as usize);
                    }
                    FlatVecOp::SelectS1 { l, r, t, f, d, .. } => {
                        reads.extend_from_slice(&[l as usize, r as usize, t as usize, f as usize]);
                        writes.push(d as usize);
                    }
                    _ => {}
                }
            }
        }
        BlockStep::Recurrence { start, end, .. }
        | BlockStep::GuardedDelay { start, end, .. }
        | BlockStep::UniformBranch { start, end, .. } => {
            let mut acc = OpAccess::default();
            for &op in &ops[*start..=*end] {
                inspect_op(op, arena, &mut acc);
                reads.extend_from_slice(&acc.r_s1);
                writes.extend_from_slice(&acc.w_s1);
            }
        }
        _ => {}
    }
}

struct PrefixSplitCtx<'a> {
    ops: &'a [DecodedOp],
    arena: &'a SolverArena,
    param_specs: &'a [ParamSpec],
    modulated_params: &'a [ModulatedParam],
    written_states: &'a [bool],
}

fn can_hoist_shared_step(
    ctx: &PrefixSplitCtx<'_>,
    step: &BlockStep,
    poly_empty: bool,
    p_reads: &[usize],
    p_writes: &[usize],
) -> bool {
    if poly_empty {
        return true;
    }
    let mut cur_reads = Vec::new();
    let mut cur_writes = Vec::new();
    collect_step_s1_touch(
        step,
        ctx.ops,
        ctx.arena,
        ctx.param_specs,
        ctx.modulated_params,
        &mut cur_reads,
        &mut cur_writes,
    );
    !cur_reads.iter().any(|r| p_writes.contains(r))
        && !cur_writes
            .iter()
            .any(|w| p_reads.contains(w) || p_writes.contains(w))
}

fn split_prefix_steps(
    ctx: &PrefixSplitCtx<'_>,
    input_steps: &[BlockStep],
    stateless_poly_only: bool,
    out_shared: &mut Vec<BlockStep>,
    out_poly: &mut Vec<BlockStep>,
) -> bool {
    let mut poly_s1_reads: Vec<usize> = Vec::new();
    let mut poly_s1_writes: Vec<usize> = Vec::new();
    for st in input_steps {
        if is_shared_suffix_step_safe(
            st,
            ctx.ops,
            ctx.arena,
            ctx.param_specs,
            ctx.modulated_params,
        ) {
            if !can_hoist_shared_step(
                ctx,
                st,
                out_poly.is_empty(),
                &poly_s1_reads,
                &poly_s1_writes,
            ) {
                return false;
            }
            out_shared.push(st.clone());
        } else if let BlockStep::VecBatch(batch) = st {
            let mut s1_ops = Vec::new();
            let mut v4_ops = Vec::new();
            for &vop in batch.iter() {
                if is_flat_vec_shared_safe(vop) {
                    s1_ops.push(vop);
                } else if is_flat_vec_poly_safe(vop, ctx.written_states)
                    && (!stateless_poly_only || !matches!(vop, FlatVecOp::StateWriteV4 { .. }))
                {
                    v4_ops.push(vop);
                } else {
                    return false;
                }
            }
            if !s1_ops.is_empty() {
                let s_step = BlockStep::VecBatch(s1_ops.into_boxed_slice());
                if can_hoist_shared_step(
                    ctx,
                    &s_step,
                    out_poly.is_empty(),
                    &poly_s1_reads,
                    &poly_s1_writes,
                ) {
                    out_shared.push(s_step);
                } else if !stateless_poly_only
                    && batch
                        .iter()
                        .all(|&vop| is_flat_vec_poly_safe(vop, ctx.written_states))
                {
                    collect_step_s1_touch(
                        st,
                        ctx.ops,
                        ctx.arena,
                        ctx.param_specs,
                        ctx.modulated_params,
                        &mut poly_s1_reads,
                        &mut poly_s1_writes,
                    );
                    out_poly.push(st.clone());
                    continue;
                } else {
                    return false;
                }
            }
            if !v4_ops.is_empty() {
                let p_step = BlockStep::VecBatch(v4_ops.into_boxed_slice());
                collect_step_s1_touch(
                    &p_step,
                    ctx.ops,
                    ctx.arena,
                    ctx.param_specs,
                    ctx.modulated_params,
                    &mut poly_s1_reads,
                    &mut poly_s1_writes,
                );
                out_poly.push(p_step);
            }
        } else if !stateless_poly_only
            && is_poly_prefix_step_safe(
                st,
                ctx.ops,
                ctx.param_specs,
                ctx.modulated_params,
                ctx.written_states,
            )
        {
            collect_step_s1_touch(
                st,
                ctx.ops,
                ctx.arena,
                ctx.param_specs,
                ctx.modulated_params,
                &mut poly_s1_reads,
                &mut poly_s1_writes,
            );
            out_poly.push(st.clone());
        } else {
            return false;
        }
    }
    true
}

pub(crate) fn detect_multi_lane_split(
    stages: &[PlanStage],
    ops: &[DecodedOp],
    arena: &SolverArena,
    param_specs: &[ParamSpec],
    modulated_params: &[ModulatedParam],
    written_states: &[bool],
) -> Option<MultiLaneSplit> {
    if stages.is_empty() {
        return None;
    }
    let ctx = PrefixSplitCtx {
        ops,
        arena,
        param_specs,
        modulated_params,
        written_states,
    };
    let any_tick_reads_v4 = stages[..stages.len() - 1]
        .iter()
        .any(|s| matches!(s, PlanStage::Tick { sync_v4, .. } if !sync_v4.is_empty()));
    let mut pre_tick_shared = Vec::new();
    let mut pre_tick_poly = Vec::new();
    let mut tick_sync_v4 = Vec::new();
    let mut tick_stages = Vec::new();
    let mut tick_out_v4 = Vec::new();
    let mut seen_tick = false;
    for stg in &stages[..stages.len() - 1] {
        match stg {
            PlanStage::Sample { steps } => {
                if seen_tick {
                    return None;
                }
                if !split_prefix_steps(
                    &ctx,
                    steps,
                    any_tick_reads_v4,
                    &mut pre_tick_shared,
                    &mut pre_tick_poly,
                ) {
                    return None;
                }
            }
            PlanStage::Tick {
                sync_v4, out_v4, ..
            } => {
                seen_tick = true;
                for &r in sync_v4 {
                    if !tick_sync_v4.contains(&r) {
                        tick_sync_v4.push(r);
                    }
                }
                for &r in out_v4 {
                    if !tick_out_v4.contains(&r) {
                        tick_out_v4.push(r);
                    }
                }
                tick_stages.push(stg.clone());
            }
        }
    }
    let PlanStage::Sample { steps } = &stages[stages.len() - 1] else {
        return None;
    };
    let first_red = steps
        .iter()
        .position(|st| matches!(st, BlockStep::SingleOp(DecodedOp::ReduceV4ToS1 { .. })))?;
    let mut shared_start = first_red;
    let mut reduces = Vec::new();
    while shared_start < steps.len() {
        if let BlockStep::SingleOp(DecodedOp::ReduceV4ToS1 { src, method, dst }) =
            steps[shared_start]
        {
            reduces.push(ReduceSpec {
                src_v4: src,
                method,
                dst_s1: dst,
            });
            shared_start += 1;
        } else {
            break;
        }
    }
    if reduces.is_empty() || reduces.len() > 8 {
        return None;
    }
    if !steps[shared_start..]
        .iter()
        .all(|s| is_shared_suffix_step_safe(s, ops, arena, param_specs, modulated_params))
    {
        return None;
    }

    let mut pre_shared = Vec::new();
    let mut poly_steps = Vec::new();
    if !split_prefix_steps(
        &ctx,
        &steps[..first_red],
        false,
        &mut pre_shared,
        &mut poly_steps,
    ) {
        return None;
    }

    Some(MultiLaneSplit {
        pre_tick_shared: pre_tick_shared.into_boxed_slice(),
        pre_tick_poly: pre_tick_poly.into_boxed_slice(),
        tick_sync_v4: tick_sync_v4.into_boxed_slice(),
        tick_stages: tick_stages.into_boxed_slice(),
        tick_out_v4: tick_out_v4.into_boxed_slice(),
        pre_shared: pre_shared.into_boxed_slice(),
        poly_steps: poly_steps.into_boxed_slice(),
        reduces,
        post_shared: steps[shared_start..].to_vec().into_boxed_slice(),
    })
}
