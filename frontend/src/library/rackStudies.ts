// Every connection below becomes a regular editable cable or modulation route.
// Each study returns the final socket, never a custom DSP shortcut.
export const rackStudies: {
  group: string;
  name: string;
  desc: string;
  tags: string[];
  rack: (api: any) => string;
  style?: string;
  meta?: string;
}[] = [];
function study(
  group: any,
  name: string,
  desc: any,
  tags: any,
  rack: any,
  options: Record<string, any> = {}
) {
  rackStudies.push({ group, name, desc, tags: tags.split(" "), rack, ...options });
}
const key = "note.Pitch",
  attack = "note.Trigger",
  gate = "note.Gate",
  velocity = "note.Velocity";
function sustain(m: any, env: any, signal: any, level = 0.72, release = 210) {
  const CV = env([6, 60, 1, release], gate);
  return m("vca", { Level: level }, { In: signal, CV }) + ".Out";
}
function sequence(m: any, pitches: any, inputs: any, options: Record<string, any> = {}) {
  const id = m(
    "stepseq",
    { Width: 0.58 },
    { Root: key, Run: gate, ...inputs },
    { mode: "Retrigger", length: pitches.length, pitch: lane(pitches), ...options }
  );
  return id;
}
const lane = (values: any) => Array.from({ length: 32 }, (_, i) => values[i % values.length]);

study(
  "Feedback",
  "Krell · First Contact",
  "Todd Barton / Krell. Each completed contour samples chaos for its next duration and pitch. Try Orbit for a different trajectory.",
  "Generative West-Coast Lead",
  ({ module: m, map, env }: any) => {
    const c = m("chaos", { Rate: 4, Orbit: 33 });
    const a = m("slope", { Cycle: 1, Rise: 74, Fall: 218, Bend: -0.33 }, { Trig: attack });
    const sample = m("hold", { Glide: 0, Scale: 0.91 }, { Signal: c + ".X", Trig: a + ".EOC" });
    const time = m("hold", { Glide: 8, Scale: 1 }, { Signal: c + ".Y", Trig: a + ".EOC" });
    map(time + ".Out", a + ".Fall", 0.18);
    map(sample + ".Out", a + ".Rise", -0.21);
    const bend = m("slew", { Rise: 34, Fall: 80 }, { In: sample + ".Out" });
    const osc = m("osc", { Wave: 0, Fine: 0 }, { Pitch: key, FM: bend + ".Out" });
    const wave = m("fold", { Drive: 1.3, Mix: 0.8 }, { In: osc + ".Out" });
    map(a + ".Out", wave + ".Drive", 0.48);
    const v = m("vca", { Level: 0.74 }, { In: wave + ".Out", CV: a + ".Out" });
    const tail = m(
      "delay",
      { Time: 441, Feedback: 0.52, Mix: 0.35, Type: 1 },
      { In: sustain(m, env, v + ".Out", 0.85) }
    );
    return tail + ".Out";
  }
);

study(
  "Struck & plucked",
  "Buchla · Wooden Satellite",
  "West Coast bongo. A short function opens FM, a longer one closes both filter and level. Velocity changes the strike.",
  "Plucks West-Coast FM Percussion",
  ({ module: m, env, map }: any) => {
    const hit = m("slope", { Rise: 0.6, Fall: 65, Bend: -0.87 }, { Trig: attack });
    const strike = m("osc", { Wave: 0, Tune: 19, Fine: 14 }, { Pitch: key });
    const index = m("vca", { Level: 0.24 }, { In: strike + ".Out", CV: hit + ".Out" });
    map(velocity, index + ".Level", 0.7);
    const body = m("osc", { Wave: 0, Fine: 0 }, { Pitch: key, FM: index + ".Out" });
    const contour = m("slope", { Rise: 1.4, Fall: 508, Bend: -0.64 }, { Trig: attack });
    const gateTone = m(
      "filter",
      { Cutoff: 126, Res: 0.15, Amount: 0.91 },
      { In: body + ".Out", CV: contour + ".Out" }
    );
    return m("vca", { Level: 0.93 }, { In: gateTone + ".Out", CV: contour + ".Out" }) + ".Out";
  },
  { style: "Plucks", meta: "Strike notes", voices: 4 }
);

study(
  "Rhythm & logic",
  "Turing · Two Birds",
  "Music Thing style. A clocked register picks the scale degree and biases a coin toss between string and bell. Set Change to zero to lock the loop.",
  "Generative Plucks Clocked",
  ({ module: m, env, map }: any) => {
    const clock = m("divider", {}, {}, { rate: "1/8" });
    const bits = m(
      "turing",
      { Length: 7, Change: 0.12, Range: 0.56, Seed: 711 },
      { Clock: clock + ".P3" }
    );
    const scale = m("quant", { Scale: 2, Octave: 4 }, { CV: bits + ".CV" });
    map(key, scale + ".Octave", 0.5);
    const coin = m(
      "bernoulli",
      { Chance: 0.53, Seed: 77 },
      { In: bits + ".Step", CV: bits + ".CV" }
    );
    const a = m(
      "string",
      { Brightness: 0.87, Decay: 1.9 },
      { Pitch: scale + ".Pitch", Strike: coin + ".A", Velocity: velocity }
    );
    const b = m(
      "resonator",
      { Shape: 0.75, Tune: 12, Ring: 1.4, Mix: 1 },
      { Pitch: scale + ".Pitch", Strike: coin + ".B" }
    );
    const pair = m(
      "stereo",
      {},
      { L: sustain(m, env, a + ".Out", 1, 490), R: sustain(m, env, b + ".Out", 0.76, 490) }
    );
    return pair + ".Pair";
  }
);

study(
  "Feedback",
  "Benjolin · Broken Compass",
  "Benjolin-inspired. One oscillator clocks a shift register that pulls both oscillators in opposite directions. Sweep Change to break the pattern.",
  "Feedback Bass Digital",
  ({ module: m, wire, env }: any) => {
    const slow = m("osc", { Wave: 3, Tune: -24, Fine: 0 }, { Pitch: key });
    const edge = m("cmp", { Threshold: 0.1 }, { In: slow + ".Out" });
    const reg = m(
      "turing",
      { Length: 5, Change: 0.33, Seed: 602, Range: 0.75 },
      { Clock: edge + ".Gate" }
    );
    const flip = m("map", { Scale: -0.78 }, { In: reg + ".CV" });
    wire(flip + ".Out", slow + ".FM");
    const high = m("osc", { Wave: 2, Tune: 7 }, { Pitch: key, FM: reg + ".CV" });
    const sum = m("mix", { A: 0.52, B: 0.38, C: 0 }, { A: slow + ".Out", B: high + ".Out" });
    const filter = m(
      "filter",
      { Cutoff: 857, Amount: 0.54, Res: 0.66, Drive: 0.48 },
      { In: sum + ".Out", CV: reg + ".CV" }
    );
    return sustain(m, env, filter + ".Out", 0.62);
  }
);

study(
  "Struck & plucked",
  "Gates · Falling Marble",
  "One trigger starts an accelerating bounce. The first function shrinks each strike and shortens the interval. Increase Fall on the first function.",
  "Physical Percussion Clocked",
  ({ module: m, map }: any) => {
    const gravity = m("slope", { Rise: 1, Fall: 2150, Bend: 0.44 }, { Trig: attack });
    const tick = m("slope", { Rise: 3, Fall: 39, Cycle: 1 }, { Trig: attack });
    map(gravity + ".Out", tick + ".Fall", 0.26);
    const drum = m(
      "membrane",
      { Position: 0.3, Decay: 0.55, Rim: 0.63 },
      { Pitch: key, Strike: tick + ".EOR", Velocity: gravity + ".Out" }
    );
    return m("vca", { Level: 1 }, { In: drum + ".Out", CV: gravity + ".Out" }) + ".Out";
  },
  { meta: "Strike once" }
);

study(
  "Rhythm & logic",
  "Berlin · Ratchet Railway",
  "A seven-step row clocks a five-stage timbre sequence. Ratchets strike a resonator while the row voltage bends the delay head. Change the third step’s ratchet count.",
  "Sequenced Clocked Polymeter",
  ({ module: m, map }: any) => {
    const row = sequence(
      m,
      [0, 7, 12, 15, 3, 10, 7],
      {},
      {
        rate: "1/8",
        ratchet: lane([1, 1, 3, 1, 2, 1, 1]),
        a: lane([0, 0.25, -0.5, 0.5, -0.3, 0, 0.2]),
      }
    );
    const cv = m(
      "cvseq",
      { Smooth: 19 },
      { Clock: row + ".Trigger" },
      { length: 5, cv: [0.7, -0.6, 0.22, -0.38, 0.05, ...Array(59).fill(0)] }
    );
    const ring = m(
      "resonator",
      { Ring: 0.65, Damp: 0.43, Mix: 1 },
      { Pitch: row + ".Pitch", Strike: row + ".Trigger" }
    );
    map(cv + ".Out", ring + ".Shape", 0.37);
    const tape = m(
      "delay",
      { Time: 355, Feedback: 0.48, Mix: 0.43, Type: 1 },
      { In: ring + ".Out" }
    );
    map(row + ".A", tape + ".Time", 0.012);
    return tape + ".Out";
  }
);

study(
  "Rhythm & logic",
  "Reich · Split Canon",
  "Two copies of one line run against 3 and 4 clock divisions. Change either divider ratio and listen for their reunion in stereo.",
  "Sequenced Physical Polymeter",
  ({ module: m }: any) => {
    const clock = m("divider", {}, {}, { rate: "1/32" });
    const melody = [0, 7, 12, 14, 7, 3, 10, 5, 7, 14, 12, 3];
    function side(output: any, tune: any, pick: any) {
      const line = sequence(m, melody, { Clock: clock + "." + output }, { mode: "Gated" });
      return (
        m(
          "string",
          { Tune: tune, Decay: 1.3, Brightness: 0.87, Pluck: pick },
          { Pitch: line + ".Pitch", Strike: line + ".Trigger", Velocity: velocity }
        ) + ".Out"
      );
    }
    const L = side("P5", 0, 0.16),
      R = side("P6", 12, 0.28);
    return m("stereo", {}, { L, R }) + ".Pair";
  }
);

study(
  "Rhythm & logic",
  "Switchyard · Four Floors",
  "A sequential switch splices four live sources. A three-step control row varies decay. Move Fade from cuts to crossfades.",
  "Sequenced Digital Clocked",
  ({ module: m, map }: any) => {
    const row = sequence(m, [0, 0, 12, 7, 10, 3, 7, 15], {}, { rate: "1/16" });
    const Pitch = row + ".Pitch";
    const a = m("vector", { X: 0.31, Y: 0.23 }, { Pitch });
    const b = m("formant", { Vowel: 0.35 }, { Pitch });
    const c = m("complex", { Ratio: 3.5, Index: 1.31 }, { Pitch });
    const d = m("osc", { Wave: 3, Tune: -12 }, { Pitch });
    const scan = m(
      "seqswitch",
      { Fade: 29 },
      { In1: a + ".Out", In2: b + ".Out", In3: c + ".Out", In4: d + ".Out" },
      { rate: "1/8.", direction: "Pendulum" }
    );
    const tri = m(
      "cvseq",
      { Smooth: 5 },
      { Clock: row + ".Trigger" },
      { length: 3, cv: [0.62, -0.25, -0.55, ...Array(61).fill(0)] }
    );
    const pluck = m("slope", { Rise: 2, Fall: 126, Bend: -0.4 }, { Trig: row + ".Trigger" });
    map(tri + ".Out", pluck + ".Fall", 0.1);
    return m("vca", { Level: 0.82 }, { In: scan + ".Out", CV: pluck + ".Out" }) + ".Out";
  }
);

study(
  "Struck & plucked",
  "Rings · Sympathetic Bridge",
  "One pick drives a string. Its bridge excites a second string a fifth above the key. Raise the second string’s Drive to bring out the sympathetic voice.",
  "Physical Plucks Stereo",
  ({ module: m, map }: any) => {
    const pick = m(
      "exciter",
      { Type: 1, Duration: 12, Pressure: 0.92 },
      { Strike: attack, Velocity: velocity }
    );
    const first = m(
      "string",
      { Drive: 3.1, Brightness: 0.85, Decay: 3.6 },
      { Pitch: key, In: pick + ".Out" }
    );
    const fifth = m(
      "string",
      { Tune: 7, Drive: 2.3, Pluck: 0.41, Decay: 2.71 },
      { Pitch: key, In: first + ".Bridge" }
    );
    const chamber = m(
      "cavity",
      { Geometry: 3, Tune: -12, Drive: 4, Decay: 1.1 },
      { Pitch: key, In: first + ".Out" }
    );
    map(first + ".Energy", fifth + ".Brightness", 0.35);
    const L = m(
      "mix",
      { A: 0.73, B: 0.37, C: 0.18 },
      { A: first + ".Out", B: chamber + ".Out", C: fifth + ".Out" }
    );
    const R = m(
      "mix",
      { A: 0.81, B: 0.34, C: 0.25 },
      { A: fifth + ".Out", B: first + ".Out", C: chamber + ".Out" }
    );
    return m("stereo", {}, { L: L + ".Out", R: R + ".Out" }) + ".Pair";
  },
  { style: "Plucks", meta: "Strike notes", voices: 4 }
);

study(
  "Feedback",
  "Serge · Paper Bow",
  "Close the feedback loop from bridge to bow through a one-sample delay. A slow function varies friction. Adjust Pressure until the string speaks.",
  "Feedback Physical Evolving",
  ({ module: m, wire, map, lfo }: any) => {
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
);

study(
  "Rhythm & logic",
  "On the Run · Departure",
  "An eight-step EMS-style line. The same row chops noise into offbeat footsteps. A slow LFO moves the filter as the rhythm runs.",
  "Sequenced Classic Noise Lead",
  ({ module: m, env, map }: any) => {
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
);

study(
  "Timbre & pitch",
  "Spectral Loom",
  "A silent vowel oscillator feeds a spectrum analyzer. Two bins animate different partials of the audible organ. Sweep Vowel or move either Bin.",
  "Evolving Keys Spectral Pads",
  ({ module: m, map, env, lfo }: any) => {
    const throat = m("formant", { Vowel: 0.45, Width: 0.6, Brightness: 0.82 }, { Pitch: key });
    map(lfo(0.29), throat + ".Vowel", 0.44);
    const frame = m("buffer", {}, { In: throat + ".Out" });
    const fft = m("spectrum", {}, { Frame: frame + ".Frame" });
    function band(Bin: any) {
      const b = m("band", { Bin }, { Bins: fft + ".Bins" });
      const gain = m("map", { Scale: 4 }, { In: b + ".Level" });
      return m("slew", { Rise: 26, Fall: 162 }, { In: gain + ".Out" }) + ".Out";
    }
    const a = m(
      "additive",
      { Partials: 24, Tilt: -0.07, Even: 0.05 },
      { Pitch: key, Even: band(2), Scan: band(5) }
    );
    const v = m("vca", { Level: 0.91 }, { In: a + ".Out", CV: env([126, 530, 0.82, 780], gate) });
    const sum = m("voicesum", {}, { In: v + ".Out" });
    return m("reverb", { Decay: 5, Mix: 0.31 }, { In: sum + ".Out" }) + ".Out";
  },
  { voices: 4, style: "Pads", meta: "Play chords" }
);

study(
  "Timbre & pitch",
  "Subharmonic · Stairwell",
  "The bass waveform clocks a divider at audio rate. Two divisions reset separate functions that FM the carrier and open a folded sub voice. Try the first two negative ratios.",
  "Bass Clocked FM",
  ({ module: m, env }: any) => {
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
);

study(
  "Timbre & pitch",
  "Chord Organ · Undertow",
  "A shared chord collector feeds a seven-step arpeggio. Each allocated voice has a different terrain radius. The average envelope steers one shared phaser.",
  "Keys Evolving Polyphonic Pads",
  ({ module: m, map, env, lfo }: any) => {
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
);

// Retained sequencers. Keep names and groups stable for local favorites.
const echo = ["syncdelay", 0.23, { Feedback: 0.35, Cross: 0.68, Type: 1 }];
study(
  "Sequenced",
  "Silver Trace",
  "TB-303 style. Accents open the ladder while slides connect successive pitches.",
  "Classic Acid Bass",
  ({ module: m, env, map }: any) => {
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
);

study(
  "Sequenced",
  "White Horizon",
  "Trance. Hold a chord for two octaves of detuned saws with overlapping releases.",
  "Trance Wide",
  ({ module: m, env, map }: any) => {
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
);

study(
  "Sequenced",
  "Compass Rose",
  "Cartesian. Independent clocks scan a four-by-four grid. Each cell stores pitch and filter position.",
  "Generative Digital",
  ({ module: m, env, map }: any) => {
    const pitch = Array(64).fill(0),
      a = pitch.slice();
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
);
