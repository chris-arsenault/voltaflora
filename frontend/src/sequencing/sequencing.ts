import type { Patch, ModuleNode, KernelContext } from "../engine/model";
import { clamp } from "../engine/values";
import { prepareTranceGate } from "../modules/digitalFx";
export const times: Record<string, number> = {
  Bar: 0,
  Beat: 0,
  "1/1": 16,
  "1/2": 8,
  "1/4": 4,
  "1/8": 2,
  "1/16": 1,
  "1/32": 0.5,
  "1/64": 0.25,
};
for (const k of Object.keys(times))
  if (times[k]) {
    times[k + "."] = times[k] * 1.5;
    times[k + "T"] = (times[k] * 2) / 3;
  }
export const directions = ["Forward", "Reverse", "Pendulum", "Random", "Walk"];
export const modes = ["Free", "Gated", "Retrigger", "One-shot"];
export const kinds = [
  "audio",
  "stereo",
  "cv",
  "pitch",
  "velocity",
  "gate",
  "trigger",
  "integer",
  "hz",
];
export const orders = ["Up", "Down", "Up-down", "Played", "Random", "Chord"];
export const steals = ["Oldest", "Lowest", "Quietest"];
export const ranges: Record<string, number[]> = {
  pitch: [-24, 24, 0],
  gate: [0, 3, 1],
  velocity: [0, 1, 0.8],
  accent: [0, 1, 0],
  slide: [0, 1, 0],
  chance: [0, 1, 1],
  ratchet: [1, 8, 1],
  a: [-1, 1, 0],
  b: [-1, 1, 0],
  cv: [-1, 1, 0],
  curve: [0, 2, 0],
  mask: [0, 1, 1],
};
export const lanes: Record<string, string> = {
  stepseq: "pitch gate velocity accent slide chance ratchet a b",
  cartesian: "pitch gate a",
  cvseq: "cv curve",
  arp: "mask",
  trancegate: "velocity gate",
};
export const lengths: Record<string, number> = {
  stepseq: 32,
  cartesian: 64,
  cvseq: 64,
  arp: 32,
  trancegate: 32,
};
const TRANCE_PATTERN = [1, 0, 1, 1, 0, 1, 1, 0, 1, 0, 1, 1, 0, 1, 0, 1];
const SIMPLE_SEQ_DEFAULTS: Record<string, () => Record<string, unknown>> = {
  busclock: () => ({ rate: "Bar", swing: true, loop: false }),
  divider: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    ratio: [4, 2, 1, -2, -3, -4, -8, -16],
    offset: Array(8).fill(0),
  }),
  allocator: () => ({ steal: "Oldest" }),
  seqswitch: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    count: 4,
    kind: "audio",
    reverse: false,
  }),
  trancegate: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    length: 16,
    velocity: Array(32).fill(0.85),
    gate: Array.from({ length: 32 }, (_, i) => TRANCE_PATTERN[i % 16]),
  }),
};
const LANE_SEQ_BASES: Record<string, () => Record<string, unknown>> = {
  stepseq: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    length: 8,
    mode: "Free",
    relative: true,
  }),
  cartesian: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    size: 4,
    yRate: "1/4",
    yDirection: "Forward",
    relative: true,
  }),
  cvseq: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    direction: "Forward",
    length: 8,
    bipolar: true,
  }),
  arp: () => ({
    rate: "1/16",
    swing: true,
    loop: false,
    length: 8,
    order: "Up",
    latch: false,
    retrigger: true,
  }),
};
export function sequenceDefaults(t: any) {
  if (Object.hasOwn(SIMPLE_SEQ_DEFAULTS, t)) return SIMPLE_SEQ_DEFAULTS[t]();
  if (!Object.hasOwn(LANE_SEQ_BASES, t)) return;
  const q: Record<string, any> = LANE_SEQ_BASES[t]();
  for (const key of lanes[t].split(" ")) q[key] = Array(lengths[t]).fill(ranges[key][2]);
  return q;
}
// Sequencer settings that take one value from a fixed list.
export const settingChoices: Record<string, Array<string | number>> = {
  rate: Object.keys(times),
  yRate: Object.keys(times),
  direction: directions,
  yDirection: directions,
  mode: modes,
  order: orders,
  kind: kinds,
  steal: steals,
  size: [4, 8],
};
// Lanes that hold whole numbers.
export const wholeLanes = ["gate", "slide", "ratchet", "mask", "curve", "pitch"];
export function validateSequence(n: ModuleNode) {
  const q = n.seq,
    d = sequenceDefaults(n.t);
  if (!d) {
    if (q !== undefined) throw Error("Unexpected sequencer configuration");
    return;
  }
  if (!q || Object.keys(q).some((k) => !Object.hasOwn(d, k)))
    throw Error("Unknown " + n.t + " option");
  const valid = (v: any, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
  for (const [k, value] of Object.entries(d)) {
    const x = q?.[k];
    let ok = typeof x === typeof value;
    if (settingChoices[k]) ok = settingChoices[k].includes(x);
    if (k === "length") ok = valid(x, 1, lengths[n.t]);
    if (k === "count") ok = valid(x, 2, 8);
    if (Array.isArray(value))
      ok =
        Array.isArray(x) &&
        x.length === value.length &&
        x.every((v) => {
          if (k === "ratio") return valid(v, -32, 32) && v !== 0;
          if (k === "offset") return Number.isFinite(v) && v >= 0 && v < 1;
          const [lo, hi] = ranges[k];
          return (
            Number.isFinite(v) &&
            v >= lo &&
            v <= hi &&
            (!wholeLanes.includes(k) || Number.isInteger(v))
          );
        });
    if (!ok) throw Error("Invalid " + n.t + " " + k);
  }
}
const pulse = ["trigger", "gate"],
  address = ["integer", "cv"],
  clock = { Clock: pulse, Reset: pulse },
  transport = { ...clock, Run: ["gate"], Address: address };
const root = { Root: ["pitch"], Offset: ["cv", "integer"] },
  note = { Pitch: "pitch", Gate: "gate", Trigger: "trigger", Velocity: "velocity" },
  index = { Index: "integer", End: "trigger" };
const width = { Width: [0.01, 1, 0.55, "%"] },
  tune = { Base: [0, 127, 60, "", 1], Transpose: [-48, 48, 0, "st", 1] };
const def = (
  name: string,
  description: string,
  inputs: any,
  outputs: any,
  params: any,
  prepare: any
) => ({ name, description, inputs, outputs, params, prepare, color: "#83dfbf" });
function switchPorts(q: any) {
  if (!Number.isInteger(q?.count) || q.count < 2 || q.count > 8 || !kinds.includes(q.kind))
    throw Error("Invalid switch sockets");
  const inputs: Record<string, string[]> = { ...transport },
    outputs: Record<string, string> = { ...index };
  if (q.reverse) inputs.In = [q.kind];
  else outputs.Out = q.kind;
  for (let i = 1; i <= q.count; i++)
    if (q.reverse) outputs["Out" + i] = q.kind;
    else inputs["In" + i] = [q.kind];
  return { inputs, outputs };
}
const ports = switchPorts(sequenceDefaults("seqswitch"));
export const sequencing = {
  busclock: {
    ...def(
      "Project Clock",
      "Pulse and Phase follow the selected division. Ramp tracks the bar. Position counts divisions from zero.",
      {},
      {
        Pulse: "trigger",
        Phase: "cv",
        Beat: "trigger",
        Bar: "trigger",
        Ramp: "cv",
        Running: "gate",
        Reset: "trigger",
        Position: "integer",
      },
      {},
      projectClock
    ),
    global: true,
  },
  divider: def(
    "Clock Divider",
    "Eight simultaneous clock ratios. Offset delays a pulse by a fraction of its output cycle. External multiplication estimates the incoming period.",
    clock,
    Object.fromEntries(Array.from({ length: 8 }, (_, i) => ["P" + (i + 1), "trigger"])),
    {},
    divider
  ),
  stepseq: def(
    "Step Sequencer",
    "Root replaces Base in relative mode. Offset adds semitones. Run enables playback or launches a phrase. Patch Event into Voice Allocator for overlapping tails.",
    { ...transport, ...root },
    { ...note, Accent: "cv", Slide: "gate", A: "cv", B: "cv", ...index, Event: "event" },
    { ...tune, ...width, Glide: [0, 1000, 85, "ms"] },
    steps
  ),
  cartesian: def(
    "Cartesian",
    "Two independent clocks move across a grid. Address either axis from zero, or scan with 0–1 CV. A disabled cell is silent. Skip searches along the moving axis.",
    {
      XClock: pulse,
      YClock: pulse,
      XReset: pulse,
      YReset: pulse,
      XAddr: address,
      YAddr: address,
      Run: ["gate"],
      ...root,
    },
    { ...note, A: "cv", X: "integer", Y: "integer", ...index, Event: "event" },
    { ...tune, ...width },
    steps
  ),
  cvseq: def(
    "CV Sequencer",
    "Draw a modulation sequence. Set each transition to hold, linear or smooth. Address scans the lane by zero-based index or 0–1 CV.",
    transport,
    { Out: "cv", ...index },
    { Smooth: [0, 1000, 0, "ms"], Gain: [0, 1, 1, "%"] },
    steps
  ),
  seqswitch: {
    ...def(
      "Sequential Switch",
      "Route one socket to many or select one of several sources. Choose the wire type before patching. Gates, triggers and integers switch instantly.",
      ports.inputs,
      ports.outputs,
      { Fade: [0, 250, 5, "ms"] },
      steps
    ),
    signature: (n: ModuleNode, d: any) => ({ ...d, ...switchPorts(n.seq) }),
  },
  arp: def(
    "Arpeggiator",
    "Connect Chord Collector to Notes. The mask sets the rhythm. Chord sends simultaneous notes through Event to Voice Allocator.",
    { Notes: ["notes"], ...clock, Run: ["gate"] },
    { ...note, ...index, Event: "event" },
    { Octaves: [1, 4, 1, "", 1], Repeats: [1, 8, 1, "", 1], ...width, Inherit: [0, 1, 1, "%"] },
    steps
  ),
  allocator: {
    ...def(
      "Voice Allocator",
      "Distribute a shared event stream across the rack voice slots. Released slots keep their pitch while envelopes decay. Unison follows voice settings.",
      { In: ["event"] },
      note,
      {},
      allocate
    ),
    perVoice: true,
    sharedInputs: ["In"],
  },
  trancegate: {
    ...def(
      "Trance Gate",
      "Tempo-synced 16-step rhythmic gate and stereo chopper. Draw step accents and cycle play, rest, tie, and skip.",
      { In: ["audio", "stereo"], ...clock },
      { Out: "stereo", Mono: "audio", Index: "integer" },
      {
        Attack: [1, 80, 6, "ms", 0, "log"],
        Release: [5, 300, 42, "ms", 0, "log"],
        Width: [0.05, 1, 0.72, "%"],
        Bounce: [0, 1, 0.35, "%"],
        Mix: [0, 1, 1, "%"],
      },
      (ctx: KernelContext) => prepareTranceGate(ctx, tranceGateClock)
    ),
    color: "#80e8ff",
  },
};
const mod = (x: number, n: number) => ((x % n) + n) % n;
function transportClock({ host, family, sr }: any) {
  if (family) return () => family.transport;
  const c: Record<string, any> = { turn: 0, loop: 0, epoch: 0 };
  return () => {
    if (host.phase < c.phase) c.loop = ++c.turn;
    c.bar = host.length || 16;
    c.beat = 16 / (host.g.meter?.[1] || 4);
    c.phase = host.phase || 0;
    c.running = host.running;
    c.unit = (sr * 15) / host.g.bpm;
    c.straight = c.time = (c.phase + c.turn) * c.bar;
    return c;
  };
}
// Every clock reads the same musical time. Only a physically patched input
// substitutes an edge counter and a measured interval for that time.
function timer(ctx: any, key = "Clock", reset = "Reset", rate = "rate") {
  const { r, n, s } = ctx,
    q = n.seq,
    input = r[key],
    ext = !!input?.contract;
  const a = (s[key] ??= { index: -1, elapsed: 0 });
  const rateKey = q[rate];
  const fixedSpan = times[rateKey] || 0;
  const isBeat = rateKey === "Beat";
  return (c: any, launch = false) => {
    const span = fixedSpan || (isBeat ? c.beat : c.bar),
      time = q.swing ? c.time : c.straight;
    const high = input?.v > 0,
      rst = r[reset]?.v > 0;
    const manual = (rst && !a.rst) || launch;
    a.restart = a.epoch !== c.epoch || (q.loop && a.loop !== c.loop) || manual;
    a.epoch = c.epoch;
    a.loop = c.loop;
    a.rst = rst;
    if (a.restart) {
      a.index = -1;
      a.origin = manual ? time : q.loop ? c.turn * c.bar : 0;
      a.elapsed = 0;
      a.measured = 0;
    }
    if (ext) {
      a.tick = high && !a.high;
      a.high = high;
      if (a.tick) {
        if (a.index >= 0) a.measured = a.elapsed;
        a.index++;
        a.elapsed = 0;
      }
      a.samples = input.period || a.measured || span * c.unit;
      a.phase = Math.min(0.999999, a.elapsed++ / a.samples);
    } else {
      const x = Math.max(0, (time - a.origin) / span),
        i = Math.floor(x + 1e-9);
      a.tick = i !== a.index;
      a.index = i;
      a.phase = Math.max(0, x - i);
      a.samples = span * c.unit;
    }
    return a;
  };
}
function tranceGateClock(ctx: KernelContext) {
  const read = transportClock(ctx);
  const tick = timer(ctx);
  const q = ctx.n.seq;
  const xState = (ctx.s.tg ??= { step: -1, i: 0 });
  const result = { index: 0, phase: 0, active: false, level: 0 };
  return () => {
    const c = read();
    const a = tick(c);
    if (c.running && (a.tick || a.restart)) {
      let tries = q.length;
      do {
        axis(xState, q.length, q.direction, null, a.tick, a.restart);
        tries--;
      } while (q.gate[xState.i] === 3 && tries > 0);
    }
    const idx = xState.i % q.length;
    const g = q.gate[idx];
    const tied = g === 2;
    result.index = idx;
    result.phase = tied ? 0 : a.phase;
    result.active = Boolean(c.running && (g === 1 || tied));
    result.level = q.velocity[idx] ?? 0.85;
    return result;
  };
}

function projectClock(ctx: any) {
  const { s, o } = ctx,
    read = transportClock(ctx),
    tick = timer(ctx);
  return () => {
    const c = read(),
      a = tick(c),
      beat = Math.floor((ctx.n.seq.swing ? c.time : c.straight) / c.beat + 1e-9);
    o.Pulse.period = a.samples;
    o.Bar.period = c.bar * c.unit;
    o.Beat.period = c.beat * c.unit;
    o.Pulse.v = +(c.running && a.tick);
    o.Position.v = a.index;
    o.Phase.v = a.phase;
    o.Ramp.v = c.phase;
    o.Running.v = +c.running;
    o.Reset.v = +(c.running && s.epoch !== c.epoch);
    o.Bar.v = +(c.running && (o.Reset.v || c.turn !== s.turn));
    o.Beat.v = +(c.running && (o.Reset.v || beat !== s.beat));
    s.epoch = c.epoch;
    s.turn = c.turn;
    s.beat = beat;
  };
}
function divider(ctx: any) {
  const read = transportClock(ctx),
    tick = timer(ctx),
    { n, s, o } = ctx,
    q = n.seq,
    outs = Object.values<any>(o);
  const counts = (s.counts ??= new Float64Array(8));
  const lights = (s.lights ??= new Float64Array(8));
  return () => {
    const c = read(),
      a = tick(c);
    for (let i = 0; i < 8; i++) {
      const f = q.ratio[i],
        x = Math.floor((a.index + a.phase) * (f > 0 ? f : -1 / f) - q.offset[i] + 1e-9);
      outs[i].period = a.samples / (f > 0 ? f : -1 / f);
      outs[i].v = +(c.running && a.index >= 0 && x >= 0 && (a.restart || counts[i] !== x));
      counts[i] = x;
      lights[i] = outs[i].v ? ctx.sr * 0.065 : Math.max(0, lights[i] - 1);
    }
  };
}

function locate(port: any, len: number) {
  if (!port?.contract) return -1;
  return port.contract.domain === "integer"
    ? mod(Math.floor(port.v), len)
    : Math.min(len - 1, Math.floor(clamp(port.v) * len));
}
function walk(a: any, len: number, d: any) {
  const k = ++a.step;
  a.end = k > 0 && k % (d === "Pendulum" && len > 1 ? 2 * len - 2 : len) === 0;
  if (d === "Random") return Math.floor(Math.random() * len);
  if (d === "Walk") return k ? mod(a.i + (Math.random() < 0.5 ? -1 : 1), len) : 0;
  if (d === "Reverse") return len - 1 - (k % len);
  if (d === "Pendulum" && len > 1) return len - 1 - Math.abs(len - 1 - (k % (2 * len - 2)));
  return k % len;
}
function axis(a: any, len: number, d: any, port: any, advance: any, reset: any) {
  const addr = locate(port, len);
  a.end = false;
  if (addr < 0 && !advance && !reset) return false;
  if (reset) {
    a.step = -1;
    a.i = d === "Reverse" ? len - 1 : 0;
    a.address = -1;
  }
  if (addr >= 0) {
    const change = addr !== a.address;
    a.address = a.i = addr;
    return change || (advance && !!a.clocked);
  }
  if (advance) a.i = walk(a, len, d);
  a.i = mod(a.i, len);
  return true;
}
function router({ n, s, p, r, o, sr }: KernelContext) {
  const q = n.seq,
    stereo = q.kind === "stereo",
    smooth = !["integer", "trigger", "gate"].includes(q.kind);
  const ins: any[] = [],
    outs: any[] = [],
    weights = (s.weights ??= new Float64Array(8));
  for (let i = 1; i <= q.count; i++) {
    ins.push(q.reverse ? r.In : r["In" + i]);
    outs.push(q.reverse ? o["Out" + i] : o.Out);
  }
  return (i: any) => {
    const fade = smooth ? 1 / Math.max(1, p.Fade * sr * 0.001) : 1;
    let v = 0,
      l = 0,
      h = 0;
    for (let j = 0; j < q.count; j++) {
      const w = (weights[j] = clamp(weights[j] + (j === i ? fade : -fade))),
        a = ins[j],
        b = outs[j];
      if (q.reverse) {
        b.v = a.v * w;
        if (stereo) {
          b.l = (a.l || 0) * w;
          b.r = (a.r || 0) * w;
        }
      } else {
        v += a.v * w;
        if (stereo) {
          l += (a.l || 0) * w;
          h += (a.r || 0) * w;
        }
      }
    }
    if (!q.reverse) {
      o.Out.v = v;
      if (stereo) {
        o.Out.l = l;
        o.Out.r = h;
      }
    }
  };
}
function chord({ r, s, n, o, p }: KernelContext) {
  const q = n.seq,
    src = r.Notes,
    notes = (s.notes ??= new Float64Array(32)),
    vel = (s.vel ??= new Float64Array(32)),
    age = (s.age ??= new Float64Array(32));
  const event = o.Event;
  event.pitches = new Float64Array(32);
  event.velocities = new Float64Array(32);
  return (tick: number, reset: any) => {
    const count = Math.min(32, src.v),
      fresh = count && !s.held;
    s.held = count;
    if (count || !q.latch) s.count = count;
    if (reset || (fresh && q.retrigger)) s.cursor = 0;
    if (!s.count) return -1;
    if (!tick && !fresh) return 0;
    for (let i = 0; i < count; i++) {
      const x = src.data[i],
        y = src.ages?.[i] ?? i;
      let j = i;
      while (j > 0 && (q.order === "Played" ? age[j - 1] > y : notes[j - 1] > x)) {
        age[j] = age[j - 1];
        notes[j] = notes[j - 1];
        vel[j] = vel[j - 1];
        j--;
      }
      age[j] = y;
      notes[j] = x;
      vel[j] = src.velocities?.[i] ?? 1;
    }
    if (!tick) return 0;
    const total = s.count * p.Octaves,
      k = Math.floor((s.cursor ??= 0) / p.Repeats);
    s.cursor++;
    let at = k % total;
    if (q.order === "Down") at = total - 1 - at;
    if (q.order === "Up-down" && total > 1)
      at = total - 1 - Math.abs(total - 1 - (k % (2 * total - 2)));
    if (q.order === "Random") {
      if ((s.cursor - 1) % p.Repeats === 0) s.pick = Math.floor(Math.random() * total);
      at = (s.pick || 0) % total;
    }
    event.count = q.order === "Chord" ? Math.min(32, total) : 1;
    for (let i = 0; i < event.count; i++) {
      const j = q.order === "Chord" ? i : at;
      event.pitches[i] = clamp(notes[j % s.count] + 12 * Math.floor(j / s.count), 0, 127);
      event.velocities[i] = 1 + (vel[j % s.count] - 1) * p.Inherit;
    }
    s.target = event.pitches[0];
    o.Velocity.v = event.velocities[0];
    return 1;
  };
}
function steps(ctx: any) {
  const { n, s, r, p, o, sr } = ctx,
    q = n.seq,
    grid = n.t === "cartesian",
    arp = n.t === "arp",
    cv = n.t === "cvseq";
  const read = transportClock(ctx),
    tx = grid ? timer(ctx, "XClock", "XReset") : timer(ctx),
    ty = grid ? timer(ctx, "YClock", "YReset", "yRate") : null;
  const route = n.t === "seqswitch" && router(ctx),
    play = arp ? chord(ctx) : null;
  const x = (s.axis ??= { step: -1, i: 0 }),
    y = (s.row ??= { step: -1, i: 0 }),
    len = q.size || q.length || q.count;
  const cell = () => (grid ? y.i * 8 + x.i : x.i);
  const addr = grid ? r.XAddr : r.Address;
  x.clocked = !!r.Clock?.contract || !!r.XClock?.contract;
  y.clocked = !!r.YClock?.contract;
  const relative = q.relative && r.Root?.contract;
  const base = () => (q.relative ? (relative ? r.Root.v : p.Base) : 60) + p.Transpose + r.Offset.v;
  let lastRawTarget = Number.NaN;
  s.target ??= 60;
  s.current ??= 60;
  s.serial ??= 0;
  s.age ??= 0;
  return () => {
    const c = read();
    const high = !r.Run.contract || r.Run.v > 0,
      rise = high && !s.high;
    s.high = high;
    const launch =
      (rise && (q.mode === "One-shot" || q.mode === "Retrigger")) ||
      (arp && q.retrigger && r.Notes.v && !s.held);
    const a = tx(c, launch),
      b = grid && ty!(c);
    if (a.restart) {
      s.done = false;
      s.live = false;
      s.active = high;
    }
    if (q.mode === "One-shot" && rise) s.active = true;
    const enabled = c.running && (q.mode === "One-shot" ? s.active && !s.done : high);
    const advance = enabled || (q.mode === "Free" && c.running);
    const moveX = axis(
      x,
      len,
      q.direction,
      addr,
      advance && (a.tick || (launch && !r.Clock?.contract)),
      a.restart
    );
    const moveY = grid && axis(y, len, q.yDirection, r.YAddr, enabled && b.tick, b.restart);
    let hit =
      enabled &&
      (moveX || moveY) &&
      (x.step >= 0 || x.address >= 0 || (grid && (y.step >= 0 || y.address >= 0)));
    let end = x.end || y.end;
    if (advance && (moveX || moveY) && q.gate) {
      const vertical = moveY && !moveX,
        axis = vertical ? y : x,
        dir = vertical ? q.yDirection : q.direction;
      if (axis.address < 0)
        for (let j = 1; j < len && q.gate[cell()] === 3; j++) {
          axis.i = walk(axis, len, dir);
          end ||= axis.end;
        }
    }
    const i = cell();
    if (grid) {
      o.X.v = x.i;
      o.Y.v = y.i;
    }
    o.Index.v = grid ? y.i * len + x.i : x.i;
    o.End.v = +!!end;
    if (route) {
      route(i);
      return;
    }
    if (cv) {
      if (hit || s.from == null) {
        s.from = s.cv ?? q.cv[i];
        s.cv = q.cv[i];
      }
      const t = x.address >= 0 ? 1 : a.phase,
        u = q.curve[i] === 1 ? t : q.curve[i] === 2 ? t * t * (3 - 2 * t) : 1;
      const v = s.from + (q.cv[i] - s.from) * u;
      s.z += ((q.bipolar ? v : (v + 1) * 0.5) * p.Gain - s.z) / Math.max(1, sr * p.Smooth * 0.001);
      o.Out.v = s.z;
      return;
    }
    if (arp) {
      const result = play!(hit, a.restart);
      if (result < 0) {
        hit = false;
        s.live = false;
      }
    }
    if (!enabled) s.live = false;
    if (hit && q.mode === "One-shot" && end) {
      s.done = true;
      hit = s.live = false;
    }
    let trigger = false;
    if (hit) {
      const gate = arp ? q.mask[i] : q.gate[i],
        tie = gate === 2;
      s.age = 0;
      s.duration = Math.max(
        1,
        grid
          ? moveX && moveY
            ? Math.min(a.samples, b.samples)
            : moveY
              ? b.samples
              : a.samples
          : a.samples
      );
      s.ratchets = q.ratchet?.[i] || 1;
      s.sub = 0;
      s.tie = tie;
      s.live = tie ? s.live : gate === 1 && (!q.chance || Math.random() < q.chance[i]);
      if (!arp) {
        o.A.v = q.a[i];
        if (o.B) {
          o.B.v = q.b[i];
          o.Accent.v = q.accent[i];
          o.Slide.v = q.slide[i];
        }
        if (s.live && !tie) {
          s.interval = q.pitch[i];
          o.Velocity.v = q.velocity?.[i] ?? 1;
          s.glide = q.slide?.[i] ? Math.ceil(sr * p.Glide * 0.001) : 0;
        }
      }
      trigger = s.live && !tie;
    }
    if (!arp) {
      const rawTarget = base() + (s.interval || 0);
      if (rawTarget !== lastRawTarget) {
        lastRawTarget = rawTarget;
        s.target = clamp(rawTarget, 0, 127);
      }
      if (s.glide > 0) s.current += (s.target - s.current) / s.glide--;
      else s.current = s.target;
    }
    o.Pitch.v = arp ? s.target : s.current;
    const elapsed = s.age++ / (s.duration || 1);
    const progress =
      (!grid && x.address < 0 && !r.Clock.contract ? a.phase : elapsed) * (s.ratchets || 1);
    if (s.live && !s.tie && progress < s.ratchets && Math.floor(progress) > s.sub) {
      s.sub++;
      trigger = true;
    }
    let on = false;
    if (s.live) {
      if (s.tie || (progress < s.ratchets && progress % 1 < p.Width)) {
        on = true;
      } else if (!grid && q.gate && s.sub === s.ratchets - 1) {
        const backwards =
          q.direction === "Reverse" ||
          (q.direction === "Pendulum" && len > 1 && x.step % (2 * len - 2) >= len - 1);
        on = q.gate[mod(i + (backwards ? -1 : 1), len)] === 2;
      }
    }
    o.Gate.v = +!!on;
    o.Trigger.v = +!!trigger;
    o.Gate.attack = !!trigger;
    const e = o.Event;
    e.changed = !!trigger || e.v !== o.Gate.v;
    if (trigger) s.serial++;
    if (e.changed) e.frame = ctx.host.familyClock ?? ctx.host.ticks;
    e.id = s.serial;
    e.pitch = o.Pitch.v;
    e.vel = o.Velocity.v;
    e.v = o.Gate.v;
  };
}

// One event reader per allocator. Voice and unison copies just read their slot.
function allocate({ host, family, n, s, r, o }: KernelContext) {
  const first = !host.slot && !host.copy,
    capacity = family ? Math.max(host.g.settings.voices, host.g.chord?.length || 1) : 1;
  const state = first ? s : family.stacks[0].states[n.id];
  const pool = (state.pool ??= []);
  while (pool.length < capacity) pool.push({ pitch: 60, vel: 0, start: -1, gate: 0 });
  pool.length = capacity;
  const slot = pool[host.slot || 0],
    event = r.In;
  const score = (v: any) =>
    n.seq.steal === "Lowest" ? v.pitch : n.seq.steal === "Quietest" ? v.vel : v.start;
  return () => {
    if (first) {
      const fire = event.v > 0 && (!state.high || event.id !== state.last);
      state.high = event.v > 0;
      state.last = event.id;
      for (let j = 0; j < capacity; j++) {
        const v = pool[j];
        v.trigger = 0;
        if (event.v && !fire && v.gate && !event.count) v.pitch = event.pitch;
        if (!event.v || fire) v.gate = 0;
      }
      if (fire)
        for (let k = 0; k < Math.min(capacity, event.count || 1); k++) {
          let v = null;
          for (let j = 0; j < capacity; j++) {
            const b = pool[j];
            if (b.gate) continue;
            if (b.start < 0) {
              v = b;
              break;
            }
            if (!v || score(b) < score(v)) v = b;
          }
          v.pitch = event.pitches?.[k] ?? event.pitch;
          v.vel = event.velocities?.[k] ?? event.vel;
          v.start = ++state.b;
          v.gate = v.trigger = 1;
        }
    }
    o.Pitch.v = slot.pitch;
    o.Velocity.v = slot.vel;
    o.Gate.v = slot.gate;
    o.Trigger.v = slot.trigger;
    o.Gate.attack = !!slot.trigger;
  };
}
