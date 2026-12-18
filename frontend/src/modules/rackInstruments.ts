import type { KernelContext } from "../engine/model";
import { clamp } from "../engine/values";

const gate = ["gate", "trigger"],
  unit = (v: any) => [0, 1, v, "%"],
  ms = (v: any) => [0.5, 8000, v, "ms", 0, "log"];
const seed = [1, 65535, 137, "", 1];
const tau = Math.PI * 2;
function random(s: any) {
  let x = s.random;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  s.random = x >>> 0;
  return s.random / 4294967296;
}
function reset(s: any, value: any) {
  s.random = Math.imul(value, 2654435761) >>> 0 || 1;
}
function shape(x: number, bend: number) {
  if (bend === 0) return 1 - (1 - x);
  return bend > 0 ? x ** (1 + 3 * bend) : 1 - (1 - x) ** (1 - 3 * bend);
}
function slope({ o, r, p, s, sr, host }: KernelContext) {
  s.level ??= 0;
  s.stage ??= 0;
  const step = 1000 / sr,
    short = Math.max(1, Math.round(0.001 * sr));
  return () => {
    const rise = r.Trig.v > 0;
    if ((rise && !s.z) || (p.Cycle && !s.stage)) {
      s.stage = 1;
      s.start = s.level;
      s.progress = 0;
      s.began = host?.familyClock ?? 0;
    }
    s.z = rise;
    if (s.stage) {
      const up = s.stage === 1;
      s.progress = Math.min(1, s.progress + step / (up ? p.Rise : p.Fall));
      const q = shape(s.progress, p.Bend);
      s.level = up ? s.start + (1 - s.start) * q : 1 - q;
      if (s.progress >= 1) {
        if (up) s.eor = short;
        else s.eoc = short;
        s.progress = 0;
        s.stage = up ? 2 : 0;
      }
    } else {
      const diff = clamp(r.In.v, -1, 1) - s.level;
      if (diff !== 0) {
        const rate = step / (diff > 0 ? p.Rise : p.Fall);
        s.level +=
          Math.sign(diff) *
          Math.min(Math.abs(diff), rate * Math.max(0.03, 1 + p.Bend * (1 - 2 * Math.abs(diff))));
      }
    }
    o.Out.v = s.level;
    o.Inv.v = -s.level;
    o.EOR.v = +(s.eor > 0);
    o.EOC.v = +(s.eoc > 0);
    if (s.eor > 0) s.eor--;
    if (s.eoc > 0) s.eoc--;
  };
}
function turing({ o, r, p, s, sr }: KernelContext) {
  const external = !!r.Clock.contract;
  return () => {
    const clear = r.Reset.v > 0;
    if (s.seed !== p.Seed || (clear && !s.clear)) {
      reset(s, (s.seed = p.Seed));
      s.bits = (random(s) * 65536) | 0 || 1;
      s.a = 0;
      s.z = false;
    }
    s.clear = clear;
    s.a = (s.a + p.Rate / sr) % 1;
    const clock = external ? r.Clock.v > 0 : s.a < 0.5;
    const mask = (1 << p.Length) - 1;
    if (clock && !s.z) {
      const old = (s.bits >>> (p.Length - 1)) & 1;
      const bit = old ^ +(random(s) < p.Change);
      s.bits = ((s.bits << 1) | bit) & 65535;
      s.pulse = Math.max(1, Math.round(sr * 0.001));
    }
    s.z = clock;
    const n = Math.min(8, p.Length),
      value = (s.bits & ((1 << n) - 1)) / ((1 << n) - 1);
    o.CV.v = (2 * value - 1) * p.Range;
    o.Gate.v = +(clock && !!(s.bits & 1));
    o.Step.v = +(s.pulse > 0);
    if (s.pulse > 0) s.pulse--;
    o.Word.v = s.bits & mask & 31;
  };
}
function bernoulli({ o, r, p, s }: KernelContext) {
  return () => {
    if (s.seed !== p.Seed) {
      reset(s, (s.seed = p.Seed));
      s.choice = false;
      s.probability = null;
    }
    const on = r.In.v > 0;
    s.chance = clamp(p.Chance + r.CV.v);
    if (on && !s.z) {
      s.probability = clamp(p.Chance + r.CV.v);
      const a = random(s) < s.probability;
      s.choice = p.Toggle ? (a ? !s.choice : s.choice) : a;
    }
    s.z = on;
    o.A.v = +(on && s.choice);
    o.B.v = +(on && !s.choice);
  };
}
const ratios = [1, 2.756, 5.404, 8.933];
function resonator({ o, r, p, s, sr, host }: KernelContext) {
  // Four damped rotations. Pole magnitude fixes decay independently of pitch.
  const re = (s.re ??= new Float64Array(4)),
    im = (s.im ??= new Float64Array(4));
  const a = new Float64Array(4),
    b = new Float64Array(4);
  let pitch: any, shape: any, ring: any, damp: any;
  s.random ??= 0x63b6157;
  return () => {
    const note = clamp(r.Pitch.v + p.Tune, 0, 127);
    if (note !== pitch || p.Shape !== shape || p.Ring !== ring || p.Damp !== damp) {
      pitch = note;
      shape = p.Shape;
      ring = p.Ring;
      damp = p.Damp;
      const f = 440 * 2 ** ((pitch - 69) / 12);
      for (let j = 0; j < 4; j++) {
        const angle = tau * Math.min(0.465, (f * (1 + j + shape * (ratios[j] - 1 - j))) / sr);
        const radius = Math.exp((-Math.log(1000) * (1 + damp * j * j)) / (sr * ring));
        a[j] = radius * Math.cos(angle);
        b[j] = radius * Math.sin(angle);
      }
    }
    const hit = r.Strike.v > 0;
    if (hit && (!s.z || (host.attack && r.Strike === host.signals["note.Trigger"]))) s.burst = 1;
    s.z = hit;
    const input = r.In.v;
    const excite = input * 0.026 + (s.burst > 1e-4 ? (random(s) * 2 - 1) * s.burst * 0.3 : 0);
    if (s.burst > 1e-4) s.burst *= 1 - 500 / sr;
    let wet = 0;
    for (let j = 0; j < 4; j++) {
      const x = re[j],
        y = im[j];
      re[j] = a[j] * x - b[j] * y + excite;
      im[j] = b[j] * x + a[j] * y;
      wet += im[j] / (1 + j * 0.6);
    }
    o.Out.v = input + (Math.tanh(wet * 0.68) - input) * p.Mix;
  };
}
function blocks({ c, w, h, live, p }: any) {
  const bits = live?.bits ?? 0,
    step = (w - 16) / p.Length;
  for (let j = 0; j < p.Length; j++) {
    const on = bits & (1 << (p.Length - 1 - j));
    c.globalAlpha = on ? 0.9 : 0.14;
    c.fillRect(8 + step * j, h * 0.16, Math.max(2, step - 3), h * 0.39);
  }
  c.globalAlpha = 1;
  if (live?.ports.Step.flash) {
    c.fillStyle = "white";
    c.fillRect(w - step - 8, h * 0.59, step - 3, 2);
  }
  c.font = "11px monospace";
  c.fillStyle = "#ffdc81";
  c.fillText(
    p.Length +
      " steps   " +
      (p.Change === 0
        ? "LOCKED"
        : p.Change === 1
          ? "INVERT"
          : Math.round(p.Change * 100) + "% flip"),
    9,
    h * 0.85
  );
}
function toss({ c, w, h, p, live, dot }: any) {
  const width = w - 20,
    prob = live?.probability ?? p.Chance;
  c.fillStyle = "#ffbf87";
  c.fillRect(10, h * 0.32, width * prob, h * 0.15);
  c.fillStyle = "#89d4f3";
  c.fillRect(10 + width * prob, h * 0.32, width * (1 - prob), h * 0.15);
  c.font = "bold 11px monospace";
  for (const [i, key] of ["A", "B"].entries()) {
    const x = i ? w - 76 : 10,
      cell = live?.ports[key];
    c.fillStyle = cell?.flash || cell?.value ? "white" : i ? "#89d4f3" : "#ffbf87";
    c.fillText(
      (p.Toggle ? (i ? "Stay" : "Flip") : key) +
        " " +
        Math.round(100 * (i ? 1 - prob : prob)) +
        "%",
      x,
      h * 0.77
    );
  }
  if (live?.choice != null) {
    const side = live.choice ? "A" : "B";
    c.fillStyle = "white";
    c.fillText("Last " + side, 10, h * 0.21);
    if (live.ports[side].flash || live.ports[side].value)
      dot(w - 13, h * 0.16, 3, live.choice ? "#ffbf87" : "#89d4f3");
  }
}
function contour({ line, p, c, w, h, live, dot }: any) {
  const apex = p.Rise / (p.Rise + p.Fall);
  const voices = live?.voices || [],
    v = voices[0];
  const slew = v?.stage === "Slew",
    y = (x: number) => (slew ? 0.5 - 0.38 * x : 0.86 - 0.73 * x);
  if (!slew)
    line(
      (x: number) =>
        y(x <= apex ? shape(x / apex, p.Bend) : 1 - shape((x - apex) / (1 - apex), p.Bend)),
      "#8ce4b4",
      1.8,
      true
    );
  else {
    c.fillStyle = "#92dcb955";
    c.fillRect(0, h / 2, w, 1);
  }
  if (!v) return;
  const x = clamp(
    slew ? 0.5 : v.stage === "Rise" ? apex * v.progress : apex + (1 - apex) * v.progress
  );
  c.fillStyle = "#8ce4b4";
  c.font = "11px monospace";
  c.fillText(v.stage + "  " + v.level.toFixed(2), 8, h - 5);
  c.fillRect(0, h * y(v.level), w, 1);
  dot(w * x, h * y(v.level), 3, "white");
}
function modes({ p, c, h, w, live }: any) {
  for (let j = 0; j < 4; j++) {
    const x = w * (0.08 + (0.82 * (j + p.Shape * (ratios[j] - 1 - j))) / 8);
    const height = (h * 0.68) / (1 + p.Damp * j * 0.4);
    if (live) {
      const amplitude = clamp((Math.log10(1e-5 + live.energy[j]) + 4) / 4);
      c.fillStyle = "#e3adff36";
      c.fillRect(x - 5, h * 0.88 - height, 10, height);
      c.fillStyle = "#e3adff";
      c.fillRect(x - 3, h * (0.88 - 0.68 * amplitude), 6, h * 0.68 * amplitude);
      continue;
    }
    c.fillRect(x, h * 0.88 - height, 2, height);
    c.globalAlpha = 0.2;
    c.fillRect(x - 3, h * 0.88 - height, 8, height);
    c.globalAlpha = 1;
  }
  c.font = "11px monospace";
  c.fillText(p.Ring.toFixed(2) + " s", w - 58, 15);
}
export const rackInstruments = {
  slope: {
    name: "Function",
    color: "#8ce4b4",
    inputs: { Trig: gate, In: ["cv", "velocity", "gate", "trigger", "audio"] },
    outputs: { Out: "cv", Inv: "cv", EOR: "trigger", EOC: "trigger" },
    params: { Rise: ms(35), Fall: ms(375), Bend: [-1, 1, 0, ""], Cycle: [0, 1, 0, "switch", 1] },
    description:
      "Trigger a rise and fall, enable Cycle for an LFO, or slew In while idle. EOR and EOC pulse at the peak and end.",
    prepare: slope,
    render: contour,
  },
  turing: {
    name: "Shift register",
    color: "#ffdc81",
    inputs: { Clock: gate, Reset: gate },
    outputs: { CV: "cv", Gate: "gate", Step: "trigger", Word: "integer" },
    params: {
      Length: [2, 16, 8, "", 1],
      Change: unit(0.16),
      Rate: [0.05, 40, 4, "Hz", 0, "log"],
      Range: unit(0.65),
      Seed: seed,
    },
    description:
      "Loop a seeded bit pattern. Change sets the chance of flipping each returned bit. Zero locks it. External Clock overrides Rate. Feed CV into a quantizer.",
    prepare: turing,
    render: blocks,
  },
  bernoulli: {
    name: "Bernoulli gate",
    color: "#ffbc86",
    inputs: { In: gate, CV: ["cv", "velocity"] },
    outputs: { A: "gate", B: "gate" },
    params: { Chance: unit(0.5), Toggle: [0, 1, 0, "switch", 1], Seed: seed },
    description:
      "Route each incoming gate to A or B. Chance plus CV sets the probability of A. Toggle mode uses that probability to switch sides.",
    prepare: bernoulli,
    render: toss,
  },
  resonator: {
    name: "Modal Resonator",
    color: "#e3adff",
    pitched: true,
    defaults: { Pitch: 48 },
    inputs: { In: ["audio"], Pitch: ["pitch"], Strike: gate },
    outputs: { Out: "audio" },
    params: {
      Tune: [-24, 24, 0, "st"],
      Shape: unit(0.33),
      Ring: [0.045, 9, 1.45, "s", 0, "log"],
      Damp: unit(0.32),
      Mix: unit(0.72),
    },
    description:
      "Drive four tuned modes with audio or a Strike pulse. Shape stretches harmonics toward bell-like ratios. Ring sets decay to −60 dB.",
    prepare: resonator,
    render: modes,
  },
};
