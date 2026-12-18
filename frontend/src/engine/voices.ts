import type { Patch, ModuleNode, Mapping, KernelContext } from "./model";
// Cardinality belongs to the graph, independent of the signal's musical type.
import { extensions } from "../modules/extensions";
export const reductions: Record<string, [string, string, string, string[], string]> = {
  excite: [
    "Voice Exciter",
    "audio",
    "excitation",
    ["Lane array"],
    "Send each voice to a distinct oscillator on a shared Mycelium. Patch Out to Voices.",
  ],
  triggermerge: [
    "Trigger Merge",
    "trigger",
    "trigger",
    ["Any"],
    "Combine trigger pulses across lanes.",
  ],
  voicecount: [
    "Voice Count",
    "gate",
    "integer",
    ["High lanes"],
    "Count the high gates. Unison lanes count separately.",
  ],
  collect: [
    "Chord Collector",
    "pitch",
    "notes",
    ["Held"],
    "Collect held pitches with velocity and start order. Unison copies share one entry.",
  ],
  stereosum: [
    "Stereo Sum",
    "stereo",
    "stereo",
    ["Equal power", "Average", "Sum"],
    "Combine parallel stereo lanes, preserving both channels.",
  ],
  voicesum: [
    "Voice Sum",
    "audio",
    "audio",
    ["Equal power", "Average", "Sum"],
    "Mix all lanes including release tails. Equal power divides by √N.",
  ],
  voiceselect: [
    "Voice Select",
    "pitch",
    "pitch",
    ["Highest", "Lowest", "Newest", "Oldest", "Index"],
    "Pick a held voice by note pitch or age. Index reads a fixed lane. Output retains the input type.",
  ],
  voicereduce: [
    "Voice Reduce",
    "cv",
    "cv",
    ["Mean", "Maximum", "Minimum", "Sum", "RMS"],
    "Combine control values from held notes or all allocated lanes.",
  ],
  gatereduce: [
    "Gate Reduce",
    "gate",
    "gate",
    ["Any", "All", "Threshold"],
    "Open when any, all, or at least the requested number of lanes are high.",
  ],
};
export const domains = ["pitch", "velocity", "gate", "trigger", "cv", "audio"];
export const isBoundary = (n: ModuleNode) => Object.hasOwn(reductions, n.t);
export const voiceModules = Object.fromEntries(
  Object.entries(reductions).map(([key, [name, input, output, , description]]) => [
    key,
    {
      name,
      inputs: { In: key === "voicereduce" ? ["cv", "velocity"] : [input] },
      outputs: { Out: output },
      params: {},
      color: "#ffd083",
      description,
      prepare: reducer,
    },
  ])
);
export function signature(n: ModuleNode, d: any) {
  if (d.signature) return d.signature(n, d);
  if (n.t !== "voiceselect") return d;
  const type = n.domain ?? "pitch";
  return { ...d, inputs: { In: [type] }, outputs: { Out: type } };
}
export function dependencies(g: Patch) {
  return [
    ...g.wires,
    ...g.mods.flatMap((m: Mapping) =>
      m.via
        ? [
            [m.src, m.dest],
            [m.via, m.dest],
          ]
        : [[m.src, m.dest]]
    ),
  ];
}
export const owner = (k: string) => k.split(".")[0];
export function polyPort(poly: any, key: string) {
  const id = owner(key);
  return poly.has(id) && !poly.single?.has(key);
}
export function resolve(g: Patch) {
  const poly = Object.assign(new Set(["note"]), { single: new Set<string>() }),
    nodes = new Map(),
    edges = dependencies(g);

  for (const n of g.nodes) {
    if (
      ["summer", "strips", "sendin", "sendout", "kit", "instout"].includes(n.t) &&
      n.scope === "voice"
    )
      throw Error("This module runs once after summation.");
    const def = extensions[n.t];
    for (const k of def?.sharedOutputs || []) poly.single.add(n.id + "." + k);
    if (def?.global && n.scope === "voice") throw Error("Clock has project scope");
    if (def?.perVoice && n.scope === "shared") throw Error("This module requires voice lanes");
    if (def?.perVoice) poly.add(n.id);
    nodes.set(n.id, n);
    if (!["auto", "voice", "shared"].includes(n.scope ?? "auto"))
      throw Error("Invalid voice scope");
    if (isBoundary(n)) {
      if (
        n.scope === "voice" ||
        !reductions[n.t][3][n.method ?? 0] ||
        !Number.isInteger(n.method ?? 0) ||
        !domains.includes(n.domain ?? "pitch") ||
        !Number.isInteger(n.index ?? 1) ||
        (n.index ?? 1) < 1 ||
        (n.index ?? 1) > 32
      )
        throw Error("Invalid reduction settings");
    } else if (n.t === "clip" || n.scope === "voice") poly.add(n.id);
    if (n.t === "clip" && n.scope === "shared") throw Error("Clip supplies per-voice notes");
    if (
      n.local &&
      (!["osc", "complex", "terrain"].includes(n.t) ||
        ![1, 2, 3, 4, 5, 6, 7, 8].includes(n.local.count) ||
        !Number.isFinite(n.local.cents) ||
        n.local.cents < 0 ||
        n.local.cents > 100)
    )
      throw Error("Invalid oscillator unison");
  }
  // Least fixed point, including feedback components and depth modulation.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [src, dest] of edges) {
      const id = owner(dest),
        n = nodes.get(id);
      if (!n || !polyPort(poly, src) || isBoundary(n)) continue;
      if (["summer", "strips", "sendin", "sendout", "kit", "instout"].includes(n.t)) {
        if (g.wires.some(([a, b]) => a === src && b === dest)) continue;
        throw Error("Reduce per-voice modulation before mapping a shared control.");
      }
      if (extensions[n.t]?.sharedInputs?.includes(dest.split(".")[1]))
        throw Error("This input requires a shared signal. Reduce voices first.");
      if (poly.has(id)) continue;
      if (n.scope === "shared")
        throw Error(dest + " needs a shared signal. Insert a voice reducer or select Auto.");
      poly.add(id);
      changed = true;
    }
  }
  return poly;
}

function reducer({ o, n, family, host, r }: KernelContext) {
  const source = family?.inputs.get(n.id + ".In");
  if (n.t === "excite" || n.t === "collect") o.Out.data = new Float32Array(32);
  if (n.t === "collect") {
    o.Out.velocities = new Float32Array(32);
    o.Out.ages = new Float64Array(32);
  }
  if (!source || !polyPort(family.poly, source))
    return () => {
      o.Out.v = r.In.v;
      if (n.t === "stereosum") {
        o.Out.l = r.In.l;
        o.Out.r = r.In.r;
      }
      if (n.t === "excite" || n.t === "collect") {
        o.Out.v = source ? 1 : 0;
        o.Out.data[0] = r.In.v;
        if (n.t === "collect") o.Out.velocities[0] = 1;
      }
    };
  const voices = family.stacks,
    method = n.method ?? 0,
    index = (n.index ?? 1) - 1;
  // Stacks are fully bound by the time the first sample runs.
  return () => {
    const size = family.size;
    let x = 0,
      count = 0,
      best = 0,
      left = 0,
      right = 0;
    if (n.t === "voiceselect") o.Out.selected = -1;
    if (n.t === "voiceselect" && method === 4) {
      o.Out.selected = index < size ? index : -1;
      o.Out.v = index < size ? voices[index].signals[source].v : 0;
      return;
    }
    for (let i = 0; i < size; i++) {
      const h = voices[i],
        v = h.signals[source].v;
      if (n.t === "stereosum") {
        left += h.signals[source].l || 0;
        right += h.signals[source].r || 0;
        continue;
      }
      if (n.t === "excite") {
        o.Out.data[count++] = v;
        continue;
      }
      if (n.t === "collect") {
        if (!h.copy && h.performance.bus.Gate.v) {
          o.Out.ages[count] = h.started;
          o.Out.velocities[count] = h.performance.bus.Velocity.v;
          o.Out.data[count++] = v;
        }
        continue;
      }
      if (n.t === "voicesum") {
        x += v;
        continue;
      }
      if (n.t === "triggermerge" || n.t === "voicecount") {
        if (v > 0) count++;
        continue;
      }
      if (n.t === "gatereduce") {
        if (v > 0) count++;
        continue;
      }
      if (!h.performance.bus.Gate.v && (n.t === "voiceselect" || !n.all)) continue;
      if (n.t === "voiceselect") {
        const key = method < 2 ? h.performance.bus.Pitch.v : h.started;
        if (!count || (method % 2 ? key < best : key > best)) {
          best = key;
          x = v;
          o.Out.selected = i;
        }
      } else if (method === 1) x = count ? Math.max(x, v) : v;
      else if (method === 2) x = count ? Math.min(x, v) : v;
      else x += method === 4 ? v * v : v;
      count++;
    }
    if (n.t === "excite" || n.t === "collect" || n.t === "voicecount") x = count;
    if (n.t === "triggermerge") x = +(count > 0);
    if (n.t === "stereosum") {
      const div = method === 0 ? Math.sqrt(size) : method === 1 ? size : 1;
      o.Out.l = left / div;
      o.Out.r = right / div;
      x = (left + right) / 2 / div;
    }
    if (n.t === "voicesum") x /= method === 0 ? Math.sqrt(size) : method === 1 ? size : 1;
    if (n.t === "gatereduce") x = +(count >= (method === 0 ? 1 : method === 1 ? size : index + 1));
    if (n.t === "voicereduce" && count)
      x = method === 0 ? x / count : method === 4 ? Math.sqrt(x / count) : x;
    o.Out.v = x;
  };
}

// Local unison is contained inside one oscillator. Its FM and sync inputs
// are broadcast, and each of its output sockets carries a mixed signal.
export function oscillatorBank(d: any, ctx: any) {
  const { s, n, r, o } = ctx,
    count = n.local?.count ?? 1;
  if (count === 1) return d.prepare(ctx);
  const keys = Object.keys(o),
    bank: any[] = [],
    pitch = r.Pitch;
  s.copies ??= [];
  for (let i = 0; i < count; i++) {
    const off = (((2 * i) / (count - 1) - 1) * n.local.cents) / 100;
    const local =
      i === 0
        ? s
        : (s.copies[i] ??= { a: (s.a + i / count) % 1, b: 0, c: 0, z: 0, x: 1, y: 1, w: 15 });
    const outputs = Object.fromEntries(keys.map((k) => [k, { v: 0 }]));
    const p = { v: 0 };
    bank.push({
      p,
      off,
      outputs,
      tick: d.prepare({ ...ctx, s: local, o: outputs, r: { ...r, Pitch: p } }),
    });
  }
  return () => {
    for (let j = 0; j < keys.length; j++) o[keys[j]].v = 0;
    for (let i = 0; i < count; i++) {
      const b = bank[i];
      b.p.v = pitch.v + b.off;
      b.tick();
      for (let j = 0; j < keys.length; j++) o[keys[j]].v += b.outputs[keys[j]].v / count;
    }
  };
}
