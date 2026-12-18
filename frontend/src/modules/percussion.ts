import type { KernelContext } from "../engine/model";
import { mapping, asset } from "../samples/sampleBanks";
import { clamp } from "../engine/values";
export const sounds = ["Kick", "Snare", "Closed hat", "Open hat", "Tom", "Clap", "Rim", "Silent"];
const tau = 2 * Math.PI,
  unit = (v = 0) => [0, 1, v, "%"];
function timbre(i: any, t: number, noise: any, tone = 1) {
  const phase = t * tone;
  switch (i) {
    case 0:
      return Math.sin(tau * (48 * phase + 2 * (1 - Math.exp(-45 * phase)))) * Math.exp(-10 * t);
    case 1:
      return (0.7 * noise + 0.27 * Math.sin(tau * 185 * phase)) * Math.exp(-17 * t);
    case 2:
    case 3:
      return (
        (0.29 * noise +
          0.08 * Math.sign(Math.sin(tau * 3107 * phase) * Math.sin(tau * 4397 * phase))) *
        Math.exp(-(i === 2 ? 55 : 8) * t)
      );
    case 4:
      return (
        0.85 * Math.sin(tau * (91 * phase + 1.05 * (1 - Math.exp(-42 * phase)))) * Math.exp(-8 * t)
      );
    case 5:
      return noise * 0.63 * Math.exp(-31 * (t < 0.036 ? t % 0.012 : t - 0.036));
    case 6:
      return (
        0.46 * (Math.sin(tau * 740 * phase) + Math.sin(tau * 1220 * phase)) * Math.exp(-95 * t)
      );
    default:
      return 0;
  }
}
const library: any[] = [],
  decoded = new WeakMap(),
  alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
export function pcm(sample: any = 0, index = 0): import("../audio/protocol").Recording {
  const map = mapping(sample);
  if (map) {
    if (sample.bank) return asset(sample.bank, index) || pcm(7);
    if (
      !Array.isArray(map.zones) ||
      !map.zones.length ||
      map.zones.length > 128 ||
      !Number.isInteger(map.layers) ||
      map.layers < 1 ||
      map.layers > 16 ||
      typeof map.name !== "string"
    )
      throw Error("Invalid sample map");
    for (const z of map.zones) {
      if (
        ![z.root, z.lo, z.hi, z.layer].every((x) => Number.isInteger(x) && x >= 0 && x <= 127) ||
        z.lo > z.hi ||
        z.layer >= map.layers ||
        z.cents !== 0 ||
        !z.file?.data ||
        z.file.zones ||
        z.file.bank
      )
        throw Error("Invalid sample zone");
      pcm(z.file);
    }
    return pcm((map.zones[index] || map.zones[0]).file);
  }
  if (Number.isInteger(sample) && sounds[sample]) {
    if (!library[sample]) {
      let seed = 123;
      const data = Float32Array.from({ length: 36000 }, (_, j) =>
        timbre(sample, j / 48000, (seed = Math.imul(seed, 16807) | 0) / 2147483648)
      );
      library[sample] = { left: data, right: data, rate: 48000 };
    }
    return library[sample];
  }
  if (
    !sample ||
    typeof sample !== "object" ||
    typeof sample.name !== "string" ||
    !Number.isInteger(sample.rate) ||
    sample.rate < 8000 ||
    sample.rate > 192000 ||
    ![1, 2].includes(sample.channels) ||
    typeof sample.data !== "string"
  )
    throw Error("Invalid sample");
  if (decoded.has(sample)) return decoded.get(sample);
  const a = sample.data;
  if (
    !a.length ||
    a.length > 8000000 ||
    a.length % 4 ||
    /[^A-Za-z0-9+/=]/.test(a) ||
    a.slice(0, -2).includes("=")
  )
    throw Error("Invalid PCM");
  const size = (a.length / 4) * 3 - (a.endsWith("==") ? 2 : a.endsWith("=") ? 1 : 0);
  if (!size || size % (2 * sample.channels)) throw Error("Incomplete PCM");
  const bytes = new Uint8Array(size);
  for (let j = 0, k = 0; j < a.length; j += 4) {
    let x = 0;
    for (let i = 0; i < 4; i++) x = x * 64 + Math.max(0, alphabet.indexOf(a[j + i]));
    bytes[k++] = x >> 16;
    bytes[k++] = x >> 8;
    bytes[k++] = x;
  }
  const view = new DataView(bytes.buffer),
    channel = (c: any) =>
      Float32Array.from(
        { length: size / (2 * sample.channels) },
        (_, j) => view.getInt16(2 * (j * sample.channels + c), true) / 32768
      );
  const left = channel(0),
    buffer = { left, right: sample.channels === 1 ? left : channel(1), rate: sample.rate };
  decoded.set(sample, buffer);
  return buffer;
}
export async function importSample(file: any, ctx: any) {
  const buf = await ctx.decodeAudioData(await file.arrayBuffer());
  const channels = Math.min(2, buf.numberOfChannels),
    bytes = new Uint8Array(buf.length * channels * 2),
    view = new DataView(bytes.buffer);
  if (bytes.length > 6000000) throw Error("Trim the sample to 6 MB of PCM or less.");
  for (let c = 0; c < channels; c++) {
    const x = buf.getChannelData(c);
    for (let i = 0; i < x.length; i++)
      view.setInt16(
        (i * channels + c) * 2,
        Math.max(-32768, Math.min(32767, Math.round(32768 * x[i]))),
        true
      );
  }
  let data = "";
  for (let i = 0; i < bytes.length; i += 24576)
    data += btoa(String.fromCharCode(...bytes.subarray(i, i + 24576)));
  const id = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
  return { id, name: file.name, channels, rate: buf.sampleRate, data };
}
const inputs = {
    Trigger: ["trigger", "gate"],
    Gate: ["gate"],
    Pitch: ["pitch"],
    Velocity: ["velocity", "cv"],
  },
  defaults = { Pitch: 36, Velocity: 1 };
const sampler = {
  name: "Sampler",
  color: "#81ded2",
  description:
    "Play a single recording, a mapped instrument or a layered drum. Select overrides zone choice. Dynamics sets velocity gain independently from layer selection.",
  pitched: true,
  inputs: { ...inputs, Start: ["cv"], Rate: ["cv"], Select: ["integer", "cv"] },
  defaults: { ...defaults, Rate: 1 },
  outputs: { Stereo: "stereo", Mono: "audio", Position: "cv", End: "trigger" },
  params: {
    Start: unit(),
    End: unit(1),
    Root: [0, 127, 36, "", 1],
    Fine: [-100, 100, 0, "ct"],
    Attack: [0, 500, 0, "ms"],
    Release: [1, 2000, 45, "ms"],
    Gain: [0, 2, 1, "×"],
    Pan: [-1, 1, 0, "pan"],
    Mode: [0, 2, 0, "playback", 1],
    Reverse: [0, 1, 0, "switch", 1],
    Tracking: unit(1),
    Dynamics: unit(1),
    Blend: unit(),
    Crossfade: [0, 200, 0, "ms"],
    Damper: unit(0.25),
  },
  prepare({ n, p, o, s, r, sr, host, family }: KernelContext) {
    s.moduleId = n.id;
    const mapped = mapping(n.sample),
      key = n.sample?.bank,
      local = family?.inputs.get(n.id + ".Trigger") === "note.Trigger";
    const zones = mapped?.zones;
    const base = mapped ? null : pcm(n.sample);
    const embedded = mapped && !key ? zones.map((z: any) => pcm(z.file)) : null;
    const get = (i: any) => (key ? asset(key, i) : embedded[i]);
    const rr = family ? ((family.roundRobin ??= {})[n.id] ??= { step: 0 }) : { step: 0 };
    if (s.asset !== n.sample) {
      s.asset = n.sample;
      s.playing = false;
      s.high = false;
      s.damper = s.buffer = s.alt = null;
    }
    function choose(note: any, layer: any, take: any) {
      let matches = 0,
        best = 0,
        distance = Infinity;
      for (let i = 0; i < zones.length; i++) {
        const z = zones[i],
          d = Math.max(0, z.lo - note, note - z.hi) + Math.abs(layer - z.layer) * 128;
        if (d < distance) {
          best = i;
          distance = d;
        }
        if (!d) matches++;
      }
      if (matches > 1) {
        let pick = take % matches;
        for (let i = 0; i < zones.length; i++) {
          const z = zones[i];
          if (z.layer === layer && z.lo <= note && note <= z.hi && pick-- === 0) return i;
        }
      }
      return best;
    }
    function trigger() {
      const v = clamp(r.Velocity.v),
        note = clamp(Math.round(r.Pitch.v), 0, 127);
      const lock = local && host.sampleLock != null;
      s.mapped = !!mapped && !lock;
      s.blend = 0;
      s.zone = -1;
      s.damper = null;
      if (!s.mapped) s.buffer = lock ? pcm(host.sampleLock) : base;
      else {
        const max = mapped.layers - 1,
          u = v * max,
          layer = Math.round(u);
        if (!host.copy) rr.step++;
        const override = r.Select.contract;
        const idx = (s.zone = override
          ? clamp(
              Math.floor(r.Select.v * (override.domain === "cv" ? zones.length : 1)),
              0,
              zones.length - 1
            )
          : choose(note, layer, rr.step - 1));
        s.buffer = get(idx);
        s.root = zones[idx].root - zones[idx].cents / 100;
        if (!s.buffer) return;
        if (!override && p.Blend && max && u !== layer) {
          const j = choose(note, layer + Math.sign(u - layer), rr.step - 1);
          s.alt = get(j);
          s.altRoot = zones[j].root - zones[j].cents / 100;
          s.blend = clamp(0.5 - (0.5 - Math.abs(u - layer)) / p.Blend, 0, 0.5);
          s.altCursor = p.Reverse ? s.alt.left.length * p.End - 1 : s.alt.left.length * p.Start;
        }
      }
      const len = s.buffer.left.length;
      s.lo = Math.min(len - 1, Math.floor(clamp(p.Start + r.Start.v) * len));
      s.hi = Math.max(s.lo + 1, Math.ceil(p.End * len));
      s.cursor = p.Reverse ? s.hi - 1 : s.lo;
      s.playing = true;
      s.env = 0;
      s.velocity = 1 - p.Dynamics * (1 - v);
      s.note = note;
      s.released = false;
    }
    function cubic(a: any, t: any, lo: any, hi: any) {
      const i = Math.floor(t),
        f = t - i,
        b = a[i],
        c = a[Math.min(i + 1, hi - 1)];
      const x = a[Math.max(lo, i - 1)],
        y = a[Math.min(hi - 1, i + 2)];
      return b + 0.5 * f * (c - x + f * (2 * x - 5 * b + 4 * c - y + f * (3 * (b - c) + y - x)));
    }
    return () => {
      const high = r.Trigger.v > 0 || (!r.Trigger.contract && r.Gate.v > 0);
      o.End.v = 0;
      if (high && (!s.high || r.Gate.attack || (local && host.attack))) trigger();
      s.high = high;
      let l = 0,
        b = 0;
      if (s.playing) {
        const { left, right, rate } = s.buffer,
          len = left.length;
        const hold = !p.Mode || r.Gate.v > 0 || !r.Gate.contract;
        if (!hold && !s.released) {
          s.released = true;
          if (key === "grand") {
            s.damper = asset("release", clamp(Math.round((s.note - 26) / 15), 0, 5));
            s.tail = 0;
          }
        }
        s.env = hold
          ? Math.min(1, s.env + 1000 / Math.max(1, sr * p.Attack))
          : Math.max(0, s.env - 1000 / (sr * p.Release));
        const gain = s.env * s.velocity * p.Gain;
        const speed =
          (((p.Reverse ? -1 : 1) * Math.max(0.001, r.Rate.v)) / sr) * 2 ** (p.Fine / 1200);
        const delta =
          rate * speed * 2 ** (((r.Pitch.v - (s.mapped ? s.root : p.Root)) * p.Tracking) / 12);
        const fade =
          p.Mode === 2 && hold ? Math.min((s.hi - s.lo) * 0.45, rate * p.Crossfade * 0.001) : 0;
        const distance = p.Reverse ? s.cursor - s.lo : s.hi - s.cursor;
        l = cubic(left, s.cursor, s.lo, s.hi);
        b = cubic(right, s.cursor, s.lo, s.hi);
        if (fade && distance < fade) {
          const x = 1 - distance / fade,
            t = clamp(p.Reverse ? s.hi - 1 - x * fade : s.lo + x * fade, s.lo, s.hi - 1);
          l += (cubic(left, t, s.lo, s.hi) - l) * x;
          b += (cubic(right, t, s.lo, s.hi) - b) * x;
        }
        if (s.blend) {
          const a = s.alt,
            t = s.altCursor;
          if (t >= 0 && t < a.left.length) {
            l += (cubic(a.left, t, 0, a.left.length) - l) * s.blend;
            b += (cubic(a.right, t, 0, a.left.length) - b) * s.blend;
            s.altCursor += speed * a.rate * 2 ** (((r.Pitch.v - s.altRoot) * p.Tracking) / 12);
          }
        }
        l *= gain;
        b *= gain;
        o.Position.v = s.cursor / len;
        s.cursor += delta;
        if (s.cursor >= s.hi || s.cursor < s.lo || !s.env) {
          if (p.Mode === 2 && hold) {
            s.cursor = clamp(p.Reverse ? s.hi - 1 - fade : s.lo + fade, s.lo, s.hi - 1);
            if (s.blend) s.altCursor = (s.cursor / len) * s.alt.left.length;
          } else {
            s.playing = false;
            o.End.v = 1;
          }
        }
      }
      if (s.damper) {
        const i = Math.floor(s.tail),
          g = p.Damper * p.Gain * s.velocity * 0.13;
        l += s.damper.left[i] * g;
        b += s.damper.right[i] * g;
        s.tail += s.damper.rate / sr;
        if (s.tail >= s.damper.left.length) s.damper = null;
      }
      l *= Math.sqrt(1 - p.Pan);
      b *= Math.sqrt(1 + p.Pan);
      o.Mono.v = o.Stereo.v = (l + b) / 2;
      o.Stereo.l = l;
      o.Stereo.r = b;
    };
  },
};
const drumDefaults = [450, 270, 150],
  drumScales = [450, 270, 90],
  drumMaxTimes = [1.45, 0.9, 0.28];
function drum(name: string, i: number) {
  const timeScale = drumScales[i],
    maxTime = drumMaxTimes[i];
  return {
    name,
    color: "#ffb486",
    description: "Triggered percussion voice with pitch sweep and decay.",
    inputs: { Trigger: inputs.Trigger, Pitch: inputs.Pitch, Velocity: inputs.Velocity },
    outputs: { Out: "audio" },
    defaults,
    pitched: true,
    params: {
      Tune: [-24, 24, 0, "st"],
      Decay: [10, 1500, drumDefaults[i], "ms"],
      Sweep: [0, 36, 0, "st"],
      Drive: [1, 8, 1, "×"],
    },
    prepare({ o, r, s, p, sr }: KernelContext) {
      let lastKey = Number.NaN,
        baseStep = 0;
      return () => {
        const high = r.Trigger.v > 0;
        if (high && !s.high) {
          s.age = s.phase = 0;
          s.velocity = r.Velocity.v;
        }
        s.high = high;
        const t = s.age,
          time = t < 3 ? (t * timeScale) / p.Decay : maxTime;
        if (!(t < 3) || time >= maxTime) {
          s.age = 3;
          o.Out.v = 0;
          return;
        }
        const key = r.Pitch.v - 36 + p.Tune;
        if (p.Sweep && t < 0.28) s.phase += 2 ** ((key + p.Sweep * Math.exp(-70 * t)) / 12) / sr;
        else {
          if (key !== lastKey) {
            lastKey = key;
            baseStep = 2 ** (key / 12) / sr;
          }
          s.phase += baseStep;
        }
        o.Out.v =
          Math.tanh(p.Drive * timbre(i, time, Math.random() * 2 - 1, s.phase / (time || 1))) *
          s.velocity;
        s.age += 1 / sr;
      };
    },
  };
}
export const percussion = {
  sampler,
  kick: drum("Kick", 0),
  snare: drum("Snare", 1),
  metal: drum("Metal", 2),
};
