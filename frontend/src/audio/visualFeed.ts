import type { ModuleNode } from "../engine/model";
import { types } from "../modules/modules";
import { polyPort } from "../engine/voices";

// Tap only the visible rack and selected scope. All rings and dispatch
// closures are allocated on subscription, never inside the sample loop.
function ring(size: number) {
  const data = new Float32Array(size);
  let position = 0,
    count = 0;
  return {
    push(value: number) {
      data[position] = value;
      if (++position === size) position = 0;
      if (count < size) count++;
    },
    read() {
      const result = new Float32Array(count);
      if (!count) return result;
      const start = (position + size - count) % size;
      const firstLen = Math.min(count, size - start);
      result.set(data.subarray(start, start + firstLen), 0);
      if (firstLen < count) result.set(data.subarray(0, count - firstLen), firstLen);
      return result;
    },
  };
}
function pushMonoAudioJob(
  cell: { v: number },
  left: ReturnType<typeof ring>,
  jobs: Array<() => void>,
  onPeak: (abs: number) => void
): void {
  jobs.push(() => {
    const v = cell.v;
    onPeak(v < 0 ? -v : v);
    left.push(v);
  });
}
function stream(cell: any, sr: number, jobs: any, percussion = false) {
  cell.tapped = true;
  const type = cell.contract.domain,
    stereo = type === "stereo",
    audio = type === "audio" || stereo;
  const event = type === "event",
    binary = type === "trigger" || type === "gate" || event;
  const packet = ["notes", "buffer", "spectrum", "excitation"].includes(type);
  const size = audio && !percussion ? 512 : 144;
  const step = audio && !percussion ? 1 : Math.max(1, Math.round(sr / (percussion ? 240 : 120)));
  const left = ring(size),
    right = stereo ? ring(size) : null;
  let peak = 0,
    peakR = 0,
    start = 0,
    count = 0,
    prev = false,
    latched = 0,
    frame = 0,
    last = -Infinity;
  let pitch: any, velocity: any;
  const lanes = type === "excitation" ? new Float32Array(32) : null;
  if (lanes)
    jobs.push(() => {
      for (let j = 0; j < cell.v; j++) lanes[j] = Math.max(lanes[j], Math.abs(cell.data[j]));
    });
  if (!packet && audio && !stereo && !percussion) {
    pushMonoAudioJob(cell, left, jobs, (abs) => {
      if (abs > peak) peak = abs;
    });
  } else if (!packet)
    jobs.push(() => {
      ++frame;
      const v = stereo ? cell.l || 0 : cell.v;
      if (audio) {
        peak = Math.max(peak, Math.abs(v));
        if (stereo) peakR = Math.max(peakR, Math.abs(cell.r || 0));
        if (percussion) latched = Math.max(latched, Math.abs(v));
      }
      if (binary) {
        const high = v > 0;
        if (high && (!prev || (event && cell.changed))) {
          count++;
          last = frame;
          latched = 1;
          if (event) {
            pitch = cell.pitch;
            velocity = cell.vel;
          }
        }
        prev = high;
      }
      if (++start >= step) {
        left.push(percussion ? latched : binary ? +(prev || latched) : v);
        if (stereo) right!.push(cell.r || 0);
        start = latched = 0;
      }
    });
  return (selected = true) => {
    if (!selected) {
      peak = peakR = 0;
      lanes?.fill(0);
      return;
    }
    const out: Record<string, any> = { type, value: cell.v, selected: cell.selected };
    if (packet) {
      if (lanes) {
        out.data = lanes.slice(0, cell.v);
        lanes.fill(0);
      } else if (cell.data)
        out.data = cell.data.slice(0, type === "notes" ? cell.v : cell.data.length);
      if (type === "spectrum") out.binHz = cell.contract.binHz;
      return out;
    }
    out.history = left.read();
    if (stereo) out.right = right!.read();
    if (audio) {
      out.peak = peak;
      out.peakR = peakR;
      peak = peakR = 0;
    }
    if (binary) {
      out.count = count;
      out.flash = frame - last < sr * 0.09;
      out.pitch = pitch;
      out.velocity = velocity;
    }
    return out;
  };
}
export function monitorVoice(part: any) {
  let active, tail, last;
  for (const v of part.stacks) {
    if (v.copy) continue;
    if (v.performance.bus.Gate.v && (!active || v.started > (active.started ?? -1))) active = v;
    if (part.events.pool[v.slot].state === "release" && (!tail || v.started > (tail.started ?? -1)))
      tail = v;
    if (!last || v.started > (last.started ?? -1)) last = v;
  }
  return active || tail || last || part.stacks[0];
}
function contourState(h: any, n: ModuleNode, s: any) {
  const level = h.signals[n.id + "." + (n.t === "slope" ? "Out" : "Env")].v;
  const common = { lane: h.slot, copy: h.copy, level, began: s.began, attacks: s.attacks || 0 };
  if (n.t === "env") {
    if (!s.stage || s.stage === "Idle") return;
    return {
      ...common,
      stage: s.stage,
      progress: s.progress,
      gain: s.c,
      release: s.releaseFrom,
      from: s.attackFrom,
    };
  }
  if (n.t === "mseg") {
    if (!s.b) return;
    const stage =
      n.behavior === "One shot"
        ? "One shot"
        : !s.z
          ? "Release"
          : s.a === n.points[n.sustain][0]
            ? "Hold"
            : n.behavior === "Loop"
              ? "Loop"
              : "Play";
    return { ...common, stage, progress: s.a };
  }
  if (!s.stage && Math.abs(level) < 1e-5) return;
  return { ...common, stage: ["Slew", "Rise", "Fall"][s.stage], progress: s.progress || 0 };
}
const PHASE_PANELS = new Set(["phaser", "ensemble", "flanger", "tremolo", "rotary"]);
const LIVE_PANELS = new Set(["lpg", "wah", "compressor", "stutter"]);
function moduleState(n: ModuleNode, part: any, hosts: any, monitor: any) {
  const h = hosts.length === 1 ? hosts[0] : monitor,
    s = h.states[n.id],
    info: Record<string, any> = { lane: part.family.poly.has(n.id) ? h.slot : null };
  if (PHASE_PANELS.has(n.t)) return { ...info, phase: s.a };
  if (LIVE_PANELS.has(n.t))
    return { ...info, vactrol: s.vactrol, wahHz: s.wahHz, grDb: s.grDb, frozen: s.frozen };
  switch (n.t) {
    case "string":
      info.strand = Array.from(
        { length: 64 },
        (_, i) =>
          s.line[
            ((s.pos || 0) + s.line.length - Math.round(((s.period || 0) * i) / 64)) % s.line.length
          ]
      );
      info.energy = s.energy;
      break;
    case "cavity":
    case "membrane":
      info.partials = Array.from(s.mX as Float32Array, (x, i) => Math.hypot(x, s.mY[i]));
      info.energy = s.energy;
      break;
    case "vector":
      info.x = s.vx;
      info.y = s.vy;
      break;
    case "allocator":
      info.slots = hosts[0].states[n.id].pool.map((v: any) => (v.gate ? v.pitch : -1));
      break;
    case "divider":
      info.lights = s.lights;
      break;
    case "env":
    case "mseg":
    case "slope": {
      const voices = [];
      for (const v of hosts) {
        if (info.lane !== null && v.idle) continue;
        const current = contourState(v, n, v.states[n.id]);
        if (current) voices.push(current);
      }
      voices.sort((a, b) => (b.began ?? 0) - (a.began ?? 0) || a.copy - b.copy);
      info.voices = voices;
      if (voices.length) {
        const lead = voices[0];
        info.lane = info.lane === null ? null : lead.lane;
        info.controls = hosts.find(
          (v: any) => v.slot === lead.lane && v.copy === lead.copy
        ).effective;
      }
      info.attacks = hosts.reduce(
        (count: number, v: any) => count + (v.states[n.id].attacks || 0),
        0
      );
      break;
    }
    case "lfo":
      info.phase = s.a;
      info.level = h.signals[n.id + ".Out"].v;
      break;
    case "chorus":
      info.phase = s.b;
      break;
    case "filter":
    case "stereofilter":
      info.cut = n.t === "filter" ? s.cut : s.leftFilter?.cut;
      break;
    case "delay":
      info.ms = (s.lag * 1000) / h.sr;
      break;
    case "terrain":
      info.cx = s.cx;
      info.cy = s.cy;
      break;
    case "turing":
      info.bits = s.bits;
      break;
    case "bernoulli":
      info.probability = s.z ? s.probability : s.chance;
      info.choice = s.probability == null ? null : s.choice;
      break;
    case "spread":
      info.values = hosts.map((v: any) => v.signals[n.id + ".Out"].v);
      break;
    case "resonator":
      info.energy = [0, 1, 2, 3].map((i) =>
        Math.max(
          ...hosts.map((v: any) =>
            Math.hypot(v.states[n.id].re?.[i] || 0, v.states[n.id].im?.[i] || 0)
          )
        )
      );
      break;
    case "sampler": {
      info.keys = [];
      info.bounds = [];
      for (const v of hosts) {
        const st = v.states[n.id];
        if (st?.playing) info.keys.push([st.note, st.zone]);
        for (const c of [st, ...(st.copies || [])])
          if (c?.playing)
            info.bounds.push([c.lo / c.buffer.left.length, c.hi / c.buffer.left.length]);
      }
      break;
    }
  }
  if (info.controls)
    info.controls = Object.fromEntries(
      Object.keys(n.p).map((k) => [k, info.controls[n.id + "." + k]])
    );
  return info;
}
export function visualFeed(part: any, { ids, probe }: any = {}) {
  const jobs: any[] = [],
    nodes: any[] = [],
    first = part.stacks[0],
    sr = first.sr;
  const watch = (hosts: any, key: string, drum = false) => {
    const readers = hosts.map((v: any) => stream(v.signals[key], sr, jobs, drum));
    return (monitor: any) => {
      const lane = hosts.length === 1 ? 0 : hosts.indexOf(monitor);
      for (let i = 0; i < readers.length; i++) if (i !== lane) readers[i](false);
      const data = readers[lane]();
      if (data.type === "buffer" && data.data) {
        const cursor = hosts[lane].states[key.split(".")[0]]?.a || 0;
        const frame = data.data;
        data.data = Float32Array.from(frame, (_, i) => frame[(cursor + i) % frame.length]);
      }
      return data;
    };
  };
  let scope: any;
  if (probe && first.signals[probe]) {
    const perVoice = polyPort(part.family.poly, probe);
    const hosts = perVoice ? part.stacks : [first];
    if (perVoice && first.signals[probe].contract.domain === "trigger") {
      // Superimpose pulse windows but count simultaneous edges separately.
      // Unison repeats one note input across multiple oscillator copies.
      const cells = hosts
        .filter((h: any) => probe !== "note.Trigger" || !h.copy)
        .map((h: any) => h.signals[probe]);
      const combined: import("../engine/model").Signal = { v: 0, contract: cells[0].contract },
        high = new Uint8Array(cells.length);
      let count = 0,
        age = Infinity;
      jobs.push(() => {
        age++;
        combined.v = 0;
        for (let i = 0; i < cells.length; i++) {
          const on = +(cells[i].v > 0);
          if (on && !high[i]) {
            count++;
            age = 0;
          }
          high[i] = on;
          combined.v |= on;
        }
      });
      const read = stream(combined, sr, jobs);
      scope = () => ({ ...read(), count, all: true, flash: age < sr * 0.09 });
    } else {
      const read = watch(hosts, probe);
      scope = (monitor: any) => ({ ...read(monitor), voice: perVoice ? monitor.slot : null });
    }
  }
  for (const n of part.track.nodes) {
    if (ids && !ids.includes(n.id)) continue;
    const spec = types[n.t].display;
    if (spec.kind === "fixed") continue;
    const hosts = part.family.poly.has(n.id) ? part.stacks : [first];
    const ports = spec.ports.map((key: string) => [
      key,
      watch(hosts, n.id + "." + key, spec.kind === "percussion"),
    ]);
    const input = part.family.inputs.get(n.id + ".In");
    const terminal =
      spec.kind === "terminal" && input
        ? watch(polyPort(part.family.poly, input) ? part.stacks : [first], input)
        : null;
    nodes.push((monitor: any, output: any) => {
      const info = moduleState(n, part, hosts, monitor);
      info.ports = {};
      for (const [key, read] of ports) info.ports[key] = read(monitor);
      if (terminal) info.ports.In = terminal(monitor);
      if (spec.kind === "reducer") {
        info.lanes = input ? (polyPort(part.family.poly, input) ? part.family.size : 1) : 0;
        info.held = part.stacks.map((h: any) => !!h.performance.bus.Gate.v);
      }
      output[n.id] = info;
    });
  }
  return {
    sample() {
      for (let i = 0; i < jobs.length; i++) jobs[i]();
    },
    read(monitor = monitorVoice(part)) {
      const panels: Record<string, any> = {};
      for (const read of nodes) read(monitor, panels);
      const pool = part.events.pool,
        now = part.events.frame;
      const voices = pool.map((v: any, i: number) => ({
        id: v.id,
        gate: v.state === "held",
        pitch: part.stacks[i * part.track.settings.unison].signals["note.Pitch"].v,
      }));
      const latest = Math.max(...part.stacks.map((h: any) => h.started ?? -Infinity));
      return {
        panels,
        voices,
        voice: monitor.slot,
        scope: scope?.(monitor),
        probe,
        triggers: pool.reduce((count: number, v: any) => count + v.serial, 0),
        trigger: now - latest < sr * 0.09,
        baselines: { ...first.baselines, ...monitor.baselines },
      };
    },
  };
}
export function padActivity(engine: any) {
  const now = engine.parts[0].events.frame;
  return engine.kit.map((d: any) => ({
    count: d.strikes || 0,
    flash: !d.silent && !d.choked && now - (d.lastStrike ?? -Infinity) < engine.sr * 0.09,
  }));
}
