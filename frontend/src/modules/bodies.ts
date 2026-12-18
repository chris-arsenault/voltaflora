import type { Patch } from "../engine/model";
// Time-domain waveguide and dissipative modal banks. Limit stored energy,
// not just the summed output, so overloads don't leave a hidden ringing tail.
import { clamp } from "../engine/values";
const tau = 2 * Math.PI,
  u = (x = 0.5) => [0, 1, x, "%"],
  edge = ["gate", "trigger"],
  cv = ["cv"];
const hit = { Strike: edge, Gate: ["gate"], Velocity: ["velocity", "cv"] };
const control = { Hardness: u(0.6), Pressure: u(0.55) };
const play = {
  Tune: [-24, 24, 0, "st"],
  Tuning: [0, 1, 0, "tuning", 1],
  Drive: [0, 6, 1, "×"],
  Decay: [0.04, 16, 2.8, "s", 0, true],
  Damping: u(0.35),
};
const defs = { Pitch: 48, Velocity: 1 };
export const labels = {
  tuning: ["Musical", "Physical"],
  geometry: ["Closed", "Open", "Bottle", "Box"],
  shape2: ["Round", "Rectangle"],
  excitation: ["Impulse", "Pick", "Hammer", "Noise", "Friction", "Breath", "Bow"],
};
function source({ s, r, p, sr }: any, fixed?: any) {
  s.noise ??= 192803;
  s.age ??= 0;
  return (feedback = 0) => {
    const type = fixed ?? p.Type,
      high = r.Strike.v > 0 || (!r.Strike.contract && r.Gate.v > 0);
    const fresh = high && (!s.high || r.Strike.attack || r.Gate.attack);
    if (fresh) {
      s.age = 0;
      s.vel = clamp(r.Velocity.v);
      s.impulse = 1;
    }
    s.high = high;
    const pressure = clamp(p.Pressure + (r.Pressure?.v || 0)),
      hard = clamp(p.Hardness + (r.Hardness?.v || 0));
    const sustain = type >= 4 && (r.Gate.v > 0 || high);
    if (!sustain && !(s.impulse > 0.0001)) return 0;
    s.noise = (Math.imul(s.noise, 1664525) + 1013904223) >>> 0;
    const noise = s.noise / 2147483648 - 1;
    const rough = clamp((p.Roughness ?? 0.28) + (r.Roughness?.v || 0));
    const duration = (p.Duration ?? (type === 1 ? 7 : 14)) * 0.001;
    const t = s.age++ / sr;
    const k = 1 - Math.exp((-tau * (240 + hard ** 2 * 15000)) / sr);
    s.lp = (s.lp || 0) + k * (noise - (s.lp || 0));
    const impulse = s.impulse || 0;
    s.impulse = sustain ? 1 : impulse * Math.exp(-6 / (duration * sr));
    let x;
    switch (type) {
      case 0:
        x = fresh ? 1 : 0;
        break;
      case 1:
        x = 0.6 * s.lp + 0.45 * Math.sin(Math.min(Math.PI, t * Math.PI * (450 + hard * 1600)));
        break;
      case 2:
        x = Math.sin(Math.min(Math.PI, t * Math.PI * (250 + hard * 1500))) + 0.19 * s.lp;
        break;
      case 3:
        x = s.lp;
        break;
      case 4:
        x = 0.18 * Math.tanh((s.lp + rough * noise) * 3);
        break;
      case 5:
        x = 0.13 * (s.lp + rough * 0.25 * noise);
        break;
      case 6: {
        const speed = pressure * 0.24 - feedback;
        x = 0.15 * (speed * Math.exp(-7 * speed * speed) + rough * 0.25 * s.lp);
        break;
      }
    }
    return x * (type === 0 ? 1 : impulse) * (s.vel ?? clamp(r.Velocity.v)) * (0.25 + pressure);
  };
}
function body(name: string, description: string, physical: any, prepare: any, type: number) {
  const inputs: Record<string, string[]> = { In: ["audio"], Pitch: ["pitch"], ...hit };
  for (const k of [...Object.keys(physical), "Damping", "Hardness", "Pressure", "Decay"])
    if (!["Geometry", "Shape"].includes(k)) inputs[k] = cv;
  return {
    name,
    description,
    color: "#edbb86",
    pitched: true,
    defaults: defs,
    inputs,
    outputs: { Out: "audio", Bridge: "audio", Energy: "cv" },
    params: { ...play, ...physical, ...control, Type: [0, 6, type, "excitation", 1] },
    prepare,
    render: picture,
  };
}
const read = (r: any, p: any, key: string) => clamp(p[key] + r[key].v);
const hz = (r: any, p: any) => 440 * 2 ** ((clamp(r.Pitch.v + p.Tune, 0, 127) - 69) / 12);
const decay = (r: any, p: any) => clamp(p.Decay * 2 ** (3 * r.Decay.v), 0.025, 20);
function finish(o: any, s: any, wet: any, bridge: any, sr: number) {
  s.dc = (s.dc || 0) + ((wet - (s.dc || 0)) * 38) / sr;
  o.Out.v = 0.92 * Math.tanh(wet - s.dc);
  o.Bridge.v = 0.92 * Math.tanh(bridge);
  s.energy = (s.energy || 0) + (o.Out.v ** 2 - (s.energy || 0)) * Math.min(1, 150 / sr);
  o.Energy.v = Math.sqrt(s.energy);
}
function string(ctx: any) {
  const { s, p, r, o, sr } = ctx,
    excite = source(ctx);
  const len = Math.ceil(sr / 12) + 8,
    buf = (s.line ??= new Float64Array(len));
  const pluck = (s.pickLine ??= new Float64Array(len));
  let pos = s.pos || 0,
    loss = 0,
    d = 0,
    g = 0,
    ap = 0,
    at = 0,
    pick = 0,
    bright = 0,
    step = 0;
  const tap = (delay: any) => {
    let t = pos - delay;
    if (t < 0) t += len;
    const i = Math.floor(t),
      k = t - i;
    return buf[i] + (buf[i + 1 === len ? 0 : i + 1] - buf[i]) * k;
  };
  return () => {
    if (!(step++ & 7)) {
      const tension = 0.06 + read(r, p, "Tension"),
        density = 0.06 + read(r, p, "Density");
      const f = clamp(hz(r, p) * (p.Tuning ? Math.sqrt(tension / density) : 1), 12, sr * 0.22);
      const stiff = read(r, p, "Stiffness");
      bright = read(r, p, "Brightness");
      ap = 0.06 + 0.53 * stiff + 0.1 * tension;
      loss = clamp(
        0.035 + 0.54 * read(r, p, "Damping") + 0.28 * (1 - bright) + 0.06 * density,
        0.02,
        0.94
      );
      // Account for group delay of the low-pass and dispersive all-pass.
      d = Math.max(2.05, sr / f - loss - (1 - ap) / (1 + ap));
      g = Math.exp(-Math.log(1000) / (f * decay(r, p)));
      at = 0.02 + 0.96 * read(r, p, "Pluck");
      pick = 0.02 + 0.96 * read(r, p, "Pickup");
      s.period ??= d;
    }
    s.period += (d - s.period) * Math.min(1, 2100 / sr);
    const period = s.period,
      back = tap(period);
    const low = back + ((s.last || 0) - back) * loss;
    s.last = back;
    const dispersed = ap * low + (s.memory || 0);
    s.memory = low - ap * dispersed;
    const strike = excite(back);
    pluck[pos] = strike;
    const direct = strike - 0.8 * pluck[(pos + len - Math.max(1, Math.round(period * at))) % len];
    const injection = direct + (r.In.v === 0 ? 0 : Math.tanh(r.In.v)) * p.Drive * 0.12;
    const x = dispersed * g + injection;
    // Unity gain for quiet waves, a soft knee on overdriven recirculation.
    buf[pos] =
      Math.abs(x) < 0.72
        ? x
        : Math.sign(x) * (0.72 + 0.28 * Math.tanh((Math.abs(x) - 0.72) / 0.28));
    const out = tap(Math.max(1, period * pick)) - back;
    const bridge = back - tap(Math.max(1, period * at));
    finish(o, s, (out * 0.56 + bridge * 0.2 + back * 0.13) * (1 + bright), bridge, sr);
    s.pos = pos = (pos + 1) % len;
  };
}
const circle = [1, 1.593, 2.136, 2.296, 2.653, 2.918, 3.156, 3.5, 3.599, 3.652, 4.06, 4.23];
function sameVec(prev: Float64Array, next: Float64Array): boolean {
  for (let i = 0; i < prev.length; i++) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}
function modes(ctx: any) {
  const { n, s, p, r, o, sr } = ctx,
    drum = n.t === "membrane",
    excite = source(ctx),
    N = 12;
  const x = (s.mX ??= new Float64Array(N)),
    y = (s.mY ??= new Float64Array(N));
  const a = new Float64Array(N),
    b = a.slice(),
    inGain = a.slice(),
    outGain = a.slice(),
    prevKey = new Float64Array(12).fill(Number.NaN),
    nextKey = new Float64Array(12);
  let tick = 0,
    bridge = 0,
    fundamental = 0;
  return () => {
    if (!(tick++ & 15)) {
      const depth = read(r, p, "Damping"),
        time = decay(r, p),
        at = 0.025 + 0.95 * read(r, p, "Position");
      let f = hz(r, p);
      nextKey[0] = depth;
      nextKey[1] = time;
      nextKey[2] = f;
      nextKey[3] = at;
      nextKey[4] = p.Tuning;
      nextKey[5] = drum ? p.Shape : p.Geometry;
      nextKey[6] = drum ? read(r, p, "Aspect") : read(r, p, "Length");
      nextKey[7] = drum ? read(r, p, "Rim") : read(r, p, "Diameter");
      nextKey[8] = drum ? read(r, p, "Spread") : read(r, p, "Aperture");
      nextKey[9] = drum ? read(r, p, "Mass") : read(r, p, "Volume");
      nextKey[10] = drum ? read(r, p, "Tension") : read(r, p, "Absorption");
      if (!sameVec(prevKey, nextKey)) {
        prevKey.set(nextKey);
        let ratio = 1,
          scatter = 0,
          filter = 0,
          aperture = 1,
          loading = 1;
        if (drum) {
          ratio = 0.5 + nextKey[6] * 1.5;
          const rim = nextKey[7];
          scatter = nextKey[8] * 0.04 + rim * 0.008;
          const mass = nextKey[9],
            tension = nextKey[10];
          filter = 0.025 + (1 - rim) * 0.14 + 0.1 * mass;
          loading = (0.75 + 0.5 * tension) / (1 + 0.42 * mass);
          if (p.Tuning) f *= Math.sqrt((0.08 + tension) / (0.08 + mass)) * (0.86 + 0.28 * rim);
        } else {
          const length = 0.08 + 2 * nextKey[6],
            diam = 0.015 + 0.3 * nextKey[7];
          aperture = 0.025 + 0.975 * nextKey[8];
          const volume = 0.0003 + 0.08 * nextKey[9];
          ratio = clamp(length / diam, 1, 7);
          filter = nextKey[10] * 0.28 + (diam * 0.15) / length;
          loading =
            0.68 + Math.min(0.45, diam / length) + (p.Geometry >= 2 ? 0.16 - volume * 2 : 0);
          if (p.Tuning) {
            const natural = [
              343 / (4 * (length + 0.3 * diam)),
              343 / (2 * (length + 0.6 * diam)),
              (343 / tau) *
                Math.sqrt(
                  (Math.PI * ((diam * aperture) / 2) ** 2) / (volume * (length + 0.85 * diam))
                ),
              171.5 / Math.cbrt(volume),
            ][p.Geometry];
            f *= natural / 130.81278265;
          }
        }
        fundamental = f = clamp(f, 14, sr * 0.43);
        const needBox = drum ? Boolean(p.Shape) : p.Geometry >= 3;
        for (let i = 0; i < N; i++) {
          const m = (i % 4) + 1,
            l = 1 + (i >> 2);
          const box = needBox
            ? Math.sqrt((m * m + ratio * ratio * l * l) / (1 + ratio * ratio))
            : 1;
          const mult = drum
            ? (p.Shape ? box : circle[i]) * (1 + scatter * i)
            : p.Geometry === 0
              ? 2 * i + 1
              : p.Geometry === 1
                ? i + 1
                : p.Geometry === 2
                  ? i
                    ? 2 + i * ratio
                    : 1
                  : box;
          const freq = f * mult,
            cut = clamp((0.475 - freq / sr) * 20);
          const angle = tau * Math.min(0.475, freq / sr);
          const radius = Math.exp((-6.908 * (1 + depth * i * 0.75 + filter * i * i)) / (sr * time));
          a[i] = radius * Math.cos(angle);
          b[i] = radius * Math.sin(angle);
          inGain[i] = loading * Math.sin(Math.PI * at * (i + 1)) * cut;
          outGain[i] =
            (cut / (1 + 0.49 * i)) * (drum ? 1 : i ? aperture * (p.Geometry === 2 ? 0.24 : 1) : 1);
        }
      }
    }
    const noise = drum ? 0 : (s.noise / 2147483648 - 1) * read(r, p, "Turbulence") * 0.012;
    const inDrive = r.In.v === 0 ? 0 : Math.tanh(r.In.v);
    const impulse =
      (excite(bridge) * (0.025 + 0.025 * clamp(fundamental / 950)) + inDrive * p.Drive * 0.003) *
      (48000 / sr);
    const drive = impulse + noise * (r.Gate.v > 0 ? 1 : 0);
    let wet = 0;
    bridge = 0;
    for (let i = 0; i < N; i++) {
      let u = a[i] * x[i] - b[i] * y[i] + inGain[i] * drive,
        v = b[i] * x[i] + a[i] * y[i];
      const power = u * u + v * v;
      if (power > 0.36) {
        const scale = 0.6 / Math.sqrt(power);
        u *= scale;
        v *= scale;
      }
      x[i] = u;
      y[i] = v;
      wet += outGain[i] * v;
      bridge += outGain[i] * u;
    }
    finish(o, s, wet, bridge, sr);
  };
}
function picture({ w, h, p, c, col, live, line, dot }: any) {
  const energy = live?.energy || 0;
  if (p.Pluck != null) {
    line(
      (t: number) =>
        0.5 -
        0.38 * Math.sin(Math.PI * t) * (live?.strand?.[Math.min(63, Math.floor(t * 64))] || 0),
      col
    );
    for (const [v, k] of [
      [p.Pluck, "#ffe193"],
      [p.Pickup, "#81dfff"],
    ]) {
      c.fillStyle = k;
      c.fillRect(v * (w - 3), h * 0.19, 3, h * 0.62);
    }
  } else {
    for (let i = 0; i < 12; i++) {
      const v = live?.partials?.[i] || 0;
      c.fillStyle = col;
      c.globalAlpha = 0.45 + 0.55 * clamp(energy * 3);
      c.fillRect(
        (i * w) / 12 + 2,
        h * 0.84,
        Math.max(1, w / 12 - 4),
        -h * (0.025 + Math.min(0.73, v * 1.3))
      );
    }
    c.globalAlpha = 1;
    dot(w * p.Position, h * 0.14, 3, col);
  }
}
export const bodies = {
  string: body(
    "String",
    "Fractional-delay string with a dispersive bridge. Gold marks the pluck, blue the pickup. Physical tuning follows tension and density.",
    {
      Tension: u(),
      Density: u(),
      Stiffness: u(0.24),
      Brightness: u(0.7),
      Pluck: u(0.22),
      Pickup: u(0.76),
    },
    string,
    1
  ),
  cavity: body(
    "Cavity",
    "Closed or open air column, Helmholtz bottle or box. Switch to Physical for dimensions to set the fundamental. Feed In or strike the body.",
    {
      Geometry: [0, 3, 0, "geometry", 1],
      Length: u(0.3),
      Diameter: u(0.24),
      Volume: u(0.27),
      Aperture: u(0.55),
      Absorption: u(0.32),
      Position: u(0.29),
      Turbulence: u(0.08),
    },
    modes,
    2
  ),
  membrane: body(
    "Membrane",
    "Twelve modes of a circular or rectangular skin. Strike near the center or edge. Physical tuning follows mass, rim and tension.",
    {
      Shape: [0, 1, 0, "shape2", 1],
      Aspect: u(0.38),
      Tension: u(),
      Mass: u(),
      Rim: u(0.6),
      Spread: u(0.18),
      Position: u(0.31),
    },
    modes,
    2
  ),
  exciter: {
    name: "Exciter",
    color: "#edbb86",
    description:
      "Strike a body or sustain friction, breath or bow with Gate. Patch Out into one or more audio inputs.",
    inputs: { ...hit, Hardness: cv, Pressure: cv, Roughness: cv, Feedback: ["audio"] },
    outputs: { Out: "audio" },
    params: {
      Type: [0, 6, 1, "excitation", 1],
      ...control,
      Duration: [1, 700, 20, "ms", 0, true],
      Roughness: u(0.3),
    },
    prepare(ctx: any) {
      const drive = source(ctx);
      return () => {
        ctx.o.Out.v = drive(ctx.r.Feedback.v);
      };
    },
  },
};
