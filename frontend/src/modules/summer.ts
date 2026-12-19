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
  let cachedSize = 0,
    norm = 1;
  if (stereo) {
    return () => {
      if (family.size !== cachedSize) {
        cachedSize = family.size;
        norm = Math.sqrt(cachedSize);
      }
      let l = 0,
        r = 0;
      for (let i = 0; i < cachedSize; i++) {
        const h = family.stacks[i];
        const s = h.signals[src];
        l += (s.l || 0) * h.left;
        r += (s.r || 0) * h.right;
      }
      pair.l = l / norm;
      pair.r = r / norm;
      return pair;
    };
  }
  return () => {
    if (family.size !== cachedSize) {
      cachedSize = family.size;
      norm = Math.sqrt(cachedSize);
    }
    let l = 0,
      r = 0;
    for (let i = 0; i < cachedSize; i++) {
      const h = family.stacks[i];
      const v = h.signals[src].v;
      l += v * h.left;
      r += v * h.right;
    }
    pair.l = l / norm;
    pair.r = r / norm;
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
export interface StereoPair {
  l: number;
  r: number;
  stereo: boolean;
}
const silentPair: StereoPair = { l: 0, r: 0, stereo: false };
export function isSourceChannel(key: string): boolean {
  return key === "Main" || key === "Drums" || /^Inst[2-4]$/.test(key);
}
export function isExtraChannel(key: string): boolean {
  return /^In[1-9]\d*$/.test(key);
}
export function activeSources(node: { sources?: unknown; [setting: string]: unknown }): string[] {
  return Array.isArray(node.sources) && node.sources.length ? (node.sources as string[]) : sources;
}
export function sourceInstrumentIndex(key: string): number {
  if (key === "Main") return 0;
  if (/^Inst[2-4]$/.test(key)) return Number(key.slice(4)) - 1;
  return -1;
}
function sourceReader(ctx: KernelContext, key: string): () => StereoPair {
  const instIdx = ctx.n.t === "strips" ? sourceInstrumentIndex(key) : -1;
  const hasWire = Boolean(ctx.family?.inputs?.has(ctx.n.id + "." + key));
  const baseRead: () => StereoPair =
    instIdx >= 1 && !hasWire
      ? () => (ctx.host?.inst?.[instIdx] as StereoPair | undefined) ?? silentPair
      : inlet(ctx, key);
  if (instIdx < 0) return baseRead;
  const gated: StereoPair = { l: 0, r: 0, stereo: false };
  return () => {
    const pair = baseRead();
    if (!ctx.host?.instSilent?.[instIdx]) return pair;
    gated.stereo = pair.stereo;
    return gated;
  };
}
const sendGain = [0, 1, 0, "sendGain"];
function defMeter(
  meters: Record<string, number>,
  key: string,
  get: () => number,
  set: (v: number) => void
) {
  Object.defineProperty(meters, key, { enumerable: true, configurable: true, get, set });
}
function peakPair(host: { meters?: Record<string, number> }, key: string) {
  const meters = (host.meters ??= {}),
    lKey = key + "L",
    rKey = key + "R";
  let lPeak = meters[lKey] || 0,
    rPeak = meters[rKey] || 0;
  defMeter(
    meters,
    lKey,
    () => lPeak,
    (v) => (lPeak = v)
  );
  defMeter(
    meters,
    rKey,
    () => rPeak,
    (v) => (rPeak = v)
  );
  return (l: number, r: number) => {
    lPeak = Math.max(Math.abs(l), lPeak * 0.9997);
    rPeak = Math.max(Math.abs(r), rPeak * 0.9997);
  };
}
function channel(ctx: any, key: string) {
  const meter = peakPair(ctx.host, "in" + key),
    read = sourceReader(ctx, key),
    c: Record<string, any> = { l: 0, r: 0 },
    p = ctx.p,
    meters = ctx.host.meters,
    level = key + "Vol",
    panKey = key + "Pan";
  let outPeak = meters[key] || 0;
  defMeter(
    meters,
    key,
    () => outPeak,
    (v) => (outPeak = v)
  );
  return () => {
    const pair = read(),
      x = p[panKey],
      v = p[level];
    meter(pair.l, pair.r);
    if (x !== c.panValue || c.stereo !== pair.stereo) {
      c.stereo = pair.stereo;
      panCoefficients(c, x);
    }
    c.l = v * (pair.l * c.ll + pair.r * c.rl);
    c.r = v * (pair.r * c.rr + pair.l * c.lr);
    outPeak = Math.max(Math.abs(c.l), Math.abs(c.r), outPeak * 0.9997);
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
      const list = activeSources(n);
      const inputs: Record<string, string[]> = {},
        outputs: Record<string, any> = {},
        params: Record<string, any> = {};
      for (const k of list) {
        inputs[k] = audio;
        outputs[k + "Dry"] = "stereo";
        params[k + "Vol"] = faderSpec;
        params[k + "Pan"] = pan;
        for (const bus of n.channels || []) {
          outputs[k + bus] = "stereo";
          params[k + "Send" + bus] = sendGain;
        }
      }
      return { ...d, inputs, outputs, params };
    },
    prepare(ctx: any) {
      const { o, p, n } = ctx;
      const allStrips = activeSources(n).map((k) => {
        const instIdx = sourceInstrumentIndex(k);
        const hasWire = Boolean(ctx.family?.inputs?.has(n.id + "." + k));
        const live = hasWire || instIdx >= 1;
        const read = channel(ctx, k);
        const dry = o[k + "Dry"];
        const taps = (n.channels || []).map((bus: any) => ({
          out: o[k + bus],
          key: k + "Send" + bus,
        }));
        if (!live) {
          put(dry, 0, 0);
          for (const tap of taps) put(tap.out, 0, 0);
        }
        return { live, read, dry, taps };
      });
      const strips = allStrips.filter((s) => s.live);
      if (!strips.length) return () => {};
      if (strips.length === 1 && !strips[0].taps.length) {
        const read0 = strips[0].read,
          dry0 = strips[0].dry;
        return () => {
          const c = read0();
          put(dry0, c.l, c.r);
        };
      }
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
        if (isSourceChannel(k)) {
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
        isSourceChannel(k) ? inlet(ctx, k) : channel(ctx, k)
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
    description: "Sum the feeds for a shared effect rack.",
    signature(n: KernelContext["n"], d: Record<string, unknown>) {
      const inputs = Object.fromEntries(activeSources(n).map((k) => [k, audio]));
      return { ...d, inputs };
    },
    prepare(ctx: any) {
      const readers = activeSources(ctx.n).map((k) => inlet(ctx, k)),
        o = ctx.o,
        meter = peakPair(ctx.host, ctx.n.id);
      return () => {
        let l = 0,
          r = 0;
        for (let i = 0; i < readers.length; i++) {
          const pair = readers[i]();
          l += pair.l;
          r += pair.r;
        }
        put(o.Stereo, l, r);
        o.Mono.v = o.Stereo.v;
        meter(l, r);
      };
    },
  },
  instout: {
    name: "Instrument output",
    color: "#92edc0",
    inputs: { In: audio },
    outputs: {},
    params: {},
    terminal: true,
    description: "Route an instrument rack to its mixer channel.",
    prepare(ctx: KernelContext) {
      const read = inlet(ctx, "In"),
        meter = peakPair(ctx.host, "inMain");
      return () => {
        const pair = read();
        meter(pair.l, pair.r);
        if (ctx.family) ctx.family.pair = pair;
        ctx.sink.l = pair.l;
        ctx.sink.r = pair.r;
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
    outputs: { Pair: "stereo", Mono: "audio" },
    params: {},
    description: "Stereo output of the modular drum kit.",
    prepare: ({ o, host }: any) => {
      const meter = peakPair(host, "kit");
      return () => {
        put(o.Pair, host.kitL || 0, host.kitR || 0);
        o.Mono.v = o.Pair.v;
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
