import { clamp } from "../engine/values";
const tau = 2 * Math.PI,
  u = (v = 0.5) => [0, 1, v, "%"];
const vowel = [
  [800, 1150, 2900],
  [530, 1840, 2480],
  [270, 2290, 3010],
  [570, 840, 2410],
  [300, 870, 2240],
];
const wave = ["Sine", "Triangle", "Saw", "Pulse"];
export const labels = { vwave: wave };
function blep(t: number, d: number) {
  if (t < d) {
    t /= d;
    return 2 * t - t * t - 1;
  }
  if (t > 1 - d) {
    t = (t - 1) / d;
    return 2 * t + t * t + 1;
  }
  return 0;
}
function shape(x: number, k: any, d: any) {
  if (k === 0) return Math.sin(tau * x);
  if (k === 1) return 1 - 4 * Math.abs(x - 0.5);
  if (k === 2) return 2 * x - 1 - blep(x, d);
  return (x < 0.5 ? 1 : -1) + blep(x, d) - blep((x + 0.5) % 1, d);
}
function source(name: string, description: string, params: any, jacks: any, prepare: any) {
  return {
    name,
    description,
    pitched: true,
    color: "#c2a2fb",
    inputs: {
      Pitch: ["pitch"],
      Sync: ["trigger", "gate"],
      ...Object.fromEntries(jacks.map((k: any) => [k, ["cv"]])),
    },
    outputs: { Out: "audio" },
    defaults: { Pitch: 60 },
    params: { Tune: [-36, 36, 0, "st"], ...params },
    prepare(ctx: any) {
      const { s, p, r, o, sr } = ctx,
        tick = prepare(ctx);
      return () => {
        const high = r.Sync.v > 0;
        if (high && !s.high) s.a = 0;
        const hz = clamp(440 * 2 ** ((r.Pitch.v + p.Tune - 69) / 12), 5, sr * 0.45);
        s.sync = high && !s.high;
        s.high = high;
        o.Out.v = tick(s.a, hz / sr, hz);
        s.a = (s.a + hz / sr) % 1;
      };
    },
  };
}
const v = (p: any, r: any, k: any) => clamp(p[k] + r[k].v);
export const harmonics = {
  vector: source(
    "Vector",
    "Four band-limited waveform choices at each corner. Drag the XY pad or patch both axes.",
    {
      X: u(0.35),
      Y: u(0.28),
      ...Object.fromEntries(["NW", "NE", "SW", "SE"].map((k, i) => [k, [0, 3, i, "vwave", 1]])),
    },
    ["X", "Y"],
    ({ p, r, s }: any) =>
      (t: any, d: any) => {
        const x = (s.vx = v(p, r, "X")),
          y = (s.vy = v(p, r, "Y"));
        return (
          0.84 *
          ((1 - y) * ((1 - x) * shape(t, p.NW, d) + x * shape(t, p.NE, d)) +
            y * ((1 - x) * shape(t, p.SW, d) + x * shape(t, p.SE, d)))
        );
      }
  ),
  distortion: source(
    "Phase Distortion",
    "Warp the phase of a cosine through a moving breakpoint. Resonance adds a synced sweep.",
    { Bend: u(0.32), Resonance: u(0.2), Sweep: [1, 16, 4, "×"] },
    ["Bend", "Resonance"],
    ({ p, r }: any) =>
      (t: any, d: number) => {
        const m = 0.5 + (v(p, r, "Bend") - 0.5) * 0.94 * (1 - 2 * d),
          mix = v(p, r, "Resonance");
        let out = 0;
        for (let i = 0; i < 4; i++) {
          const x = (t + d * i * 0.25) % 1,
            a = x < m ? (0.5 * x) / m : 0.5 + (0.5 * (x - m)) / (1 - m);
          out +=
            (1 - mix) * Math.cos(tau * a) +
            mix * Math.sin(tau * x * Math.min(p.Sweep, 0.44 / d)) * (1 - x);
        }
        return out * 0.22;
      }
  ),
  additive: source(
    "Additive",
    "Draw up to 64 partials. Scan the spectral envelope, detune upper harmonics or shift the balance of odd and even tones.",
    { Partials: [1, 64, 32, "", 1], Tilt: [-1, 1, 0, ""], Even: u(), Stretch: u(0), Scan: u(0) },
    ["Even", "Stretch", "Scan"],
    ({ s, p, n, r }: any) => {
      const ph = (s.ph ??= new Float64Array(64)),
        g = (s.gains ??= new Float64Array(64)),
        rate = g.slice();
      let frame = 0,
        norm = 1,
        last: any;
      return (t: any, d: number) => {
        if (s.sync) ph.fill(0);
        if (!(frame++ & 15) || last !== d) {
          last = d;
          const even = v(p, r, "Even"),
            stretch = v(p, r, "Stretch"),
            scan = Math.round(v(p, r, "Scan") * 63);
          let energy = 0;
          for (let i = 0; i < 64; i++) {
            const k = i + 1;
            rate[i] = d * k * Math.sqrt(1 + 0.001 * stretch * i * i);
            g[i] =
              i < p.Partials
                ? n.spectrum[(i + scan) % 64] *
                  (i % 2 ? even : 1 - even) *
                  2 *
                  k ** p.Tilt *
                  clamp((0.47 - rate[i]) * 16)
                : 0;
            energy += g[i] ** 2;
          }
          norm = 0.68 / Math.max(1, Math.sqrt(energy));
        }
        let total = 0;
        for (let i = 0; i < p.Partials; i++) {
          if (rate[i] >= 0.47) break;
          total += Math.sin(ph[i] * tau) * g[i];
          ph[i] = (ph[i] + rate[i]) % 1;
        }
        return Math.tanh(total * norm);
      };
    }
  ),
  formant: source(
    "Formant",
    "Morph A • E • I • O • U. Three independent offsets tune the moving vowel peaks. A phase-synchronous oscillator pair tracks each formant.",
    {
      Vowel: u(0.2),
      Width: u(0.5),
      Brightness: u(0.55),
      F1: [-250, 600, 0, "Hz"],
      F2: [-600, 1000, 0, "Hz"],
      F3: [-1000, 2500, 0, "Hz"],
    },
    ["Vowel", "Width", "Brightness"],
    ({ p, r, s }: any) =>
      (t: number, d: number, f: number) => {
        const a = (s.vowel = v(p, r, "Vowel") * 4),
          i = Math.min(3, Math.floor(a)),
          b = v(p, r, "Brightness"),
          width = v(p, r, "Width");
        let out = 0.2 * Math.sin(tau * t);
        for (let j = 0; j < 3; j++) {
          const hz = Math.max(
            90,
            vowel[i][j] + (a - i) * (vowel[i + 1][j] - vowel[i][j]) + p["F" + (j + 1)]
          );
          const center = Math.max(1, hz / f),
            k = Math.floor(center),
            mix = center - k;
          out +=
            ((1 - mix) * Math.sin(tau * t * k) + mix * Math.sin(tau * t * (k + 1))) *
            ((0.68 * (j ? b : 1)) / (1 + j * 0.28)) *
            clamp((0.46 - (k + 1) * d) * 20);
        }
        return Math.tanh(out * (1 + width * Math.cos(tau * t)));
      }
  ),
};
