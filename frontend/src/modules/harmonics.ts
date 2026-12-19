import { clamp } from "../engine/values";
import { createAnalogTracker, shapeAnalogOsc } from "./analog";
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
      const { s, p, r, o, sr, n, host } = ctx,
        tick = prepare(ctx),
        useAnalog = n?.t === "vector" || n?.t === "distortion",
        tracker = useAnalog ? createAnalogTracker(n.id, host, sr, false) : null;
      let lastPitch = NaN,
        hz = 0,
        step = 0;
      const stepAnalog = () => {
        if (!tracker) return 0;
        const cfg = tracker.step(n.analog);
        if (cfg.on && !s.analogInit) {
          s.analogInit = 1;
          s.a = (s.a + tracker.freePhase) % 1;
        }
        return cfg.on ? cfg.warmth : 0;
      };
      return () => {
        const warmth = stepAnalog();
        const high = r.Sync.v > 0;
        if (high && !s.high) s.a = 0;
        const pitch = r.Pitch.v + p.Tune + (tracker ? tracker.pitchSemitones() : 0);
        if (pitch !== lastPitch) {
          lastPitch = pitch;
          hz = clamp(440 * 2 ** ((pitch - 69) / 12), 5, sr * 0.45);
          step = hz / sr;
        }
        s.sync = high && !s.high;
        s.high = high;
        const raw = tick(s.a, step, hz);
        o.Out.v = warmth > 0 ? shapeAnalogOsc(raw, warmth) : raw;
        s.a = (s.a + step) % 1;
      };
    },
  };
}
const pdTableSize = 16384;
const pdSinTable = Float64Array.from({ length: pdTableSize + 1 }, (_, i) =>
  Math.sin((tau * i) / pdTableSize)
);
function fastSinTurns(turns: number): number {
  const u = (turns - Math.floor(turns)) * pdTableSize;
  const idx = u | 0;
  return pdSinTable[idx] + (pdSinTable[idx + 1] - pdSinTable[idx]) * (u - idx);
}
function fastCosTurns(turns: number): number {
  return fastSinTurns(turns + 0.25);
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
    ({ p, r }: any) => {
      const inBend = r.Bend,
        inRes = r.Resonance;
      return (t: number, d: number) => {
        const bend = clamp(p.Bend + inBend.v);
        const m = 0.5 + (bend - 0.5) * 0.94 * (1 - 2 * d);
        const mix = clamp(p.Resonance + inRes.v);
        const dry = 1 - mix;
        const invM = 0.5 / m;
        const inv1M = 0.5 / (1 - m);
        const sweep = Math.min(p.Sweep, 0.44 / d);
        const stepQuarter = d * 0.25;
        let out = 0;
        for (let i = 0; i < 4; i++) {
          const raw = t + stepQuarter * i;
          const x = raw >= 1 ? raw - 1 : raw;
          const a = x < m ? x * invM : 0.5 + (x - m) * inv1M;
          out += dry * fastCosTurns(a) + mix * fastSinTurns(x * sweep) * (1 - x);
        }
        return out * 0.22;
      };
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
    ({ p, r, s }: any) => {
      const inVowel = r.Vowel,
        inBright = r.Brightness,
        inWidth = r.Width;
      const ks = new Float64Array(3),
        mixes = new Float64Array(3),
        gains = new Float64Array(3),
        cuts = new Float64Array(3),
        offsets = new Float64Array(3);
      let lastA = NaN,
        lastB = NaN,
        lastF = NaN,
        lastF1 = NaN,
        lastF2 = NaN,
        lastF3 = NaN;
      function updateFormants(a: number, b: number, d: number, f: number): void {
        lastA = a;
        lastB = b;
        lastF = f;
        lastF1 = p.F1;
        lastF2 = p.F2;
        lastF3 = p.F3;
        offsets[0] = lastF1;
        offsets[1] = lastF2;
        offsets[2] = lastF3;
        const i = Math.min(3, Math.floor(a)),
          frac = a - i,
          row0 = vowel[i],
          row1 = vowel[i + 1];
        for (let j = 0; j < 3; j++) {
          const hz = Math.max(90, row0[j] + frac * (row1[j] - row0[j]) + offsets[j]);
          const center = Math.max(1, hz / f),
            k = Math.floor(center);
          ks[j] = k;
          mixes[j] = center - k;
          gains[j] = (0.68 * (j ? b : 1)) / (1 + j * 0.28);
          cuts[j] = clamp((0.46 - (k + 1) * d) * 20);
        }
      }
      return (t: number, d: number, f: number) => {
        const a = clamp(p.Vowel + inVowel.v) * 4,
          b = clamp(p.Brightness + inBright.v),
          width = clamp(p.Width + inWidth.v);
        s.vowel = a;
        if (
          a !== lastA ||
          b !== lastB ||
          f !== lastF ||
          p.F1 !== lastF1 ||
          p.F2 !== lastF2 ||
          p.F3 !== lastF3
        ) {
          updateFormants(a, b, d, f);
        }
        const phase = tau * t;
        let out = 0.2 * Math.sin(phase);
        for (let j = 0; j < 3; j++) {
          const cut = cuts[j];
          if (cut === 0) continue;
          const k = ks[j],
            mix = mixes[j];
          out +=
            ((1 - mix) * Math.sin(phase * k) + mix * Math.sin(phase * (k + 1))) * gains[j] * cut;
        }
        return Math.tanh(out * (1 + width * Math.cos(phase)));
      };
    }
  ),
};
