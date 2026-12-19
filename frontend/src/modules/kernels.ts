import type { KernelContext } from "../engine/model";
import { monoFilter, monoDelay } from "./tone";
import { bandlimitedOscWave, createAnalogTracker, shapeAnalogOsc } from "./analog";
// Each prepare function owns its private state and returns a sample processor.
// The host supplies typed input/output cells, evaluated controls and transport.
import { clamp, scales } from "../engine/values";
export const kernels: Record<string, any> = {
  eu({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      h = Math.floor(host.phase * p.Steps);
      v = ((h + p.Shift) * Math.min(p.Hits, p.Steps)) % p.Steps < Math.min(p.Hits, p.Steps);
      o.Pulse.v = +(v && host.phase * p.Steps - h < 0.025);
      o.Gate.v = +(v && host.phase * p.Steps - h < 0.56);
    };
  },
  chaos({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      h = p.Rate / sr;
      a = s.x;
      b = s.y;
      s.x += 10 * (b - a) * h;
      s.y += (a * (p.Orbit - s.w) - b) * h;
      s.w += (a * b - (8 * s.w) / 3) * h;
      o.X.v = clamp(s.x / 20, -1);
      o.Y.v = clamp(s.y / 25, -1);
    };
  },
  hold({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      if (r.Trig.v && !s.z) s.b = r.Signal.v;
      s.z = r.Trig.v;
      s.a += (s.b - s.a) / Math.max(1, p.Glide * sr * 0.001);
      o.Out.v = s.a * p.Scale;
    };
  },
  quant({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      q = scales[p.Scale];
      a = Math.round(r.CV.v * q.length * 1.5);
      o.Pitch.v =
        p.Root +
        12 * (p.Octave + 1 + Math.floor(a / q.length)) +
        q[((a % q.length) + q.length) % q.length];
    };
  },
  clip({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      o.Pitch.v = host.note + p.Transpose;
      o.Gate.v = host.gate;
      o.Velocity.v = host.vel;
      o.Kick.v = +(host.dr[0] < 0.002);
      o.Snare.v = +(host.dr[1] < 0.002);
      o.Hat.v = +(host.dr[2] < 0.002);
    };
  },
  osc({ r, o, p, s, sr, n, host }: KernelContext) {
    const tracker = createAnalogTracker(n.id, host, sr, false);
    let lastA = NaN,
      step = 0;
    return () => {
      const cfg = tracker.step(n.analog);
      if (cfg.on && !s.analogInit) {
        s.analogInit = 1;
        s.a = (s.a + tracker.freePhase) % 1;
      }
      const a = r.Pitch.v + p.Tune + p.Fine / 100 + 12 * r.FM.v + tracker.pitchSemitones();
      if (a !== lastA) {
        lastA = a;
        step = Math.min(0.46, (440 * 2 ** ((a - 69) / 12)) / sr);
      }
      s.a = (s.a + step) % 1;
      const raw = bandlimitedOscWave(p.Wave, s.a, step);
      o.Out.v = cfg.on ? shapeAnalogOsc(raw, cfg.warmth) : raw;
    };
  },
  env({ r, o, p, s, sr, n, host }: KernelContext) {
    const isNoteGate = r.Gate === host.signals["note.Gate"];
    return () => {
      let v, h, q, a, b, x;
      v = r.Gate.v;
      if (v && (!s.z || r.Gate.attack || (host.attack && isNoteGate))) {
        s.b = 1;
        s.c = p.Gain;
        s.attackFrom = s.a;
        s.progress = 0;
        s.attacks = (s.attacks || 0) + 1;
        s.began = host.familyClock ?? 0;
      }
      if (!v) {
        if (s.z) {
          s.releaseFrom = s.a;
          s.progress = 0;
        }
        s.a *= 1 - Math.min(1, 5000 / (p.Release * sr));
        if (s.a > 0.0001) {
          s.stage = "Release";
          s.progress = Math.min(1, (s.progress || 0) + 1000 / (p.Release * sr));
        } else s.stage = "Idle";
      } else if (s.b) {
        s.a += 1000 / (p.Attack * sr);
        s.stage = "Attack";
        s.progress = (s.a - s.attackFrom) / Math.max(1e-9, 1 - s.attackFrom);
        if (s.a >= 1) {
          s.a = 1;
          s.b = 0;
          s.stage = "Decay";
          s.progress = 0;
        }
      } else {
        s.a += (p.Sustain - s.a) * Math.min(1, 5000 / (p.Decay * sr));
        s.progress = Math.min(1, (s.progress || 0) + 1000 / (p.Decay * sr));
        s.stage = s.progress < 1 ? "Decay" : "Sustain";
      }
      s.z = v;
      o.Env.v = (n.contour && n.contour !== 1 ? s.a ** n.contour : s.a) * s.c;
    };
  },
  fold({ r, o, p }: KernelContext) {
    const inSig = r.In,
      outSig = o.Out;
    return () => {
      const x = inSig.v;
      outSig.v = x * (1 - p.Mix) + p.Mix * (1 - Math.abs(((((x * p.Drive + 1) % 4) + 4) % 4) - 2));
    };
  },
  filter: monoFilter,
  delay: monoDelay,
  mix({ r, o, p }: KernelContext) {
    const inA = r.A,
      inB = r.B,
      inC = r.C,
      outSig = o.Out;
    return () => {
      outSig.v = clamp(inA.v * p.A + inB.v * p.B + inC.v * p.C, -8, 8);
    };
  },
  vca({ r, o, p }: KernelContext) {
    const inSig = r.In,
      cvSig = r.CV,
      outSig = o.Out;
    return () => {
      outSig.v = clamp(inSig.v * cvSig.v * p.Level, -8, 8);
    };
  },
  scope({ r, o, p, s, sr, n, host }: KernelContext) {
    if (!s.trace) s.trace = new Float32Array(512);
    host.scopes[n.id] = s;
    return () => {
      let v, h, q, a, b, x;
      o.Thru.v = r.In.v;
      s.trace[s.a] = r.In.v * p.Zoom;
      s.a = (s.a + 1) % 512;
    };
  },
  map({ r, o, p }: KernelContext) {
    const inSig = r.In,
      outSig = o.Out;
    return () => {
      outSig.v = clamp(inSig.v * p.Scale + p.Bias, -128, 128);
    };
  },
  noise({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      o.Out.v = (Math.random() * 2 - 1) * p.Level;
    };
  },
  cmp({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      o.Gate.v = +(r.In.v > p.Threshold);
    };
  },
  lfo({ r, o, p, s, sr, n, host }: KernelContext) {
    return () => {
      let v, h, q, a, b, x;
      if (r.Reset.v && !s.z) s.a = 0;
      s.z = r.Reset.v;
      s.a = (s.a + p.Rate / sr) % 1;
      a = s.a * 32;
      b = a | 0;
      o.Out.v = p.Depth * (n.curve[b] + (n.curve[b + 1] - n.curve[b]) * (a - b));
    };
  },
  out({ r, o, p, sink, family }: KernelContext) {
    let lastPan = Number.NaN,
      panL = 1,
      panR = 1;
    return () => {
      let v, h, q, a, b, x;
      if (p.Pan !== lastPan) {
        lastPan = p.Pan;
        panL = Math.sqrt(1 - lastPan);
        panR = Math.sqrt(1 + lastPan);
      }
      v = r.In.v * r.Gain.v * p.Level;
      o.Pair.v = v;
      o.Pair.l = v * panL;
      o.Pair.r = v * panR;
      if (!family?.speaker) {
        sink.l += o.Pair.l;
        sink.r += o.Pair.r;
      }
    };
  },
};
