import type { KernelContext } from "../engine/model";
import { faderSpec } from "../engine/values";
// Audio lanes are folded at the input, before a shared send or channel fader.
// A shared source contributes once. A voice source includes release tails
// and the instrument's unison placement, even if its gate is currently low.
function inlet({ family, n, r, host }: any, key: string) {
  const src = family?.inputs.get(n.id + "." + key);
  const lane = src && family.poly.has(src.split(".")[0]) && !family.poly.single.has(src);
  const stereo = src ? family.outputs[src] === "stereo" : r[key].contract?.domain === "stereo";
  const input = r[key],
    pair = { l: 0, r: 0, stereo: stereo || !!(lane && host.g?.settings?.unison > 1) };
  if (!lane)
    return () => {
      pair.l = stereo ? input.l || 0 : input.v;
      pair.r = stereo ? input.r || 0 : input.v;
      return pair;
    };
  return () => {
    let l = 0,
      r = 0;
    for (let i = 0; i < family.size; i++) {
      const h = family.stacks[i],
        s = h.signals[src];
      l += (stereo ? s.l || 0 : s.v) * h.left;
      r += (stereo ? s.r || 0 : s.v) * h.right;
    }
    pair.l = l / Math.sqrt(family.size);
    pair.r = r / Math.sqrt(family.size);
    return pair;
  };
}
function put(out: any, l: any, r: any) {
  out.l = l;
  out.r = r;
  out.v = (l + r) * 0.5;
}
const pan = [-1, 1, 0, "pan"],
  audio = ["audio", "stereo"];
// Mono uses a constant-power panorama. Stereo keeps unity at center,
// progressively moving the far channel across instead of dropping it.
function panCoefficients(c: any, x: number) {
  c.panValue = x;
  if (!c.stereo) {
    const theta = ((x + 1) * Math.PI) / 4;
    c.ll = x === 1 ? 0 : Math.cos(theta);
    c.rr = x === -1 ? 0 : Math.sin(theta);
    c.lr = c.rl = 0;
  } else {
    const theta = (x * Math.PI) / 2;
    c.ll = x <= 0 ? 1 : x === 1 ? 0 : Math.cos(theta);
    c.rr = x >= 0 ? 1 : x === -1 ? 0 : Math.cos(theta);
    c.lr = x > 0 ? Math.sin(theta) : 0;
    c.rl = x < 0 ? -Math.sin(theta) : 0;
  }
}
export const sources = ["Main", "Drums"];
const sendGain = [0, 1, 0, "sendGain"];
function peakPair(host: any, key: string) {
  const meters = (host.meters ??= {}),
    left = key + "L",
    right = key + "R";
  return (l: any, r: any) => {
    meters[left] = Math.max(Math.abs(l), (meters[left] || 0) * 0.9997);
    meters[right] = Math.max(Math.abs(r), (meters[right] || 0) * 0.9997);
  };
}
function channel(ctx: any, key: string) {
  const meter = peakPair(ctx.host, "in" + key);
  const read = inlet(ctx, key),
    c: Record<string, any> = { l: 0, r: 0 },
    p = ctx.p;
  const meters = (ctx.host.meters ??= {});
  const level = key + "Vol",
    panKey = key + "Pan";
  return () => {
    const pair = read(),
      x = p[panKey],
      v = p[level];
    meter(pair.l, pair.r);
    if (x !== c.panValue) {
      c.stereo = pair.stereo;
      panCoefficients(c, x);
    }
    c.l = v * (pair.l * c.ll + pair.r * c.rl);
    c.r = v * (pair.r * c.rr + pair.l * c.lr);
    meters[key] = Math.max(Math.abs(c.l), Math.abs(c.r), (meters[key] || 0) * 0.9997);
    return c;
  };
}
export const busTypes = {
  // Keep source processing upstream of returns. Reading the terminal mixer
  // to feed a send would introduce a feedback edge and a sample of delay.
  strips: {
    name: "Channels",
    color: "#92edc0",
    inputs: { Main: audio, Drums: audio },
    outputs: {},
    params: {},
    description: "Independent post-fader stereo sends from Instrument and Drums.",
    signature(n: any, d: any) {
      const outputs: Record<string, any> = {},
        params: Record<string, any> = {};
      for (const k of sources) {
        outputs[k + "Dry"] = "stereo";
        params[k + "Vol"] = faderSpec;
        params[k + "Pan"] = pan;
        for (const bus of n.channels || []) {
          outputs[k + bus] = "stereo";
          params[k + "Send" + bus] = sendGain;
        }
      }
      return { ...d, outputs, params };
    },
    prepare(ctx: any) {
      const { o, p, n } = ctx;
      const strips = sources.map((k) => ({
        read: channel(ctx, k),
        dry: o[k + "Dry"],
        taps: (n.channels || []).map((bus: any) => ({ out: o[k + bus], key: k + "Send" + bus })),
      }));
      return () => {
        for (let i = 0; i < strips.length; i++) {
          const strip = strips[i],
            c = strip.read();
          put(strip.dry, c.l, c.r);
          for (let j = 0; j < strip.taps.length; j++) {
            const tap = strip.taps[j],
              v = p[tap.key];
            put(tap.out, c.l * v, c.r * v);
          }
        }
      };
    },
  },
  summer: {
    name: "Mixer",
    color: "#92edc0",
    inputs: {},
    outputs: {},
    params: {},
    terminal: true,
    description: "Sums dry channels, returns and extra inputs into the speakers.",
    signature(n: any, d: any) {
      const inputs: Record<string, any> = {},
        params: Record<string, any> = {};
      for (const k of n.channels || []) {
        if (sources.includes(k)) {
          inputs[k] = ["stereo"];
          continue;
        }
        inputs[k] = audio;
        params[k + "Vol"] = faderSpec;
        params[k + "Pan"] = pan;
      }
      return { ...d, inputs, params };
    },
    prepare(ctx: any) {
      const strips = (ctx.n.channels || []).map((k: any) =>
        sources.includes(k) ? inlet(ctx, k) : channel(ctx, k)
      );
      return () => {
        let l = 0,
          r = 0;
        for (let i = 0; i < strips.length; i++) {
          const c = strips[i]();
          l += c.l;
          r += c.r;
        }
        ctx.sink.l = l;
        ctx.sink.r = r;
      };
    },
  },
  sendin: {
    name: "Send input",
    color: "#86ccff",
    inputs: { Main: audio, Drums: audio },
    outputs: { Stereo: "stereo", Mono: "audio" },
    params: {},
    description: "Sum the two feeds for a shared effect rack.",
    prepare(ctx: any) {
      const main = inlet(ctx, "Main"),
        drums = inlet(ctx, "Drums"),
        o = ctx.o,
        meter = peakPair(ctx.host, ctx.n.id);
      return () => {
        const a = main(),
          b = drums();
        put(o.Stereo, a.l + b.l, a.r + b.r);
        o.Mono.v = o.Stereo.v;
        meter(o.Stereo.l, o.Stereo.r);
      };
    },
  },
  sendout: {
    name: "Send output",
    color: "#acb3ff",
    inputs: { In: audio },
    outputs: { Out: "stereo" },
    params: {},
    description: "Return the processed sound to the mixer.",
    prepare(ctx: any) {
      const read = inlet(ctx, "In"),
        meter = peakPair(ctx.host, ctx.n.id);
      return () => {
        const c = read();
        put(ctx.o.Out, c.l, c.r);
        meter(c.l, c.r);
      };
    },
  },
  kit: {
    name: "Drums",
    color: "#f8bb84",
    inputs: {},
    outputs: { Pair: "stereo" },
    params: {},
    description: "Stereo output of the modular drum kit.",
    prepare: ({ o, host }: any) => {
      const meter = peakPair(host, "kit");
      return () => {
        put(o.Pair, host.kitL || 0, host.kitR || 0);
        meter(o.Pair.l, o.Pair.r);
      };
    },
  },
  echo: {
    name: "Ping pong",
    color: "#acb3ff",
    inputs: { In: ["stereo"] },
    outputs: { Wet: "stereo" },
    params: {
      Time: [20, 950, 300, "ms"],
      Feedback: [0, 0.94, 0.35, "%"],
      Tone: [150, 18000, 7200, "Hz", 0, "log"],
    },
    description: "Wet stereo echoes with cross-feedback and a low-pass filter.",
    prepare({ r, o, p, s, sr }: KernelContext) {
      s.left ??= new Float32Array(sr);
      s.right ??= new Float32Array(sr);
      return () => {
        const at = (s.a + sr - Math.round((p.Time * sr) / 1000)) % sr;
        const l = s.left[at],
          b = s.right[at],
          alpha = 1 - Math.exp((-2 * Math.PI * p.Tone) / sr);
        s.b += alpha * ((r.In.l || 0) + b * p.Feedback - s.b);
        s.c += alpha * ((r.In.r || 0) + l * p.Feedback - s.c);
        s.left[s.a] = Math.tanh(s.b);
        s.right[s.a] = Math.tanh(s.c);
        s.a = (s.a + 1) % sr;
        put(o.Wet, l, b);
      };
    },
  },
};
