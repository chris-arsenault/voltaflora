import type { Session, Patch, ModuleNode, Mapping } from "../engine/model";
import { stereoFx } from "../modules/stereoFx";
import { activeSources, isSourceChannel } from "../modules/summer";
import { faderPosition } from "../engine/values";
import { make, validate, types } from "../modules/modules";
import { project, preset } from "../engine/ensemble";
import {
  expectedSources,
  instrumentCount,
  verifyConsoleStructure,
  verifyExtraLayers,
} from "./multiInstrument";
export const mixer = (g: Patch) => g.nodes.find((n: ModuleNode) => n.t === "summer")!;
export const sends = (g: any) => mixer(g).channels.filter((k: any) => ["A", "B", "C"].includes(k));
export const strips = (g: Patch) => g.nodes.find((n: ModuleNode) => n.t === "strips")!;
export const boundary = (g: Patch, k: any, t: any) =>
  g.nodes.find((n: ModuleNode) => n.section === k && n.t === t)!;
const id = (t: any) => t + "_" + crypto.randomUUID().slice(0, 8);
export function addChannel(g: Patch, k?: any, source?: any, level: any = 1) {
  const m = mixer(g);
  if (!k) {
    let i = 1;
    while (m.channels.includes("In" + i)) i++;
    k = "In" + i;
  }
  if (m.channels.includes(k)) throw Error("Input already present");
  m.channels.push(k);
  const src = isSourceChannel(k) ? strips(g) : m;
  src.p[k + "Vol"] = faderPosition(level);
  src.p[k + "Pan"] = 0.5;
  if (source) g.wires.push([source, src.id + "." + k]);
  if (src !== m) g.wires.push([src.id + "." + k + "Dry", m.id + "." + k]);
  return k;
}
export function sendLinks(g: any, k: any) {
  const input = boundary(g, k, "sendin"),
    output = boundary(g, k, "sendout");
  return [
    ...activeSources(strips(g)).map((src) => ["strips." + src + k, input.id + "." + src]),
    [output.id + ".Out", "summer." + k],
  ];
}
export function reconnect(g: Patch, k: any) {
  for (const [src, dest] of sendLinks(g, k))
    if (!g.wires.some((w) => w[1] === dest)) g.wires.push([src, dest]);
}
// These ports are owned by the rack. Nonstandard legacy patches retain
// their editable sockets instead of silently losing a custom route.
export function normalSend(g: Patch, k: any) {
  return sendLinks(g, k).every(
    ([src, dst]) =>
      g.wires.some(([a, b]) => a === src && b === dst) &&
      g.wires.filter(([a]) => a === src).length === 1
  );
}
export function hasLocalMix(g: Patch) {
  return (
    mixer(g).channels.some((k: any) => k !== "Main" && k !== "Drums") ||
    g.wires.some(([s, t]) => t === "strips.Drums" && s !== "kit.Pair")
  );
}
const processors = new Set([...Object.keys(stereoFx), "delay", "echo", "filter", "fold"]);
function singlePath(g: Patch, src: any) {
  return (
    g.wires.filter(([a]) => a === src).length === 1 &&
    !g.mods.some((m: Mapping) => m.src === src || m.via === src)
  );
}
export function bridgeEffect(g: Patch, n: ModuleNode) {
  if (!processors.has(n.t)) return;
  const input = g.wires.filter(([, t]) => t.startsWith(n.id + "."));
  const output = g.wires.filter(([s]) => s.startsWith(n.id + "."));
  if (input.length !== 1 || output.length !== 1 || input[0][1] !== n.id + ".In") return;
  const [[src]] = input,
    [[out, dst]] = output;
  if (
    !singlePath(g, src) ||
    !singlePath(g, out) ||
    out !== n.id + (n.t === "echo" ? ".Wet" : ".Out")
  )
    return;
  if (g.mods.some((m: Mapping) => [m.src, m.via].some((k) => k?.startsWith(n.id + ".")))) return;
  const wires = g.wires.filter(([a, b]) => a !== out && b !== n.id + ".In").concat([[src, dst]]);
  try {
    validate({ ...g, wires });
    return [src, dst];
  } catch {
    return;
  }
}
function mainOutputDest(g: Patch): string {
  return g.nodes.some((x) => x.t === "instout") ? "instout.In" : "strips.Main";
}
export function insertEffect(g: Patch, n: ModuleNode) {
  if (!processors.has(n.t)) return;
  const k = n.section;
  const input = k && boundary(g, k, "sendin");
  const dest = k ? boundary(g, k, "sendout").id + ".In" : mainOutputDest(g);
  const edge = g.wires.find(([, t]) => t === dest);
  if (edge) {
    const upstream = g.nodes.find((x) => x.id === edge[0].split(".")[0]);
    if (!upstream || (upstream.section || "") !== (k || "") || !singlePath(g, edge[0])) return;
    const src = edge[0],
      out = n.id + (n.t === "echo" ? ".Wet" : ".Out");
    const wires = g.wires
      .filter((w) => w !== edge)
      .concat([
        [src, n.id + ".In"],
        [out, dest],
      ]);
    try {
      validate({ ...g, nodes: [...g.nodes, n], wires });
    } catch {
      return;
    }
    g.wires = wires;
    return true;
  }
  if (!k) return;
  if (g.nodes.some((x) => x.section === k && !["sendin", "sendout"].includes(x.t))) return;
  const def = types[n.t],
    accept = def.inputs.In || [];
  const port = accept.includes("stereo") ? "Stereo" : accept.includes("audio") ? "Mono" : null;
  const out = ["Wet", "Out", "Pair"].find((name) =>
    ["audio", "stereo"].includes(def.outputs[name])
  );
  if (!port || !out) return;
  if ("Mix" in n.p) n.p.Mix = 1;
  g.wires.push([input.id + "." + port, n.id + ".In"], [n.id + "." + out, dest]);
  return true;
}
export function addSend(
  g: Patch,
  initial = 0,
  effect = "syncdelay",
  key = ["A", "B", "C"].find((k) => !sends(g).includes(k))
) {
  if (key && (!["A", "B", "C"].includes(key) || sends(g).includes(key)))
    throw Error("Invalid or duplicate send");
  if (!key) throw Error("Three sends maximum");
  if (effect !== "empty" && !Object.hasOwn(stereoFx, effect)) throw Error("Unknown stereo effect");
  const input = make("sendin", id("sendin")),
    output = make("sendout", id("sendout"));
  input.section = output.section = key;
  g.nodes.push(input, output);
  if (effect !== "empty") {
    const fx = make(effect, id(effect));
    fx.section = key;
    insertEffect(g, fx);
    g.nodes.push(fx);
  }
  const channels = strips(g);
  const currentSources = activeSources(channels);
  channels.channels.push(key);
  for (const src of currentSources) {
    channels.p[src + "Send" + key] = src === "Main" ? Math.cbrt(initial) : 0;
  }
  addChannel(g, key);
  if (g.lockInit)
    g.locks.push(
      ...currentSources.map((src) => "strips." + src + "Send" + key),
      "summer." + key + "Vol",
      "summer." + key + "Pan"
    );
  reconnect(g, key);
  return key;
}
export function removeChannel(g: Patch, k: any) {
  const m = mixer(g);
  if (!m.channels.includes(k) || isSourceChannel(k)) return;
  const dead = new Set(g.nodes.filter((n) => n.section === k).map((n: ModuleNode) => n.id));
  const taps = new Set();
  if (sends(g).includes(k)) {
    const n = strips(g);
    n.channels = n.channels.filter((v: any) => v !== k);
    for (const src of activeSources(n)) {
      delete n.p[src + "Send" + k];
      taps.add("strips." + src + "Send" + k);
      taps.add("strips." + src + k);
    }
  }
  const removed = (key: string) =>
    taps.has(key) ||
    dead.has(key.split(".")[0]) ||
    key === "summer." + k + "Vol" ||
    key === "summer." + k + "Pan";
  m.channels.splice(m.channels.indexOf(k), 1);
  delete m.p[k + "Vol"];
  delete m.p[k + "Pan"];
  g.nodes = g.nodes.filter((n: ModuleNode) => !dead.has(n.id));
  g.wires = g.wires.filter(([a, b]) => b !== "summer." + k && !removed(a) && !removed(b));
  g.mods = g.mods
    .filter((a) => !removed(a.src) && !removed(a.dest))
    .map((a) => (a.via && removed(a.via) ? { ...a, via: "" } : a));
  for (const a of [...g.lanes, ...(g.loops || []).map((l: any) => l.lanes)])
    for (let i = a.length - 1; i >= 0; i--) if (removed(a[i].dest)) a.splice(i, 1);
  for (const gen of [g.generator, ...(g.generators || [])])
    for (const [key, v] of Object.entries<any>(gen || {})) if (removed(v)) delete gen[key];
  for (const key of Object.keys(g.limits || {})) if (removed(key)) delete g.limits[key];
  g.locks = g.locks.filter((k: any) => !removed(k));
}
export function sketch(g: any, echo = false): Session {
  project(g);
  if (g.layers.length > 3) throw Error("A project supports up to four instruments.");
  if (mixer(g)) {
    verify(g);
    return g;
  }
  g.format = 12;
  const main = g.nodes.find((n: ModuleNode) => n.t === "out");
  const m = make("summer");
  m.channels = [];
  g.nodes.push(make("kit"), { ...make("strips"), channels: [] }, m);
  addChannel(g, "Main", main && main.id + ".Pair", g.level ?? 1);
  addChannel(g, "Drums", "kit.Pair");
  if (echo) addSend(g);
  return g;
}
export function verify(g: Patch) {
  const m = mixer(g);
  const count = Array.isArray(g.layers) ? instrumentCount(g as Session) : 1;
  const expected = expectedSources(count);
  if (
    g.format !== 12 ||
    !m ||
    m.id !== "summer" ||
    g.nodes.filter((n: ModuleNode) => n.t === "summer").length !== 1 ||
    g.nodes.filter((n: ModuleNode) => n.t === "kit").length !== 1 ||
    !g.nodes.some((n: ModuleNode) => n.id === "kit" && n.t === "kit") ||
    g.nodes.some((n: ModuleNode) => n.t === "instout")
  )
    throw Error("Invalid sketch");
  const buses = sends(g);
  verifyConsoleStructure(g, m, buses, expected);
  for (const t of ["sendin", "sendout"]) {
    const nodes = g.nodes.filter((n: ModuleNode) => n.t === t)!;
    if (nodes.length !== buses.length || buses.some((k: any) => !boundary(g, k, t)))
      throw Error("Invalid send ports");
    if (
      t === "sendin" &&
      nodes.some((n) => JSON.stringify(activeSources(n)) !== JSON.stringify(expected))
    )
      throw Error("Invalid send ports");
  }
  for (const n of g.nodes)
    if (n.section && !sends(g).includes(n.section)) throw Error("Invalid send");
  validate(g);
  if (Array.isArray(g.layers) && g.layers.length > 0) verifyExtraLayers(g as Session);
}
export function bloom() {
  const g = preset("complex");
  g.name = "Daybreak";
  g.label = "Daybreak";
  g.settings.voices = 3;
  g.nodes = ["complex", "filter", "env", "vca"].map((t) => make(t));
  g.wires = [
    ["note.Pitch", "complex.Pitch"],
    ["note.Gate", "env.Gate"],
    ["complex.Out", "filter.In"],
    ["filter.Out", "vca.In"],
    ["env.Env", "vca.CV"],
  ];
  g.mods = [{ src: "note.Velocity", dest: "filter.Cutoff", depth: 0.4, curve: 1 }];
  g.notes[0] = [
    [0, 48, 2, 0.64],
    [3, 55, 1, 0.8],
    [4, 60, 2, 0.52],
    [6, 63, 1, 0.7],
    [8, 58, 3, 0.77],
    [12, 55, 1, 0.69],
    [14, 51, 1, 0.54],
  ];
  for (const sound of [3, 5, 4]) g.drums.push({ sound, hits: [], division: "1/16" });
  sketch(g);
  g.wires.push(["vca.Out", "strips.Main"]);
  addSend(g, 0.28);
  return g;
}

// A note-driven patch. Every note strikes the bank, the coin toss only
// decides whether to open the filter or shorten the resonant tail.
export function copperBells() {
  const g = bloom();
  g.label = g.name = "Copper Bells";
  g.nodes = g.nodes.filter((n: ModuleNode) => !["complex", "env", "vca"].includes(n.t));
  g.wires = g.wires.filter(
    ([s, t]) =>
      !["complex", "env", "vca", "filter"].some(
        (id) => s.startsWith(id + ".") || t.startsWith(id + ".")
      )
  );
  const shift = make("turing"),
    coin = make("bernoulli"),
    shape = make("slope"),
    bank = make("resonator");
  const filter = g.nodes.find((n: ModuleNode) => n.t === "filter"),
    delay = g.nodes.find((n: ModuleNode) => n.t === "syncdelay");
  g.nodes.unshift(shift, coin, shape, bank);
  Object.assign(shift.p, { Change: 0.18, Range: 0.58 });
  Object.assign(coin.p, { Chance: 0.69 });
  Object.assign(shape.p, { Rise: 0.22, Fall: 0.63, Bend: 0.32 });
  Object.assign(bank.p, { Ring: 0.62, Shape: 0.16, Mix: 1, Damp: 0.19 });
  Object.assign(filter!.p, { Mode: 1, Drive: 0.36, Bias: 0.53, Cutoff: 0.58, Res: 0.24 });
  Object.assign(delay!.p, { Type: 0.5, Age: 0.48, Feedback: 0.48, Cross: 0.81 });
  strips(g).p.MainSendA = 0.76;
  g.wires.push(
    ["note.Trigger", "turing.Clock"],
    ["note.Gate", "bernoulli.In"],
    ["bernoulli.A", "slope.Trig"],
    ["note.Pitch", "resonator.Pitch"],
    ["note.Trigger", "resonator.Strike"],
    ["resonator.Out", "filter.In"],
    ["filter.Out", "strips.Main"]
  );
  g.mods = [
    { src: "turing.CV", dest: "resonator.Shape", depth: 0.19, curve: 1, slew: 28 },
    { src: "bernoulli.B", dest: "resonator.Damp", depth: 0.45, curve: 1, slew: 6 },
    { src: "slope.Out", via: "note.Velocity", dest: "filter.Cutoff", depth: 0.32, curve: 1 },
    { src: "note.Velocity", dest: "filter.Drive", depth: 0.24, curve: 1 },
  ];
  return g;
}
