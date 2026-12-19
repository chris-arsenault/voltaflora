import {
  attack,
  key,
  lane,
  makeStudy,
  type RackStudySpec,
  sequence,
  sustain,
  velocity,
} from "./rackStudiesTypes";

export const rackStudiesA: RackStudySpec[] = [
  makeStudy(
    "Feedback",
    "Krell · First Contact",
    "Todd Barton / Krell. Each completed contour samples chaos for its next duration and pitch. Try Orbit for a different trajectory.",
    "Generative West-Coast Lead",
    ({ module: m, map, env }) => {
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
  ),
  makeStudy(
    "Struck & plucked",
    "Buchla · Wooden Satellite",
    "West Coast bongo. A short function opens FM, a longer one closes both filter and level. Velocity changes the strike.",
    "Plucks West-Coast FM Percussion",
    ({ module: m, map }) => {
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
  ),
  makeStudy(
    "Rhythm & logic",
    "Turing · Two Birds",
    "Music Thing style. A clocked register picks the scale degree and biases a coin toss between string and bell. Set Change to zero to lock the loop.",
    "Generative Plucks Clocked",
    ({ module: m, env, map }) => {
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
  ),
  makeStudy(
    "Feedback",
    "Benjolin · Broken Compass",
    "Benjolin-inspired. One oscillator clocks a shift register that pulls both oscillators in opposite directions. Sweep Change to break the pattern.",
    "Feedback Bass Digital",
    ({ module: m, wire, env }) => {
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
  ),
  makeStudy(
    "Struck & plucked",
    "Gates · Falling Marble",
    "One trigger starts an accelerating bounce. The first function shrinks each strike and shortens the interval. Increase Fall on the first function.",
    "Physical Percussion Clocked",
    ({ module: m, map }) => {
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
  ),
  makeStudy(
    "Rhythm & logic",
    "Berlin · Ratchet Railway",
    "A seven-step row clocks a five-stage timbre sequence. Ratchets strike a resonator while the row voltage bends the delay head. Change the third step’s ratchet count.",
    "Sequenced Clocked Polymeter",
    ({ module: m, map }) => {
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
  ),
  makeStudy(
    "Rhythm & logic",
    "Reich · Split Canon",
    "Two copies of one line run against 3 and 4 clock divisions. Change either divider ratio and listen for their reunion in stereo.",
    "Sequenced Physical Polymeter",
    ({ module: m }) => {
      const clock = m("divider", {}, {}, { rate: "1/32" });
      const melody = [0, 7, 12, 14, 7, 3, 10, 5, 7, 14, 12, 3];
      const side = (output: string, tune: number, pick: number) => {
        const line = sequence(m, melody, { Clock: clock + "." + output }, { mode: "Gated" });
        return (
          m(
            "string",
            { Tune: tune, Decay: 1.3, Brightness: 0.87, Pluck: pick },
            { Pitch: line + ".Pitch", Strike: line + ".Trigger", Velocity: velocity }
          ) + ".Out"
        );
      };
      return m("stereo", {}, { L: side("P5", 0, 0.16), R: side("P6", 12, 0.28) }) + ".Pair";
    }
  ),
  makeStudy(
    "Rhythm & logic",
    "Switchyard · Four Floors",
    "A sequential switch splices four live sources. A three-step control row varies decay. Move Fade from cuts to crossfades.",
    "Sequenced Digital Clocked",
    ({ module: m, map }) => {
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
  ),
  makeStudy(
    "Struck & plucked",
    "Rings · Sympathetic Bridge",
    "One pick drives a string. Its bridge excites a second string a fifth above the key. Raise the second string’s Drive to bring out the sympathetic voice.",
    "Physical Plucks Stereo",
    ({ module: m, map }) => {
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
  ),
];
