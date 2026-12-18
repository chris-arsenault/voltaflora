import type { KernelContext } from "../engine/model";
// Extension contract. Packs are trusted ES modules imported at build time.
// Each entry supplies typed sockets, normalized control ranges and a DSP
// factory. Optional render() draws the panel. The generic editor handles params.
import { clamp } from "../engine/values";
const cv = ["cv"],
  audio = ["audio"],
  gate = ["trigger", "gate"];
const add = (
  name: string,
  description: string,
  inputs: any,
  outputs: any,
  params: any,
  prepare: any
) => ({ name, description, inputs, outputs, params, prepare, color: "#9ad9e4" });
import { sequencing } from "../sequencing/sequencing";
export const extensions: Record<string, any> = {
  ...sequencing,
  unitdelay: add(
    "Unit Delay",
    "One sample of memory. Place this on a feedback cable to choose the exact delay boundary.",
    { In: ["audio", "cv"] },
    { Out: "audio" },
    {},
    ({ host, o, r, s, n }: KernelContext) => {
      const capture = () => {
        s.a = r.In.v;
      };
      capture.poly = host.poly?.has(n.id);
      host.commits.push(capture);
      return () => {
        o.Out.v = s.a;
      };
    }
  ),
  busin: add(
    "Bus Input",
    "Insert, return or master audio. Out is the mono mix.",
    {},
    { Out: "audio", L: "audio", R: "audio", Pair: "stereo" },
    {},
    ({ host, o }: any) =>
      () => {
        const a = (o.L.v = o.Pair.l = host.busL ?? host.busIn ?? 0),
          b = (o.R.v = o.Pair.r = host.busR ?? host.busIn ?? 0);
        o.Pair.v = o.Out.v = (a + b) * 0.5;
      }
  ),
  spread: {
    ...add(
      "Voice Spread",
      "Add a symmetric lane offset. Thru carries the original shared signal.",
      { In: cv },
      { Out: "cv", Thru: "cv" },
      { Amount: [0, 1, 0.5, "%"] },
      ({ host, family, r, o, p }: KernelContext) =>
        () => {
          const n = family?.size || 1,
            i = host.slot * (host.g.settings?.unison || 1) + host.copy;
          o.Out.v = r.In.v + (n === 1 ? 0 : ((i * 2) / (n - 1) - 1) * p.Amount);
          if (!i || !family) o.Thru.v = r.In.v;
        }
    ),
    perVoice: true,
    sharedInputs: ["In"],
    sharedOutputs: ["Thru"],
  },
  sidechain: add(
    "Sidechain",
    "Previous sample of the channel selected in Mixer. Envelope is a smoothed level.",
    {},
    { Out: "audio", Env: "cv", Mod: "cv" },
    { Release: [5, 900, 120, "ms"] },
    ({ host, o, s, p, sr }: any) =>
      () => {
        o.Mod.v = host.modIn || 0;
        const a = (o.Out.v = host.side || 0);
        s.a = Math.max(Math.abs(a), s.a * (1 - 1 / (sr * p.Release * 0.001)));
        o.Env.v = s.a;
      }
  ),
  slew: add(
    "Slew",
    "Separate rise and fall times for smoothing or portamento.",
    { In: ["cv", "velocity", "gate", "trigger"] },
    { Out: "cv" },
    { Rise: [0.1, 2000, 45, "ms"], Fall: [0.1, 2000, 180, "ms"] },
    ({ s, p, r, o, sr }: KernelContext) =>
      () => {
        s.a += (r.In.v - s.a) * Math.min(1, 1000 / (sr * (r.In.v > s.a ? p.Rise : p.Fall)));
        o.Out.v = s.a;
      }
  ),
  p2cv: add(
    "Pitch to CV",
    "Map semitones around a center note into a bipolar voltage.",
    { In: ["pitch"] },
    { Out: "cv" },
    { Center: [0, 127, 60, "", 1], Span: [1, 120, 24, "st"] },
    ({ r, o, p }: KernelContext) =>
      () =>
        (o.Out.v = clamp((r.In.v - p.Center) / p.Span, -1, 1))
  ),
  freq: add(
    "Pitch to Hz",
    "Convert MIDI pitch to frequency.",
    { In: ["pitch"] },
    { Hz: "hz" },
    {},
    ({ r, o }: KernelContext) =>
      () =>
        (o.Hz.v = 440 * 2 ** ((r.In.v - 69) / 12))
  ),
  hzpitch: add(
    "Hz to Pitch",
    "Convert cycles per second to a MIDI pitch.",
    { Hz: ["hz"] },
    { Pitch: "pitch" },
    {},
    ({ r, o }: KernelContext) =>
      () =>
        (o.Pitch.v = clamp(69 + 12 * Math.log2(Math.max(0.01, r.Hz.v) / 440), 0, 127))
  ),
  edge: add(
    "Gate Edge",
    "Separate rising and falling edge pulses.",
    { In: gate },
    { Rise: "trigger", Fall: "trigger" },
    {},
    ({ s, r, o }: KernelContext) =>
      () => {
        const x = r.In.v > 0;
        o.Rise.v = +(x && !s.z);
        o.Fall.v = +(!x && s.z);
        s.z = x;
      }
  ),
  stochastic: add(
    "Drift",
    "Clocked random walk, stepped uniform or smoothed chaos.",
    { Clock: gate },
    { Out: "cv" },
    {
      Rate: [0.01, 60, 2, "Hz"],
      Mode: [0, 2, 1, "", 1],
      Step: [0, 1, 0.25, ""],
      Smooth: [0, 1, 0.2, ""],
    },
    ({ s, p, r, o, sr }: KernelContext) =>
      () => {
        s.a += p.Rate / sr;
        if (s.a >= 1 || (r.Clock.v && !s.z)) {
          s.a = 0;
          const x = Math.random() * 2 - 1;
          s.b =
            p.Mode === 0 ? x : p.Mode === 1 ? clamp(s.b + p.Step * x, -1, 1) : 1 - 1.95 * s.b * s.b;
        }
        s.z = r.Clock.v;
        s.c += (s.b - s.c) / (1 + p.Smooth * 0.1 * sr);
        o.Out.v = s.c;
      }
  ),
  stereo: add(
    "Stereo Pair",
    "Pack left and right into a two-channel audio socket.",
    { L: audio, R: audio },
    { Pair: "stereo" },
    {},
    ({ o, r }: KernelContext) => {
      const inL = r.L,
        inR = r.R,
        pair = o.Pair;
      return () => {
        const l = inL.v,
          right = inR.v;
        pair.l = l;
        pair.r = right;
        pair.v = (l + right) * 0.5;
      };
    }
  ),
  split: add(
    "Stereo Split",
    "Separate a stereo socket into two audio cables.",
    { In: ["stereo"] },
    { L: "audio", R: "audio" },
    {},
    ({ o, r }: KernelContext) => {
      const inPair = r.In,
        outL = o.L,
        outR = o.R;
      return () => {
        outL.v = inPair.l || 0;
        outR.v = inPair.r || 0;
      };
    }
  ),
  stereoout: add(
    "Stereo Output",
    "Send a stereo socket to both channels.",
    { In: ["stereo"] },
    {},
    { Level: [0, 1, 0.65, "%"] },
    ({ sink, r, p }: any) =>
      () => {
        sink.l += p.Level * (r.In.l || 0);
        sink.r += p.Level * (r.In.r || 0);
      }
  ),
  buffer: add(
    "Frame",
    "Continuously capture 256 samples into a typed frame.",
    { In: audio },
    { Frame: "buffer" },
    {},
    ({ o, r, s }: KernelContext) => {
      s.buf ??= new Float32Array(256);
      o.Frame.data = s.buf;
      return () => {
        s.buf[s.a] = r.In.v;
        s.a = (s.a + 1) % 256;
        o.Frame.ready = !s.a;
        o.Frame.v = r.In.v;
      };
    }
  ),
  spectrum: add(
    "Spectrum",
    "Analyze a windowed frame into 32 spectral bins.",
    { Frame: ["buffer"] },
    { Bins: "spectrum" },
    {},
    ({ r, o }: KernelContext) => {
      const bins = (o.Bins.data = new Float32Array(o.Bins.contract.bins));
      return () => {
        o.Bins.ready = !!r.Frame.ready;
        if (!o.Bins.ready) return;
        for (let j = 0; j < 32; j++) {
          let a = 0,
            b = 0;
          for (let i = 0; i < 256; i++) {
            const v = r.Frame.data[i] * (1 - Math.cos((i * Math.PI) / 128)),
              t = ((j + 1) * i * Math.PI) / 128;
            a += v * Math.cos(t);
            b += v * Math.sin(t);
          }
          bins[j] = Math.hypot(a, b) / 128;
        }
        o.Bins.v = bins[0];
      };
    }
  ),
  band: add(
    "Bin Level",
    "Extract one amplitude from a spectral frame.",
    { Bins: ["spectrum"] },
    { Level: "cv" },
    { Bin: [1, 32, 3, "", 1] },
    ({ r, o, p }: KernelContext) =>
      () =>
        (o.Level.v = r.Bins.data?.[p.Bin - 1] || 0)
  ),
  chordread: add(
    "Chord Reader",
    "Read an indexed active pitch and chord size.",
    { Notes: ["notes"] },
    { Pitch: "pitch", Count: "integer" },
    { Index: [1, 32, 1, "", 1] },
    ({ o, r, p }: KernelContext) =>
      () => {
        o.Count.v = r.Notes.v;
        o.Pitch.v = p.Index <= r.Notes.v ? r.Notes.data[p.Index - 1] : 48;
      }
  ),
  event: add(
    "Event Encoder",
    "Latch a note on each rising edge. A falling edge ends that note. Select this stream in Generate.",
    { On: gate, Pitch: ["pitch"], Vel: ["velocity"] },
    { Event: "event" },
    {},
    ({ o, r, s }: KernelContext) => {
      const event = o.Event;
      return () => {
        const high = r.On.v > 0;
        event.changed = high !== !!s.z;
        if (high && !s.z) {
          s.b++;
          s.x = r.Pitch.v;
          s.y = r.Vel.v;
        }
        if (event.changed) event.frame = s.a;
        event.id = s.b;
        event.v = +high;
        event.pitch = s.x;
        event.vel = s.y;
        s.a++;
        s.z = high;
      };
    }
  ),
  eventmap: add(
    "Note Transform",
    "Transpose, scale velocity and filter incoming notes. Controls are sampled at onset.",
    { In: ["event"] },
    { Event: "event" },
    { Transpose: [-36, 36, 0, "st", 1], Gain: [0, 2, 1, "×"], Minimum: [0, 1, 0, "%"] },
    ({ r, o, p }: KernelContext) => {
      const pitches = new Float64Array(32),
        velocities = new Float64Array(32);
      return () => {
        const a = r.In,
          b = o.Event;
        b.changed = !!a.changed;
        if (a.changed) {
          b.frame = a.frame;
          b.id = a.id;
          if (a.count) {
            b.pitches = pitches;
            b.velocities = velocities;
            b.count = 0;
            if (a.v)
              for (let i = 0; i < a.count; i++) {
                if (a.velocities[i] < p.Minimum) continue;
                pitches[b.count] = clamp(a.pitches[i] + p.Transpose, 0, 127);
                velocities[b.count++] = clamp(a.velocities[i] * p.Gain);
              }
            b.v = +(b.count > 0);
            if (b.v) {
              b.pitch = pitches[0];
              b.vel = velocities[0];
            }
          } else {
            b.v = +(a.v > 0 && a.vel >= p.Minimum);
            if (b.v) {
              b.pitch = clamp(a.pitch + p.Transpose, 0, 127);
              b.vel = clamp(a.vel * p.Gain);
            }
          }
        }
      };
    }
  ),
  unpack: add(
    "Event Decoder",
    "Latch pitch and velocity from incoming events.",
    { In: ["event"] },
    { On: "trigger", Pitch: "pitch", Vel: "velocity" },
    {},
    ({ o, r }: KernelContext) =>
      () => {
        o.On.v = r.In.v;
        if (r.In.v) {
          o.Pitch.v = r.In.pitch;
          o.Vel.v = r.In.vel;
        }
      }
  ),
};

extensions.spectrum.requires = { Frame: { size: 256, hop: 256, channels: 1 } };
extensions.band.requires = { Bins: { bins: 32, fftSize: 256, firstBin: 1 } };
