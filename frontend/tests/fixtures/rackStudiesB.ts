import {
  attack,
  gate,
  key,
  lane,
  makeStudy,
  type RackStudySpec,
  sequence,
  sustain,
  velocity,
} from "./rackStudiesTypes";

const echo: [string, number, Record<string, number>] = [
  "syncdelay",
  0.23,
  { Feedback: 0.35, Cross: 0.68, Type: 1 },
];

export const rackStudiesB: RackStudySpec[] = [
  makeStudy(
    "Feedback",
    "Serge · Paper Bow",
    "Close the feedback loop from bridge to bow through a one-sample delay. A slow function varies friction. Adjust Pressure until the string speaks.",
    "Feedback Physical Evolving",
    ({ module: m, wire, map, lfo }) => {
      const pressure = m("slope", { Rise: 460, Fall: 954, Cycle: 1 }, { Trig: attack });
      const bow = m(
        "exciter",
        { Type: 6, Pressure: 0.36, Roughness: 0.22 },
        { Gate: gate, Velocity: velocity, Pressure: pressure + ".Out" }
      );
      const s = m(
        "string",
        { Brightness: 0.74, Drive: 4.2, Decay: 2.3, Pickup: 0.49 },
        { Pitch: key, In: bow + ".Out" }
      );
      const bridge = m("unitdelay", {}, { In: s + ".Bridge" });
      wire(bridge + ".Out", bow + ".Feedback");
      map(lfo(0.24), s + ".Pickup", 0.34);
      const lift = m("map", { Scale: 4 }, { In: s + ".Out" });
      const gain = m("mix", { A: 1, B: 0.28, C: 0 }, { A: lift + ".Out", B: s + ".Bridge" });
      const body = m(
        "resonator",
        { Ring: 0.94, Shape: 0.11, Mix: 0.67, Tune: 12 },
        { In: gain + ".Out", Pitch: key }
      );
      return body + ".Out";
    }
  ),
  makeStudy(
    "Rhythm & logic",
    "On the Run · Departure",
    "An eight-step EMS-style line. The same row chops noise into offbeat footsteps. A slow LFO moves the filter as the rhythm runs.",
    "Sequenced Classic Noise Lead",
    ({ module: m, env, map }) => {
      const row = sequence(
        m,
        [0, -5, -8, -5, -10, -7, -5, -3],
        {},
        { a: lane([0.1, 0.82, 0.24, 0.5, 0.1, 0.92, 0.27, 0.72]) }
      );
      const wave = m("osc", { Wave: 2, Tune: 12 }, { Pitch: row + ".Pitch" });
      const low = m(
        "filter",
        { Cutoff: 560, Res: 0.67, Amount: 0.62, Drive: 0.31 },
        { In: wave + ".Out", CV: env([1, 121, 0.09, 44], row + ".Gate") }
      );
      const tone = m(
        "vca",
        { Level: 0.68 },
        { In: low + ".Out", CV: env([1, 105, 0.38, 38], row + ".Gate") }
      );
      const dust = m("noise", { Level: 0.56 });
      const high = m("filter", { Cutoff: 4200, Res: 0.14 }, { In: dust + ".Out" });
      const foot = m("slope", { Rise: 0.7, Fall: 54, Bend: -0.65 }, { Trig: row + ".Trigger" });
      const hiss = m("vca", { Level: 0.03 }, { In: high + ".High", CV: foot + ".Out" });
      map(row + ".A", hiss + ".Level", 0.84);
      const sweep = m("lfo", { Rate: 0.13 });
      map(sweep + ".Out", low + ".Cutoff", 0.26);
      const bus = m("mix", { A: 0.85, B: 0.68, C: 0 }, { A: tone + ".Out", B: hiss + ".Out" });
      return bus + ".Out";
    }
  ),
  makeStudy(
    "Timbre & pitch",
    "Spectral Loom",
    "A silent vowel oscillator feeds a spectrum analyzer. Two bins animate different partials of the audible organ. Sweep Vowel or move either Bin.",
    "Evolving Keys Spectral Pads",
    ({ module: m, map, env, lfo }) => {
      const throat = m("formant", { Vowel: 0.45, Width: 0.6, Brightness: 0.82 }, { Pitch: key });
      map(lfo(0.29), throat + ".Vowel", 0.44);
      const frame = m("buffer", {}, { In: throat + ".Out" });
      const fft = m("spectrum", {}, { Frame: frame + ".Frame" });
      const band = (Bin: number) => {
        const b = m("band", { Bin }, { Bins: fft + ".Bins" });
        const gain = m("map", { Scale: 4 }, { In: b + ".Level" });
        return m("slew", { Rise: 26, Fall: 162 }, { In: gain + ".Out" }) + ".Out";
      };
      const a = m(
        "additive",
        { Partials: 24, Tilt: -0.07, Even: 0.05 },
        { Pitch: key, Even: band(128), Scan: band(320) }
      );
      const v = m("vca", { Level: 0.91 }, { In: a + ".Out", CV: env([126, 530, 0.82, 780], gate) });
      const sum = m("voicesum", {}, { In: v + ".Out" });
      return m("reverb", { Decay: 5, Mix: 0.31 }, { In: sum + ".Out" }) + ".Out";
    },
    { voices: 4, style: "Pads", meta: "Play chords" }
  ),
  makeStudy(
    "Timbre & pitch",
    "Subharmonic · Stairwell",
    "The bass waveform clocks a divider at audio rate. Two divisions reset separate functions that FM the carrier and open a folded sub voice. Try the first two negative ratios.",
    "Bass Clocked FM",
    ({ module: m, env }) => {
      const root = m("osc", { Wave: 0, Fine: 0, Tune: 12 }, { Pitch: key });
      const square = m("cmp", {}, { In: root + ".Out" });
      const div = m("divider", {}, { Clock: square + ".Gate", Reset: attack });
      const half = m("slope", { Rise: 0.9, Fall: 6.1, Bend: -0.21 }, { Trig: div + ".P4" });
      const third = m("slope", { Rise: 1.5, Fall: 9 }, { Trig: div + ".P5" });
      const carrier = m("osc", { Wave: 3, Fine: 0 }, { Pitch: key, FM: half + ".Out" });
      const sub = m("fold", { Drive: 2.7, Mix: 0.69 }, { In: carrier + ".Out" });
      const bite = m("vca", { Level: 0.57 }, { In: sub + ".Out", CV: third + ".Out" });
      const mix = m(
        "mix",
        { A: 0.42, B: 0.58, C: 0.27 },
        { A: root + ".Out", B: bite + ".Out", C: carrier + ".Out" }
      );
      return sustain(m, env, mix + ".Out", 0.88, 83);
    },
    { style: "Bass", meta: "Play low" }
  ),
  makeStudy(
    "Timbre & pitch",
    "Chord Organ · Undertow",
    "A shared chord collector feeds a seven-step arpeggio. Each allocated voice has a different terrain radius. The average envelope steers one shared phaser.",
    "Keys Evolving Polyphonic Pads",
    ({ module: m, map, env, lfo }) => {
      const pool = m("collect", {}, { In: key });
      const arp = m(
        "arp",
        { Width: 0.86, Octaves: 2 },
        { Notes: pool + ".Out" },
        { order: "Played", rate: "1/8T", length: 7, mask: lane([1, 1, 1, 0, 1, 1, 0]) }
      );
      const note = m("allocator", {}, { In: arp + ".Event" });
      const spread = m("spread", { Amount: 0.27 }, { In: lfo(0.18) });
      const terrain = m("terrain", { Radius: 0.39, Relief: 1.17 }, { Pitch: note + ".Pitch" });
      map(spread + ".Out", terrain + ".Radius", 0.29);
      const curve = env([45, 620, 0.69, 860], note + ".Gate");
      const voice = m("vca", { Level: 0.67 }, { In: terrain + ".Out", CV: curve });
      const mix = m("voicesum", {}, { In: voice + ".Out" });
      const follow = m("voicereduce", {}, { In: curve });
      const fx = m("phaser", { Depth: 0.56, Rate: 0.18 }, { In: mix + ".Out" });
      map(follow + ".Out", fx + ".Depth", 0.4);
      return fx + ".Out";
    },
    { style: "Arp", voices: 6, meta: "Hold a chord" }
  ),
  makeStudy(
    "Sequenced",
    "Silver Trace",
    "TB-303 style. Accents open the ladder while slides connect successive pitches.",
    "Classic Acid Bass",
    ({ module: m, env, map }) => {
      const row = m(
        "stepseq",
        { Glide: 61, Width: 0.86 },
        { Root: key, Run: gate },
        {
          mode: "Retrigger",
          length: 16,
          pitch: lane([0, 0, 12, 7, 0, 3, 0, 12, 10, 7, 0, 0, 3, 7, 10, 12]),
          gate: lane([1, 1, 1, 1, 0, 1, 1, 1, 1, 1, 1, 0, 1, 1, 1, 1]),
          slide: lane([0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0]),
          accent: lane([1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1]),
          velocity: lane([
            1, 0.64, 0.64, 0.64, 1, 0.64, 0.64, 1, 0.64, 0.64, 0.64, 0.64, 1, 0.64, 0.64, 1,
          ]),
        }
      );
      const wave = m("osc", { Wave: 1, Fine: 0 }, { Pitch: row + ".Pitch" });
      const tone = m(
        "filter",
        { Cutoff: 222, Res: 0.82, Amount: 0.72, Mode: 5, Drive: 0.62 },
        { In: wave + ".Out", CV: env([1, 146, 0.14, 66], row + ".Gate") }
      );
      map(row + ".Accent", tone + ".Cutoff", 0.18);
      const amp = m(
        "vca",
        { Level: 0.61 },
        { In: tone + ".Out", CV: env([1, 156, 0.45, 42], row + ".Gate") }
      );
      map(row + ".Velocity", amp + ".Level", 0.24);
      return amp + ".Out";
    },
    { style: "Sequence" }
  ),
  makeStudy(
    "Sequenced",
    "White Horizon",
    "Trance. Hold a chord for two octaves of detuned saws with overlapping releases.",
    "Trance Wide",
    ({ module: m, env, map }) => {
      const notes = m("collect", {}, { In: key });
      const arp = m(
        "arp",
        { Octaves: 2, Width: 0.64 },
        { Notes: notes + ".Out" },
        { order: "Up-down" }
      );
      const voice = m("allocator", {}, { In: arp + ".Event" });
      const wave = m("osc", { Wave: 1, Fine: 0 }, { Pitch: voice + ".Pitch" });
      const tone = m(
        "filter",
        { Cutoff: 980, Res: 0.35, Amount: 0.47, Drive: 0.12 },
        { In: wave + ".Out", CV: env([2, 245, 0.05, 210], voice + ".Gate") }
      );
      map(voice + ".Velocity", tone + ".Cutoff", 0.105);
      const amp = m(
        "vca",
        { Level: 0.61 },
        { In: tone + ".Out", CV: env([2, 240, 0.21, 242], voice + ".Gate") }
      );
      map(voice + ".Velocity", amp + ".Level", 0.24);
      return amp + ".Out";
    },
    {
      voices: 4,
      unison: [3, 14],
      style: "Arp",
      meta: "Hold a chord",
      fx: [echo, ["reverb", 0.39, { Decay: 6.8, Damp: 0.61 }]],
    }
  ),
  makeStudy(
    "Sequenced",
    "Compass Rose",
    "Cartesian. Independent clocks scan a four-by-four grid. Each cell stores pitch and filter position.",
    "Generative Digital",
    ({ module: m, env, map }) => {
      const pitch = Array<number>(64).fill(0);
      const a = pitch.slice();
      const cells = [0, 7, 12, 3, 10, 5, 15, 7, 12, 0, 19, 10, 3, 15, 7, 5];
      cells.forEach((x, i) => {
        const j = Math.floor(i / 4) * 8 + (i % 4);
        pitch[j] = x;
        a[j] = (i % 5) / 2 - 1;
      });
      const grid = m(
        "cartesian",
        { Width: 0.57 },
        { Root: key, Run: gate },
        { pitch, a, yRate: "1/8.", yDirection: "Pendulum" }
      );
      const wave = m(
        "complex",
        { Ratio: 3, Index: 0.7, Fold: 1, Blend: 0.52 },
        { Pitch: grid + ".Pitch" },
        null,
        { topology: "Phase" }
      );
      const curve = env([2, 245, 0.05, 210], grid + ".Gate");
      const tone = m(
        "filter",
        { Cutoff: 1240, Res: 0.4, Amount: 0.23, Drive: 0.12 },
        { In: wave + ".Out", CV: curve }
      );
      map(grid + ".A", tone + ".Cutoff", 0.105);
      const amp = m("vca", { Level: 0.61 }, { In: tone + ".Out", CV: curve });
      map(grid + ".Velocity", amp + ".Level", 0.24);
      return amp + ".Out";
    },
    { style: "Sequence", fx: [echo] }
  ),
];
