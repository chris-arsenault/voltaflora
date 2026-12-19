//! Domain-agnostic cross-voice masked reductions, structured packet encoders,
//! event stream transforms, polyphonic voice slot allocator, and clock/axis steppers.

use crate::math;
use crate::simd::F64x4;

#[inline(always)]
fn sqrt_s(x: f64) -> f64 {
    F64x4::splat(x.max(0.0)).sqrt().lane(0)
}

#[inline(always)]
fn lane_at(all_v4: &[F64x4], num_v4: usize, reg: usize, lane: usize) -> f64 {
    all_v4[(lane >> 2) * num_v4 + reg].lane(lane & 3)
}

#[derive(Clone, Copy)]
pub struct ReduceMaskedSpec {
    pub src_reg: usize,
    pub gate_reg: usize,
    pub key_reg: usize,
    pub mode: u32,
    pub arg: usize,
}

/// Modes:
/// `0..=4`: masked cross-lane aggregate (`0=Mean`, `1=Max`, `2=Min`, `3=Sum`, `4=RMS`); `arg != 0` includes all lanes.
/// `10..=13`: keyed lane argmax/argmin (`10=Highest key`, `11=Lowest key`, `12=Newest key`, `13=Oldest key`).
/// `14`: fixed 0-based lane index `arg`.
pub fn reduce_masked_lanes(
    all_v4: &[F64x4],
    num_v4: usize,
    active_lanes: usize,
    spec: ReduceMaskedSpec,
) -> (f64, f64) {
    let size = active_lanes.max(1);
    let ReduceMaskedSpec {
        src_reg,
        gate_reg,
        key_reg,
        mode,
        arg,
    } = spec;
    if mode == 14 {
        return if arg < size {
            (lane_at(all_v4, num_v4, src_reg, arg), arg as f64)
        } else {
            (0.0, -1.0)
        };
    }

    let select_mode = mode >= 10;
    let include_all = !select_mode && arg != 0;
    let mut x = 0.0;
    let mut count = 0_usize;
    let mut best_key = 0.0;
    let mut selected = -1.0;

    for i in 0..size {
        let gate = lane_at(all_v4, num_v4, gate_reg, i);
        if gate <= 0.0 && !include_all {
            continue;
        }
        let v = lane_at(all_v4, num_v4, src_reg, i);
        if select_mode {
            let key = lane_at(all_v4, num_v4, key_reg, i);
            let want_min = (mode & 1) == 1;
            if count == 0
                || (if want_min {
                    key < best_key
                } else {
                    key > best_key
                })
            {
                best_key = key;
                x = v;
                selected = i as f64;
            }
        } else if mode == 1 {
            x = if count > 0 { x.max(v) } else { v };
        } else if mode == 2 {
            x = if count > 0 { x.min(v) } else { v };
        } else if mode == 4 {
            x += v * v;
        } else {
            x += v;
        }
        count += 1;
    }

    if !select_mode && count > 0 {
        let cf = count as f64;
        if mode == 0 {
            x /= cf;
        } else if mode == 4 {
            x = sqrt_s(x / cf);
        }
    }
    (x, selected)
}

pub fn pack_all_lanes(
    all_v4: &[F64x4],
    num_v4: usize,
    active_lanes: usize,
    src_reg: usize,
    pkt: &mut [f64],
) -> f64 {
    let size = active_lanes.clamp(1, 32);
    if pkt.len() < 33 {
        return 0.0;
    }
    pkt[0] = size as f64;
    for i in 0..size {
        pkt[1 + i] = lane_at(all_v4, num_v4, src_reg, i);
    }
    size as f64
}

#[allow(clippy::too_many_arguments)]
pub fn pack_held_lanes(
    all_v4: &[F64x4],
    num_v4: usize,
    active_lanes: usize,
    unison: usize,
    val_reg: usize,
    gate_reg: usize,
    vel_reg: usize,
    age_reg: usize,
    pkt: &mut [f64],
) -> f64 {
    if pkt.len() < 97 {
        return 0.0;
    }
    let step = unison.max(1);
    let size = active_lanes.clamp(1, 32);
    let mut count = 0_usize;
    let mut lane = 0;
    while lane < size && count < 32 {
        if lane_at(all_v4, num_v4, gate_reg, lane) > 0.0 {
            pkt[1 + count] = lane_at(all_v4, num_v4, val_reg, lane);
            pkt[33 + count] = lane_at(all_v4, num_v4, vel_reg, lane);
            pkt[65 + count] = lane_at(all_v4, num_v4, age_reg, lane);
            count += 1;
        }
        lane += step;
    }
    pkt[0] = count as f64;
    count as f64
}

/// Event packet layout (`70` `f64`s):
/// `[0]=v, [1]=id, [2]=changed, [3]=frame, [4]=count, [5..37]=pitches, [37..69]=velocities`.
pub fn step_event_transform(
    in_pkt: &[f64],
    out_pkt: &mut [f64],
    transpose: f64,
    gain: f64,
    minimum: f64,
) -> f64 {
    if in_pkt.len() < 70 || out_pkt.len() < 70 {
        return 0.0;
    }
    let changed = in_pkt[2] > 0.5;
    out_pkt[2] = if changed { 1.0 } else { 0.0 };
    if !changed {
        return out_pkt[0];
    }
    out_pkt[3] = in_pkt[3];
    out_pkt[1] = in_pkt[1];
    let in_count = math::round_js_s(in_pkt[4]) as usize;
    if in_count > 0 {
        let mut out_c = 0_usize;
        if in_pkt[0] > 0.0 {
            for i in 0..in_count.min(32) {
                let vel = in_pkt[37 + i];
                if vel < minimum {
                    continue;
                }
                out_pkt[5 + out_c] = (in_pkt[5 + i] + transpose).clamp(0.0, 127.0);
                out_pkt[37 + out_c] = (vel * gain).clamp(0.0, 1.0);
                out_c += 1;
            }
        }
        out_pkt[4] = out_c as f64;
        out_pkt[0] = if out_c > 0 { 1.0 } else { 0.0 };
    } else {
        out_pkt[4] = 0.0;
        let ok = in_pkt[0] > 0.0 && in_pkt[37] >= minimum;
        out_pkt[0] = if ok { 1.0 } else { 0.0 };
        if ok {
            out_pkt[5] = (in_pkt[5] + transpose).clamp(0.0, 127.0);
            out_pkt[37] = (in_pkt[37] * gain).clamp(0.0, 1.0);
        }
    }
    out_pkt[0]
}

fn slot_score(slot_data: &[f64], steal_mode: u32) -> f64 {
    match steal_mode {
        1 => slot_data[0], // Lowest pitch
        2 => slot_data[1], // Quietest vel
        _ => slot_data[2], // Oldest start
    }
}

/// Shared allocator pool layout (`4 + 32 * 5 = 164` `f64`s):
/// `pool[0]=last_frame+1, pool[1]=prev_high, pool[2]=last_id, pool[3]=start_counter`,
/// `pool[4 + slot*5 .. +5] = [pitch, vel, start (-1 init), gate, trigger]`.
pub fn update_voice_allocator_pool(
    pool: &mut [f64],
    ev_pkt: &[f64],
    frame_counter: u64,
    capacity: usize,
    steal_mode: u32,
) {
    let cap = capacity.clamp(1, 32);
    if pool.len() < 4 + cap * 5 || ev_pkt.len() < 70 {
        return;
    }
    let stamp = (frame_counter + 1) as f64;
    if pool[0] == 0.0 {
        for j in 0..cap {
            let b = 4 + j * 5;
            pool[b] = 60.0;
            pool[b + 2] = -1.0;
        }
    }
    if pool[0] == stamp {
        return;
    }
    pool[0] = stamp;

    let ev_high = ev_pkt[0] > 0.0;
    let ev_id = ev_pkt[1];
    let ev_count = math::round_js_s(ev_pkt[4]) as usize;
    let prev_high = pool[1] > 0.5;
    let fire = ev_high && (!prev_high || (ev_id - pool[2]).abs() > 0.5);
    pool[1] = if ev_high { 1.0 } else { 0.0 };
    pool[2] = ev_id;

    for j in 0..cap {
        let b = 4 + j * 5;
        pool[b + 4] = 0.0; // trigger = 0
        if ev_high && !fire && pool[b + 3] > 0.5 && ev_count == 0 {
            pool[b] = ev_pkt[5];
        }
        if !ev_high || fire {
            pool[b + 3] = 0.0; // gate = 0
        }
    }
    if fire {
        let notes = ev_count.max(1).min(cap);
        for k in 0..notes {
            let mut chosen: Option<usize> = None;
            for j in 0..cap {
                let b = 4 + j * 5;
                if pool[b + 3] > 0.5 {
                    continue;
                }
                if pool[b + 2] < 0.0 {
                    chosen = Some(j);
                    break;
                }
                if let Some(cur) = chosen {
                    if slot_score(&pool[b..b + 5], steal_mode)
                        < slot_score(&pool[4 + cur * 5..4 + cur * 5 + 5], steal_mode)
                    {
                        chosen = Some(j);
                    }
                } else {
                    chosen = Some(j);
                }
            }
            if let Some(idx) = chosen {
                let b = 4 + idx * 5;
                pool[3] += 1.0;
                pool[b] = ev_pkt[5 + k];
                pool[b + 1] = ev_pkt[37 + k];
                pool[b + 2] = pool[3];
                pool[b + 3] = 1.0;
                pool[b + 4] = 1.0;
            }
        }
    }
}

/// Musical / external clock timer (`st` length `10` `f64`s):
/// `[init, index, origin, elapsed, measured, epoch, loop_cnt, prev_rst, prev_high, samples]`.
/// Transport block `tr` (`8` `f64`s):
/// `[running, time, straight, bar, beat, unit, epoch, loop_cnt, turn]`.
/// Returns `(tick, restart, index, phase, samples)`.
#[allow(clippy::too_many_arguments)]
pub fn step_seq_timer(
    st: &mut [f64],
    tr: &[f64],
    fixed_span: f64,
    is_beat: bool,
    use_swing: bool,
    use_loop: bool,
    ext_connected: bool,
    clk_in: f64,
    clk_period: f64,
    rst_in: f64,
    launch_in: f64,
) -> (f64, f64, f64, f64, f64) {
    if st.len() < 10 || tr.len() < 9 {
        return (0.0, 0.0, -1.0, 0.0, 1.0);
    }
    if st[0] == 0.0 {
        st[0] = 1.0;
        st[1] = -1.0; // index
        st[5] = f64::NAN; // epoch
        st[6] = f64::NAN; // loop
    }
    let bar = tr[3].max(1e-6);
    let beat = tr[4].max(1e-6);
    let unit = tr[5].max(1.0);
    let epoch = tr[6];
    let loop_cnt = tr[7];
    let turn = tr[8];

    let span = if fixed_span > 0.0 {
        fixed_span
    } else if is_beat {
        beat
    } else {
        bar
    };
    let time = if use_swing { tr[1] } else { tr[2] };
    let high = clk_in > 0.0;
    let rst = rst_in > 0.0;
    let manual = (rst && st[7] < 0.5) || launch_in > 0.5;
    let restart = !st[5].is_finite()
        || (st[5] - epoch).abs() > 0.5
        || (use_loop && (!st[6].is_finite() || (st[6] - loop_cnt).abs() > 0.5))
        || manual;
    st[5] = epoch;
    st[6] = loop_cnt;
    st[7] = if rst { 1.0 } else { 0.0 };

    if restart {
        st[1] = -1.0;
        st[2] = if manual {
            time
        } else if use_loop {
            turn * bar
        } else {
            0.0
        };
        st[3] = 0.0;
        st[4] = 0.0;
    }

    let tick: bool;
    let phase: f64;
    let samples: f64;
    if ext_connected {
        tick = high && st[8] < 0.5;
        st[8] = if high { 1.0 } else { 0.0 };
        if tick {
            if st[1] >= 0.0 {
                st[4] = st[3];
            }
            st[1] += 1.0;
            st[3] = 0.0;
        }
        samples = if clk_period > 0.0 {
            clk_period
        } else if st[4] > 0.0 {
            st[4]
        } else {
            span * unit
        };
        let elapsed = st[3];
        st[3] = elapsed + 1.0;
        phase = (elapsed / samples.max(1.0)).min(0.999_999);
    } else {
        let x = ((time - st[2]) / span).max(0.0);
        let i = F64x4::splat(x + 1e-9).floor().lane(0);
        tick = (i - st[1]).abs() > 0.5;
        st[1] = i;
        phase = (x - i).max(0.0);
        samples = span * unit;
    }
    st[9] = samples;
    (
        if tick { 1.0 } else { 0.0 },
        if restart { 1.0 } else { 0.0 },
        st[1],
        phase,
        samples,
    )
}

#[inline(always)]
fn xorshift32_next(rng: &mut u32) -> f64 {
    let mut x = if *rng == 0 { 0x6d2b_79f5 } else { *rng };
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *rng = x;
    (x as f64) / 4_294_967_296.0
}

fn walk_step(step_k: i64, cur_i: i64, len: i64, dir: u32, rng: &mut u32) -> (i64, bool) {
    let cycle = if dir == 2 && len > 1 {
        2 * len - 2
    } else {
        len.max(1)
    };
    let end = step_k > 0 && (step_k % cycle) == 0;
    let next_i = match dir {
        3 => (xorshift32_next(rng) * (len as f64)) as i64,
        4 => {
            if step_k != 0 {
                let d = if xorshift32_next(rng) < 0.5 { -1 } else { 1 };
                (cur_i + d).rem_euclid(len)
            } else {
                0
            }
        }
        1 => len - 1 - (step_k.rem_euclid(len)),
        2 if len > 1 => {
            let m = step_k.rem_euclid(2 * len - 2);
            len - 1 - (len - 1 - m).abs()
        }
        _ => step_k.rem_euclid(len),
    };
    (next_i.rem_euclid(len), end)
}

/// 1D directional axis walker with optional address override & gate==3 skip scan.
/// `st` layout (`6` `f64`s): `[init, step, i, address, rng_u32, end]`.
/// `addr_mode`: `0=unpatched`, `1=integer`, `2=cv`.
/// Returns `(moved, index, step, end)`.
#[allow(clippy::too_many_arguments)]
pub fn step_seq_axis(
    st: &mut [f64],
    gate_table: Option<&[f64]>,
    row_offset: usize,
    len: usize,
    dir: u32,
    addr_mode: u32,
    addr_val: f64,
    clocked: bool,
    advance: bool,
    reset: bool,
) -> (f64, f64, f64, f64) {
    let n = len.max(1) as i64;
    if st.len() < 6 {
        return (0.0, 0.0, -1.0, 0.0);
    }
    if st[0] == 0.0 {
        st[0] = 1.0;
        st[1] = -1.0;
        st[2] = 0.0;
        st[3] = -1.0;
        st[4] = 0x1357_9bdf_u32 as f64;
    }
    let addr: i64 = if addr_mode == 1 {
        (F64x4::splat(addr_val).floor().lane(0) as i64).rem_euclid(n)
    } else if addr_mode == 2 {
        ((F64x4::splat(addr_val.clamp(0.0, 1.0) * (n as f64))
            .floor()
            .lane(0) as i64)
            .min(n - 1))
        .max(0)
    } else {
        -1
    };

    st[5] = 0.0;
    if addr < 0 && !advance && !reset {
        return (0.0, st[2], st[1], 0.0);
    }
    if reset {
        st[1] = -1.0;
        st[2] = (if dir == 1 { n - 1 } else { 0 }) as f64;
        st[3] = -1.0;
    }
    if addr >= 0 {
        let change = (addr as f64 - st[3]).abs() > 0.5;
        st[3] = addr as f64;
        st[2] = addr as f64;
        let moved = change || (advance && clocked);
        return (if moved { 1.0 } else { 0.0 }, st[2], st[1], 0.0);
    }
    let mut rng = st[4] as u32;
    let mut end_flag = false;
    if advance {
        let k = (st[1] as i64) + 1;
        st[1] = k as f64;
        let (next_i, e0) = walk_step(k, st[2] as i64, n, dir, &mut rng);
        st[2] = next_i as f64;
        end_flag = e0;
        if let Some(gates) = gate_table {
            for _ in 1..len {
                let cell = row_offset + (st[2] as usize);
                if cell >= gates.len() || (gates[cell] - 3.0).abs() > 0.1 {
                    break;
                }
                let k2 = (st[1] as i64) + 1;
                st[1] = k2 as f64;
                let (ni2, e2) = walk_step(k2, st[2] as i64, n, dir, &mut rng);
                st[2] = ni2 as f64;
                end_flag = end_flag || e2;
            }
        }
    }
    st[4] = rng as f64;
    st[2] = ((st[2] as i64).rem_euclid(n)) as f64;
    st[5] = if end_flag { 1.0 } else { 0.0 };
    (1.0, st[2], st[1], st[5])
}

/// Sorted chord arpeggiator (`st` length `104` `f64`s):
/// `st[0]=held, st[1]=count, st[2]=cursor, st[3]=pick, st[4]=rng, st[5]=target, st[6]=vel_out`,
/// `st[8..40]=notes, st[40..72]=vel, st[72..104]=age`.
#[allow(clippy::too_many_arguments)]
pub fn step_chord_arp(
    st: &mut [f64],
    notes_pkt: &[f64],
    ev_pkt: &mut [f64],
    order_mode: u32,
    latch: bool,
    retrigger: bool,
    octaves_f: f64,
    repeats_f: f64,
    inherit: f64,
    tick: bool,
    reset: bool,
) -> (f64, f64, f64) {
    if st.len() < 104 || notes_pkt.len() < 97 || ev_pkt.len() < 70 {
        return (-1.0, 60.0, 0.0);
    }
    if st[4] == 0.0 {
        st[4] = 0x2468_ace1_u32 as f64;
        st[5] = 60.0;
    }
    let count = (math::round_js_s(notes_pkt[0]) as usize).min(32);
    let fresh = count > 0 && st[0] < 0.5;
    st[0] = count as f64;
    if count > 0 || !latch {
        st[1] = count as f64;
    }
    if reset || (fresh && retrigger) {
        st[2] = 0.0;
    }
    let active_count = st[1] as usize;
    if active_count == 0 {
        return (-1.0, st[5], st[6]);
    }
    if !tick && !fresh {
        return (0.0, st[5], st[6]);
    }
    for i in 0..count {
        let x = notes_pkt[1 + i];
        let y = notes_pkt[65 + i];
        let v = notes_pkt[33 + i];
        let mut j = i;
        while j > 0
            && (if order_mode == 3 {
                st[72 + j - 1] > y
            } else {
                st[8 + j - 1] > x
            })
        {
            st[72 + j] = st[72 + j - 1];
            st[8 + j] = st[8 + j - 1];
            st[40 + j] = st[40 + j - 1];
            j -= 1;
        }
        st[72 + j] = y;
        st[8 + j] = x;
        st[40 + j] = v;
    }
    if !tick {
        return (0.0, st[5], st[6]);
    }
    let octaves = (math::round_js_s(octaves_f) as usize).clamp(1, 4);
    let repeats = (math::round_js_s(repeats_f) as usize).clamp(1, 8);
    let total = active_count * octaves;
    let cursor = st[2] as usize;
    let k = cursor / repeats;
    st[2] = (cursor + 1) as f64;

    let mut at = k % total;
    if order_mode == 1 {
        at = total - 1 - at;
    } else if order_mode == 2 && total > 1 {
        let m = k % (2 * total - 2);
        at = total - 1 - ((total - 1) as isize - (m as isize)).unsigned_abs();
    } else if order_mode == 4 {
        if cursor.is_multiple_of(repeats) {
            let mut rng = st[4] as u32;
            st[3] = ((xorshift32_next(&mut rng) * (total as f64)) as usize) as f64;
            st[4] = rng as f64;
        }
        at = (st[3] as usize) % total;
    }

    let ev_count = if order_mode == 5 { total.min(32) } else { 1 };
    ev_pkt[4] = ev_count as f64;
    for i in 0..ev_count {
        let j = if order_mode == 5 { i } else { at };
        let base_idx = j % active_count;
        let oct = j / active_count;
        ev_pkt[5 + i] = (st[8 + base_idx] + 12.0 * (oct as f64)).clamp(0.0, 127.0);
        ev_pkt[37 + i] = 1.0 + (st[40 + base_idx] - 1.0) * inherit;
    }
    st[5] = ev_pkt[5];
    st[6] = ev_pkt[37];
    (1.0, st[5], st[6])
}
