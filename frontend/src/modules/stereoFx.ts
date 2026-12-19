import type { KernelContext } from "../engine/model";
import { filterParams, filterPlot, stereoFilter, delayParams, delayHead } from "./tone";
import { clamp } from "../engine/values";

const tau = 2 * Math.PI;
const mix = (v: any) => [0, 1, v, "%"];
const rate = (v: any) => [0.03, 8, v, "Hz", 0, "log"];
const feedback = (v: any) => [0, 0.94, v, "%"];
export const divisions = [32, 16, 8, 4, 2, 1].flatMap((d) => [
  { label: "1/" + d + "T", beats: 8 / (3 * d) },
  { label: "1/" + d, beats: 4 / d },
  { label: "1/" + d + ".", beats: 6 / d },
]);
export const secondsFor = (index: number, bpm: number) => (divisions[index].beats * 60) / bpm;
const division = (label: string) => [
  0,
  divisions.length - 1,
  divisions.findIndex((d) => d.label === label),
  "division",
  1,
];
const buffer = (sr: number, seconds: any) => new Float32Array(Math.ceil(sr * seconds) + 2);
function read(line: Float32Array, pos: number, lag: number) {
  let x = pos - lag;
  if (x < 0) x += line.length;
  const i = Math.floor(x),
    j = i + 1 === line.length ? 0 : i + 1;
  return line[i] + (line[j] - line[i]) * (x - i);
}

// A single stereo operation per graph instance. Wet processing continues at
// zero mix so a later automation move can reveal the accumulated tail.
function effect(
  name: string,
  color: string,
  description: string,
  params: any,
  build: any,
  render: any,
  tailGap: any
) {
  return {
    name,
    color,
    description,
    params,
    render,
    tailGap,
    inputs: { In: ["audio", "stereo"] },
    outputs: { Out: "stereo" },
    prepare({ s, r, o, p, sr, host, n }: KernelContext) {
      const stereo = r.In.contract?.domain === "stereo",
        input = r.In,
        out = o.Out;
      const wet = { l: 0, r: 0 };
      const process = build(s, p, sr, host, wet, n);
      return () => {
        const l = stereo ? (input.l ?? 0) : input.v,
          r = stereo ? (input.r ?? 0) : input.v;
        process(l, r);
        out.l = l + (wet.l - l) * p.Mix;
        out.r = r + (wet.r - r) * p.Mix;
        out.v = (out.l + out.r) * 0.5;
      };
    },
  };
}

// Orthogonal eight-line feedback delay network. The reflection preserves
// energy before damping. Each line has its own gain for the requested RT60.
function reverb(s: any, p: any, sr: number, host: any, out: any) {
  const lines = (s.lines ??= [0.0297, 0.0329, 0.0371, 0.0411, 0.0437, 0.0479, 0.0531, 0.0593].map(
    (t) => ({
      data: new Float32Array(Math.round(t * sr) | 1),
      at: 0,
      low: 0,
      gain: 0,
    })
  ));
  const l = (s.preL ??= buffer(sr, 0.15)),
    r = (s.preR ??= buffer(sr, 0.15));
  const diffusion = (s.diffusion ??= [0.0047, 0.0071, 0.0097, 0.0121].map((t) => ({
    data: new Float32Array(Math.round(t * sr)),
    at: 0,
  })));
  let decay: any, damp: any, alpha: any;
  s.pre ??= (p.Pre * sr) / 1000;
  return (left: any, right: any) => {
    if (decay !== p.Decay) {
      decay = p.Decay;
      for (const d of lines) d.gain = 10 ** ((-3 * d.data.length) / (sr * decay));
    }
    if (damp !== p.Damp) {
      damp = p.Damp;
      alpha = 1 - Math.exp((-tau * 16000 * 0.035 ** damp) / sr);
    }
    l[s.a] = left;
    r[s.a] = right;
    s.pre += 0.002 * ((p.Pre * sr) / 1000 - s.pre);
    let a = read(l, s.a, s.pre),
      b = read(r, s.a, s.pre);
    if (++s.a === l.length) s.a = 0;
    for (let i = 0; i < 4; i++) {
      const d = diffusion[i],
        x = i & 1 ? b : a,
        y = d.data[d.at] - 0.62 * x;
      d.data[d.at] = x + 0.62 * y;
      if (++d.at === d.data.length) d.at = 0;
      if (i & 1) b = y;
      else a = y;
    }
    let total = 0,
      wl = 0,
      wr = 0;
    for (let i = 0; i < 8; i++) {
      const d = lines[i],
        v = d.data[d.at];
      d.low += alpha * (v - d.low);
      total += d.low;
      wl += i & 2 ? v : -v;
      wr += i & 4 ? v : -v;
    }
    for (let i = 0; i < 8; i++) {
      const d = lines[i];
      d.data[d.at] = (i & 1 ? b : a) * 0.5 + d.gain * (d.low - 0.25 * total);
      if (++d.at === d.data.length) d.at = 0;
    }
    const mid = (wl + wr) * 0.25,
      side = (wl - wr) * 0.25 * p.Width;
    out.l = mid + side;
    out.r = mid - side;
  };
}

function chorus(s: any, p: any, sr: number, host: any, out: any) {
  const l = (s.left ??= buffer(sr, 0.05)),
    r = (s.right ??= buffer(sr, 0.05));
  function voices(line: Float32Array, phase: number) {
    return (
      0.5 *
      (read(line, s.a, sr * (0.014 + 0.009 * p.Depth * Math.sin(phase))) +
        read(line, s.a, sr * (0.021 + 0.008 * p.Depth * Math.sin(1.5 * phase + 1.8))))
    );
  }
  return (left: any, right: any) => {
    out.l = voices(l, s.b);
    out.r = voices(r, s.b + p.Width * 2.2);
    l[s.a] = left + out.l * p.Feedback;
    r[s.a] = right + out.r * p.Feedback;
    s.a = (s.a + 1) % l.length;
    s.b = (s.b + (tau * p.Rate) / sr) % (2 * tau);
  };
}

function phaser(s: any, p: any, sr: number, host: any, out: any) {
  const l = (s.left ??= new Float64Array(6)),
    r = (s.right ??= new Float64Array(6));
  function cascade(stages: any, x: number, phase: number) {
    const freq = Math.min(sr * 0.43, p.Center * 2 ** (2.8 * p.Depth * Math.sin(phase)));
    const t = Math.tan((Math.PI * freq) / sr),
      k = (t - 1) / (t + 1);
    for (let i = 0; i < 6; i++) {
      const y = k * x + stages[i];
      stages[i] = x - k * y;
      x = y;
    }
    return x;
  }
  return (left: any, right: any) => {
    s.b = cascade(l, left + p.Feedback * Math.tanh(s.b), s.a);
    s.c = cascade(r, right + p.Feedback * Math.tanh(s.c), s.a + Math.PI * 0.5);
    out.l = s.b;
    out.r = s.c;
    s.a = (s.a + (tau * p.Rate) / sr) % tau;
  };
}

// Crossfade read heads on a tempo or division change. The write heads keep
// moving, so changing sync does not clear the delay or bend the echo pitch.
function syncDelay(s: any, p: any, sr: number, host: any, out: any) {
  const length = secondsFor(divisions.length - 1, 35);
  const fadeStep = 1 / (0.018 * sr);
  function head(key: string) {
    const h = (s[key] ??= { line: buffer(sr, length), fade: 1 });
    const hLine: Float32Array = h.line;
    const color = delayHead(h, p, sr, key === "Left" ? 0 : 0.17);
    let lastDiv = Number.NaN,
      lastBpm = Number.NaN,
      targetLag = 0;
    return () => {
      const div = p[key],
        bpm = host.g.bpm;
      if (div !== lastDiv || bpm !== lastBpm) {
        lastDiv = div;
        lastBpm = bpm;
        targetLag = sr * secondsFor(div, bpm);
      }
      h.lag ??= targetLag;
      if (h.lag !== targetLag && h.fade >= 1) {
        h.prev = h.lag;
        h.lag = targetLag;
        h.fade = 0;
      }
      const curLag = h.lag;
      const sample = read(hLine, s.a, curLag + color.drift(curLag));
      if (h.fade >= 1) return color.color(sample, curLag);
      const old = read(hLine, s.a, h.prev);
      h.fade = Math.min(1, h.fade + fadeStep);
      return color.color(old + (sample - old) * h.fade, curLag);
    };
  }
  const left = head("Left"),
    right = head("Right"),
    leftLine: Float32Array = s.Left.line,
    rightLine: Float32Array = s.Right.line,
    lineLen = leftLine.length;
  return (l: any, r: any) => {
    const a = left(),
      b = right(),
      cross = (b - a) * p.Cross,
      fb = p.Feedback,
      pos = s.a;
    leftLine[pos] = l + (a + cross) * fb;
    rightLine[pos] = r + (b - cross) * fb;
    s.a = pos + 1 === lineLen ? 0 : pos + 1;
    out.l = a;
    out.r = b;
  };
}

const cyan = "#78dcf0",
  pink = "#ffaccc";
function decayPlot({ p, c, w, h }: any) {
  for (let i = 0; i < 100; i++) {
    const x = i / 100,
      level = Math.exp((-6 * x) / p.Decay) * (0.45 + 0.5 * Math.sin(i * 73) ** 2);
    c.fillStyle = i % 2 ? pink : cyan;
    c.fillRect(
      w * (p.Pre / 900 + 0.8 * x),
      h * (0.5 - (i % 2 ? level * 0.42 : 0)),
      1.7,
      h * 0.42 * level
    );
  }
}
function chorusPlot({ p, line, live, dot, w, h }: any) {
  // Both delay taps repeat together after two cycles of the slower tap.
  for (let j = 0; j < 2; j++)
    for (let side = 0; side < 2; side++) {
      const col = side ? pink : cyan,
        phase = live?.phase ?? 0;
      const offset = side * p.Width * 2.2;
      const y = (u: any) =>
        (j ? 0.72 : 0.28) + 0.16 * p.Depth * Math.sin(j ? 1.5 * (u + offset) + 1.8 : u + offset);
      line((x: number) => y(x * 2 * tau), col, 1.3);
      if (live) dot((w * phase) / (2 * tau), h * y(phase), 2.8, col);
    }
}
function phasePlot({ p, line, live }: any) {
  for (let i = 0; i < 2; i++) {
    const center =
      p.Center * 2 ** (2.8 * p.Depth * Math.sin((live?.phase ?? 0) + i * Math.PI * 0.5));
    line(
      (x: number) => 0.16 + 0.65 * Math.abs(Math.sin(6 * Math.atan((30 * 600 ** x) / center))) ** 4,
      i ? pink : cyan
    );
  }
}
function delayPlot({ p, c, w, h, bpm }: any) {
  c.font = "11px monospace";
  for (const [key, y, col] of [
    ["Left", 0.33, cyan],
    ["Right", 0.79, pink],
  ] as const) {
    const d = divisions[p[key]];
    c.fillStyle = col;
    c.fillText(
      (key === "Left" ? "L " : "R ") +
        d.label +
        "  " +
        Math.round(secondsFor(p[key], bpm) * 1000) +
        " ms",
      9,
      h * y - 3
    );
    const span = Math.max(divisions[p.Left].beats, divisions[p.Right].beats) * 3.5;
    for (let i = 1; i * d.beats < span && i <= 32; i++) {
      const height = h * 0.3 * p.Feedback ** (i - 1);
      c.fillRect(115 + ((w - 118) * i * d.beats) / span, h * y - height, 3, height);
    }
  }
}
export const stereoFx: Record<string, any> = {
  stereofilter: effect(
    "Stereo filter",
    "#c3a1ff",
    "Independent filters for left and right. Choose low, band, high, notch, peak or ladder. Drive and Bias shape saturation.",
    { ...filterParams, Mix: mix(1) },
    stereoFilter,
    filterPlot,
    0.01
  ),
  reverb: effect(
    "Reverb",
    "#87dec4",
    "Stereo diffusion and eight feedback lines. Pre sets pre-delay, Decay sets the tail in seconds.",
    {
      Pre: [0, 150, 18, "ms"],
      Decay: [0.25, 16, 2.8, "s", 0, "log"],
      Damp: mix(0.42),
      Width: mix(0.94),
      Mix: mix(0.28),
    },
    reverb,
    decayPlot,
    0.25
  ),
  chorus: effect(
    "Chorus",
    cyan,
    "Two fractional delay voices per side. Width offsets the left and right modulation.",
    {
      Rate: rate(0.65),
      Depth: mix(0.46),
      Width: mix(0.78),
      Feedback: feedback(0.1),
      Mix: mix(0.45),
    },
    chorus,
    chorusPlot,
    0.05
  ),
  phaser: effect(
    "Phaser",
    pink,
    "Six swept all-pass stages per side. Blend with the dry signal for moving notches.",
    {
      Rate: rate(0.34),
      Center: [100, 3200, 720, "Hz", 0, "log"],
      Depth: mix(0.72),
      Feedback: feedback(0.35),
      Mix: mix(0.5),
    },
    phaser,
    phasePlot,
    0.04
  ),
  syncdelay: effect(
    "Sync delay",
    "#bea6ff",
    "Independent stereo divisions. Dot = dotted, T = triplet. Cross feeds the opposite side. Select Clean, Tape or BBD. Raise Age for more wobble or darker bucket-brigade repeats.",
    {
      Left: division("1/8."),
      Right: division("1/4"),
      Feedback: feedback(0.4),
      Cross: mix(0.7),
      Mix: mix(0.32),
      ...delayParams,
    },
    syncDelay,
    delayPlot,
    secondsFor(divisions.length - 1, 35) + 0.025
  ),
};
