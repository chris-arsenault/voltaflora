import type { ModuleNode, KernelContext } from "../engine/model";
import { clamp } from "../engine/values";
import { bandlimitedNamedWave, createAnalogTracker, shapeAnalogOsc } from "./analog";
const tau = Math.PI * 2;
const control = ["audio", "cv", "velocity", "gate", "trigger"];
const pitch = { Pitch: ["pitch"] };
const bipolar = (v = 0) => [-1, 1, v, ""];
const amount = (v = 0.5) => [0, 1, v, "%"];
const frequency = (v: any) => 440 * 2 ** ((clamp(v, -48, 150) - 69) / 12);
const periodic = (x: any) => x - Math.floor(x);
const pitched = { pitched: true, defaults: { Pitch: 48 } };
export const cycles = [0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
export const syncNames = [
  "4 bars",
  "2 bars",
  "1 bar",
  "1/2 bar",
  "1/3 bar",
  "1/4 bar",
  "1/6 bar",
  "1/8 bar",
  "1/12 bar",
  "1/16 bar",
  "1/24 bar",
  "1/32 bar",
];
export function shape(points: any, x: any) {
  let i = 1;
  while (i < points.length - 1 && points[i][0] < x) i++;
  const [a, y] = points[i - 1],
    [b, z, c = 1] = points[i];
  return y + (z - y) * clamp((x - a) / (b - a)) ** c;
}
import { sequenceDefaults } from "../sequencing/sequencing";
import { DEFAULT_BUS_LANES, DEFAULT_NOTES_TEXT } from "./patchUtilities";
export function initial(t: any) {
  if (t === "notes") return { text: DEFAULT_NOTES_TEXT, wide: false };
  if (t === "bus") return { lanes: DEFAULT_BUS_LANES.map((l) => ({ ...l })) };
  if (t === "additive") return { spectrum: Array.from({ length: 64 }, (_, i) => 1 / (i + 1)) };
  const seq = sequenceDefaults(t);
  if (seq) return { seq };
  if (t === "mseg")
    return {
      points: [
        [0, 0],
        [0.1, 1, 0.5],
        [0.33, 0.4, 2],
        [0.54, 0.84],
        [0.73, 0.53, 2],
        [1, 0],
      ],
      sustain: 4,
      loop: 2,
      behavior: "Sustain",
    };
  if (t === "lfo") return { sync: false, division: 4, phase: 0, mode: "Draw", bend: 0.5 };
  if (t === "macro") return { names: ["Bloom", "Motion", "Color", "Space"] };
  if (t === "mycelium")
    return {
      edges: Array.from({ length: 32 }, (_, i) => [i, (i + 1) % 32]).concat(
        Array.from({ length: 12 }, (_, i) => [i * 2, (i * 2 + 7) % 32])
      ),
      pickup: 0,
    };
  return {};
}
export function lfoValue(n: ModuleNode, x: number) {
  if (n.mode === "Sine") return Math.sin(x * tau);
  if (n.mode === "Triangle") return 1 - 4 * Math.abs(x - 0.5);
  if (n.mode === "Pulse") return x < (n.bend ?? 0.5) ? 1 : -1;
  if (n.mode === "Bend") {
    const t = x < 0.5 ? x * 2 : 2 - 2 * x,
      u = 1 - t,
      b = n.bend ?? 0.5;
    return 2 * (3 * u * u * t * b + 3 * u * t * t * b + t * t * t) - 1;
  }
  const v = x * (n.curve.length - 1),
    i = Math.min(n.curve.length - 2, v | 0);
  return n.curve[i] + (n.curve[i + 1] - n.curve[i]) * (v - i);
}
export function lfo({ r, o, p, s, sr, n, host }: KernelContext) {
  return () => {
    const edge = r.Reset.v > 0 && !s.z;
    s.z = r.Reset.v > 0;
    if (edge || (r.Sync.v > 0 && !s.sync)) s.a = 0;
    s.sync = r.Sync.v > 0;
    const step = n.sync ? cycles[n.division] * host.delta : p.Rate / sr;
    s.a = periodic(s.a + step);
    o.Out.v = p.Depth * lfoValue(n, periodic(s.a + (n.phase ?? 0)));
  };
}
const table = Float32Array.from({ length: 8192 }, (_, i) => Math.sin((tau * i) / 8192));
const sin = (x: number) => table[(x * 8192) & 8191];
export const instruments = {
  complex: {
    ...pitched,
    name: "Duplex",
    color: "#ffba80",
    inputs: { ...pitch, FM: control, Sync: ["trigger", "gate"] },
    outputs: { Out: "audio", Mod: "audio", Raw: "audio" },
    params: {
      Ratio: [0.125, 8, 2, "×"],
      Index: [0, 5, 0.68, ""],
      Fold: [1, 8, 1.45, "×"],
      Blend: amount(0.72),
    },
    description:
      "Two oscillators. A bipolar modulator drives the carrier frequency through zero. Blend the folded and clean carrier.",
    prepare({ r, o, p, s, sr, n, host }: KernelContext) {
      const tracker = createAnalogTracker(n.id, host, sr, false);
      let lastPitch = NaN,
        f = 0,
        lastModTune = NaN,
        modTuneScale = 1;
      function updateRates(driftSt: number): void {
        const pitch = r.Pitch.v + (n.tune || 0) + driftSt;
        if (pitch !== lastPitch) {
          lastPitch = pitch;
          f = frequency(pitch) / sr;
        }
        const modTune = n.modTune || 0;
        if (modTune !== lastModTune) {
          lastModTune = modTune;
          modTuneScale = 2 ** (modTune / 12);
        }
      }
      return () => {
        const cfg = tracker.step(n.analog);
        if (cfg.on && !s.analogInit) {
          s.analogInit = 1;
          s.a = periodic(s.a + tracker.freePhase);
        }
        updateRates(tracker.pitchSemitones());
        if (r.Sync.v && !s.z) s.a = s.b = 0;
        s.z = r.Sync.v;
        const modStep = clamp(f * p.Ratio * modTuneScale * (1 + (n.back || 0) * s.c), -0.46, 0.46);
        s.b = periodic(s.b + modStep);
        const mod = (o.Mod.v = bandlimitedNamedWave(n.modWave, s.b, modStep));
        const pm = n.topology === "Phase",
          amount = p.Index * mod + 4 * r.FM.v;
        const carStep = clamp(
          f * (pm ? 1 : n.topology === "Exponential" ? 2 ** amount : 1 + amount),
          -0.46,
          0.46
        );
        s.a = periodic(s.a + carStep);
        const raw =
          (s.c =
          o.Raw.v =
            bandlimitedNamedWave(n.carrier, s.a + (pm ? amount / tau : 0), carStep));
        const folded = raw + p.Blend * (1 - Math.abs(((raw * p.Fold + 13) % 4) - 2) - raw);
        o.Out.v = cfg.on ? shapeAnalogOsc(folded, cfg.warmth) : folded;
      };
    },
  },
  macro: {
    name: "Macros",
    color: "#ffda78",
    inputs: {},
    outputs: { A: "cv", B: "cv", C: "cv", D: "cv" },
    params: { A: amount(0.3), B: amount(0.55), C: amount(0.4), D: amount(0.27) },
    description:
      "Four named controls. Drag each output to any number of parameters or use it to scale a modulation route.",
    prepare({ o, p }: any) {
      return () => {
        o.A.v = p.A;
        o.B.v = p.B;
        o.C.v = p.C;
        o.D.v = p.D;
      };
    },
  },
  mseg: {
    name: "MSEG",
    color: "#92d6ff",
    inputs: { Gate: ["gate", "trigger"] },
    outputs: { Env: "cv", End: "trigger" },
    params: { Time: [0.04, 8, 1.25, "s", 0, "log"], Depth: amount(1) },
    description:
      "Multistage envelope. Draw breakpoints and curvature, hold or cycle a segment while gated, then play its release.",
    prepare({ r, o, p, s, sr, n, host }: KernelContext) {
      const points = n.points,
        hold = points[n.sustain][0],
        loop = points[n.loop][0];
      return () => {
        const gate = r.Gate.v > 0;
        if (
          gate &&
          (!s.z || r.Gate.attack || (host.attack && r.Gate === host.signals["note.Gate"]))
        ) {
          s.a = 0;
          s.b = 1;
          s.c = 0;
          s.began = host.familyClock ?? 0;
          s.attacks = (s.attacks || 0) + 1;
        }
        if (!gate && s.z && n.behavior !== "One shot" && s.a < hold) {
          s.c = shape(points, s.a) - shape(points, hold);
          s.a = hold;
        }
        if (gate && !s.z) s.c = 0;
        s.z = gate;
        o.End.v = 0;
        if (s.b) {
          s.a += n.sync ? cycles[n.division ?? 2] * host.delta : 1 / (sr * p.Time);
          if (gate && s.a >= hold && n.behavior !== "One shot")
            s.a = n.behavior === "Loop" ? loop : hold;
          if (s.a >= 1) {
            s.a = 1;
            s.b = 0;
            o.End.v = 1;
          }
        }
        o.Env.v = s.b ? clamp(shape(points, s.a) + (s.c * (1 - s.a)) / (1 - hold)) * p.Depth : 0;
      };
    },
  },
  mycelium: {
    ...pitched,
    name: "Mycelium",
    color: "#b0f1a1",
    inputs: { ...pitch, Disturb: control, Inject: control, Voices: ["excitation"] },
    outputs: { Out: "audio", Tap: "audio", East: "audio", West: "audio", Order: "cv" },
    params: {
      Scatter: [0, 2, 0.61, "oct"],
      Couple: [0, 140, 23, "Hz"],
      Pull: amount(0.32),
      Focus: amount(0.23),
    },
    description:
      "32 locally coupled oscillators. Voices accepts a Voice Exciter bank starting at East. Draw links, disturb individual phases and listen to a neighborhood. Order measures phase coherence.",
    prepare({ n, s, r, o, p, sr, host }: KernelContext) {
      if (!s.phases) {
        s.phases = Float64Array.from({ length: 32 }, (_, i) =>
          periodic(i * 0.61803399 + (host.seed || 0))
        );
        s.offset = new Float64Array(32);
        s.force = new Float64Array(32);
        s.frame = 0;
      }
      const ph = s.phases,
        force = s.force,
        offset = s.offset;
      const degree = new Uint8Array(32),
        links = n.edges;
      for (const [a, b] of links) {
        degree[a]++;
        degree[b]++;
      }
      const neighbors = new Set([n.pickup]);
      for (const [a, b] of links)
        if (a === n.pickup || b === n.pickup) neighbors.add(a === n.pickup ? b : a);
      const local = [...neighbors];
      function region(center: any) {
        return [
          ...new Set([
            center,
            ...links
              .filter(([a, b]: any) => a === center || b === center)
              .map(([a, b]: any) => (a === center ? b : a)),
          ]),
        ];
      }
      const east = region(n.east ?? 10),
        west = region(n.west ?? 21);
      const target = n.distribute ? ((n.east ?? 10) + (host.slot || 0)) % 32 : (n.east ?? 10);
      const sample = (list: any) => {
        let sum = 0;
        for (let i = 0; i < list.length; i++) sum += sin(ph[list[i]]);
        return sum / list.length;
      };
      host.networks[n.id] = s;
      return () => {
        // Update coupling slower than the audio phases. Forces depend on differences.
        if ((s.frame++ & 15) === 0) {
          force.fill(0);
          for (let j = 0; j < links.length; j++) {
            const a = links[j][0],
              b = links[j][1],
              f =
                sin(ph[b] - ph[a]) *
                (links[j][2] ?? 1) *
                (1 + (n.evolve || 0) * sin((s.frame / sr) * 0.25 + j * 0.31));
            force[a] += f;
            force[b] -= f;
          }
          let re = 0,
            im = 0;
          for (let j = 0; j < 32; j++) {
            re += sin(ph[j] + 0.25);
            im += sin(ph[j]);
            const spread = (periodic(j * 0.61803399) - 0.5) * p.Scatter;
            offset[j] = 2 ** (spread * (1 - p.Pull) + (n.tuning?.[j] || 0) / 12);
            force[j] = (force[j] * p.Couple) / (degree[j] || 1);
          }
          o.Order.v = Math.hypot(re, im) / 32;
        }
        const f = frequency(r.Pitch.v),
          ext = r.Disturb.v * 260;
        for (let k = 0; k < r.Voices.v; k++)
          ph[(k + (n.east ?? 10)) % 32] += (r.Voices.data[k] * 260) / sr;
        let sum = 0,
          near = 0;
        for (let j = 0; j < 32; j++) {
          ph[j] = periodic(
            ph[j] +
              (f * offset[j] +
                force[j] +
                (j === n.pickup ? ext : 0) +
                (j === target ? r.Inject.v * 260 : 0)) /
                sr
          );
          sum += sin(ph[j]);
        }
        for (let j = 0; j < local.length; j++) near += sin(ph[local[j]]);
        o.Tap.v = near / local.length;
        o.East.v = sample(east);
        o.West.v = sample(west);
        o.Out.v = (1 - p.Focus) * Math.tanh(sum * 0.094) + p.Focus * o.Tap.v;
      };
    },
  },
};
