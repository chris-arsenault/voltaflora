import type { Patch, ModuleNode, Session } from "../engine/model";
import { validateSequence } from "../sequencing/sequencing";
import { labels } from "../modules/tone";
import { canonicalSource } from "./migration";
// Commands bind to the same module registry, dynamic socket signatures and
// parameter scales as the rack. Identifiers in a recipe are local to its patch.
import { make, types, ports, actual, norm, generatorTypes } from "../modules/modules";
import { signature } from "../engine/voices";
import { divisions } from "../modules/stereoFx";
import { defaults } from "../engine/ensemble";
import { mixer, strips, addSend, addChannel, boundary } from "../library/sketch";
import { syncConsoleChannels } from "../library/instrumentRack";
import { isExtraChannel, isSourceChannel } from "../modules/summer";
import { blankRack, parseJSON, fields } from "./documents";
import { isBusLikeType, syncBusParams } from "../modules/patchUtilities";
import { roots } from "../engine/values";
import { checkRoute } from "../engine/bindings";

const json = JSON.stringify;
const builtins = ["kit", "strips", "summer", "sendin", "sendout", "instout", "fxin", "fxout"];
// Names a Set line may use in place of an index, by control unit.
export const choices: Record<string, any> = {
  ...labels,
  wave: ["Sine", "Saw", "Square", "Tri"],
  root: roots,
  scale: ["Major", "Minor", "Pent.", "Chrom."],
  division: divisions.map((v) => v.label),
};
export const literal = (s: string) => (s.startsWith('"') ? parseJSON(s) : s);
export function number(s: any) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(s) || !Number.isFinite(+s))
    throw Error("Expected a number, got " + s);
  return +s;
}
export function options(text: string, allowed: any) {
  if (!text) return {};
  const o = parseJSON(text);
  if (!o || typeof o !== "object" || Array.isArray(o))
    throw Error("Expected an object after “with”");
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw Error("Unknown option " + k);
  return o;
}
const extras = fields.patch.filter(
  (k) =>
    ![
      "name",
      "label",
      "nodes",
      "wires",
      "mods",
      "lanes",
      "settings",
      "generator",
      "track",
      "groups",
    ].includes(k)
);
export const nodeOptions = [
  "spectrum",
  "seq",
  "rackSlot",
  "bypass",
  "sample",
  "scope",
  "curve",
  "contour",
  "mode",
  "bend",
  "sync",
  "phase",
  "division",
  "local",
  "method",
  "domain",
  "index",
  "mini",
  "section",
  "bundle",
  "bundleName",
  "closed",
  "names",
  "points",
  "loop",
  "sustain",
  "behavior",
  "tuning",
  "edges",
  "pickup",
  "east",
  "west",
  "evolve",
  "all",
  "distribute",
  "carrier",
  "modWave",
  "topology",
  "back",
  "tune",
  "modTune",
  "analog",
  "text",
  "wide",
  "lanes",
  "desc",
  "comp",
];
const modOptions = [
  "curve",
  "via",
  "center",
  "span",
  "low",
  "high",
  "polarity",
  "slew",
  "transfer",
];
export function knobValue(d: any, v: any) {
  const [lo, hi, , unit, integer] = d;
  let x = literal(v);
  if (typeof x === "string" && x.endsWith(" normalized")) {
    const p = number(x.slice(0, -11));
    if (p < 0 || p > 1) throw Error("Normalized values run from 0 to 1");
    return p;
  }
  const index = choices[unit]?.findIndex(
    (s: string) => s.toLowerCase() === String(x).toLowerCase()
  );
  if (index >= 0) x = index;
  else if (["sendGain", "fader"].includes(unit) && /dB$/i.test(x))
    x = 10 ** (number(x.slice(0, -2).trim()) / 20);
  else if (["%", "sendGain"].includes(unit) && x.endsWith("%")) x = number(x.slice(0, -1)) / 100;
  else {
    if (unit && !["%", "fader", "sendGain"].includes(unit) && x.endsWith(unit))
      x = x.slice(0, -unit.length).trim();
    x = number(x);
  }
  if (x < lo || x > hi || (integer && !Number.isInteger(x)))
    throw Error(
      "Use " + (integer ? "a whole number " : "") + "from " + lo + " to " + hi + " " + (unit || "")
    );
  return norm(d, x);
}
function valueText(spec: any, p: any) {
  const x = actual(spec, p),
    s = Math.max(spec[0], Math.min(spec[1], +x.toPrecision(13)));
  if (Math.abs(norm(spec, x) - p) > 1e-12) return p + " normalized";
  return choices[spec[3]]?.[x] ?? (Math.abs(norm(spec, s) - p) < 1e-12 ? s : x);
}
function installSend(g: Patch, key: string, a: any, b: any) {
  addSend(g, 0, "empty", key);
  for (const [t, id] of [
    ["sendin", a],
    ["sendout", b],
  ]) {
    if (!id) continue;
    const n = boundary(g, key, t);
    if (
      !new RegExp("^" + t + "(?:_[a-f0-9]{8})?$").test(id) ||
      g.nodes.some((m) => n !== m && m.id === id)
    )
      throw Error("Invalid send port ID");
    g.wires = g.wires.map(
      (w) =>
        w.map((path: string) =>
          path.startsWith(n.id + ".") ? id + path.slice(n.id.length) : path
        ) as [string, string]
    );
    n.id = id;
  }
}
function resolveRackOutDest(isPure: boolean, isFx: boolean): string {
  if (isFx) return "fxout.In";
  return isPure ? "instout.In" : "strips.Main";
}

export function rackReader(g: Patch) {
  const isPure = g.nodes.some((n: ModuleNode) => n.t === "instout");
  const isFx = g.nodes.some((n: ModuleNode) => n.t === "fxout");
  const outDest = resolveRackOutDest(isPure, isFx);
  const names = new Map(g.nodes.map((n: ModuleNode) => [n.id, n]));
  const find = (id: string) => {
    if (!names.has(id)) throw Error("Unknown module " + id + ". Add it before using it.");
    return names.get(id)!;
  };
  const path = (s: string) => {
    if (s === "instrument") return outDest;
    if (isFx && (s === "effect" || s === "return")) return "fxout.In";
    const [id, port, ...tail] = s.split(".");
    if (!port || tail.length) throw Error("Expected module.port, got " + s);
    return (/^(note|pad[0-9]+|mainHeld|inst[2-4]Held)$/.test(id) ? id : find(id).id) + "." + port;
  };
  const socket = (s: string, side: string) => {
    const k = path(side === "outputs" ? canonicalSource(s) : s),
      table = ports(
        side === "outputs" ? { ...g, drums: { length: 32 }, layers: { length: 3 } } : g,
        side
      );
    if (!Object.hasOwn(table, k))
      throw Error(
        "Unknown " +
          side.slice(0, -1) +
          " " +
          s +
          ". Available on " +
          s.split(".")[0] +
          " — " +
          Object.keys(table)
            .filter((x) => x.startsWith(k.split(".")[0] + "."))
            .map((x) => x.split(".")[1])
            .join(", ")
      );
    return k;
  };
  return (line: string) => {
    let m;
    if ((m = /^Label (.+)$/i.exec(line))) g.label = literal(m[1]);
    else if ((m = /^(Voices|Unison) (\d+)$/i.exec(line))) g.settings[m[1].toLowerCase()] = +m[2];
    else if ((m = /^Voice (\w+) (.+)$/i.exec(line))) {
      if (![...Object.keys(defaults), "sleep"].includes(m[1]))
        throw Error("Unknown voice setting " + m[1]);
      g.settings[m[1]] = parseJSON(m[2]);
    } else if ((m = /^Send ([ABC])(?: (\w+) (\w+))?$/.exec(line))) {
      if (isPure || isFx) throw Error("Effect sends belong to the session mixer");
      installSend(g, m[1], m[2], m[3]);
      for (const [t, suffix] of [
        ["sendin", "in"],
        ["sendout", "out"],
      ]) {
        const n = boundary(g, m[1], t);
        names.set(n.id, n);
        names.set(m[1] + suffix, n);
      }
    } else if ((m = /^Channel (In[1-9]\d*)$/i.exec(line))) {
      if (isPure || isFx) throw Error("Mixer channels belong to the session mixer");
      addChannel(g, m[1]);
    } else if ((m = /^Add (\w+)(?: as ([a-z][\w-]*))?(?: in ([ABC]))?$/i.exec(line))) {
      const t = m[1],
        name = m[2] || t;
      if (!Object.hasOwn(types, t) || builtins.includes(t))
        throw Error("Unknown or reserved module " + t);
      if (
        names.has(name) ||
        ["note", "instrument", "effect", "return", "fxin", "fxout"].includes(name) ||
        /^[ABC](in|out)$/.test(name)
      )
        throw Error("Duplicate or reserved module name " + name);
      let id = new RegExp("^" + t + "_[0-9a-f]{8}$").test(name) ? name : t;
      for (let j = 1; g.nodes.some((n: ModuleNode) => n.id === id); j++)
        id = t + "_" + j.toString(16).padStart(8, "0");
      const n = make(t, id);
      if (name !== id) n.alias = name;
      if (m[3]) n.section = m[3];
      if (g.nodes.length >= 128) throw Error("The rack holds up to 128 modules");
      names.set(name, n);
      g.nodes.push(n);
    } else if ((m = /^Set (\S+) to (.+)$/i.exec(line))) {
      const k = socket(m[1], "params"),
        n = find(m[1].split(".")[0]);
      n.p[k.split(".")[1]] = knobValue(ports(g, "params")[k], m[2]);
    } else if ((m = /^Configure ([\w-]+)\.(\w+) (.+)$/i.exec(line))) {
      if (!nodeOptions.includes(m[2]) || m[2] === "section")
        throw Error("Unknown module option " + m[2]);
      const n = find(m[1]),
        value = parseJSON(m[3]);
      if (m[2] === "seq") {
        if (!n.seq || !value || typeof value !== "object" || Array.isArray(value))
          throw Error("Expected sequencer settings");
        for (const [k, v] of Object.entries<any>(value)) {
          if (!Object.hasOwn(n.seq, k)) throw Error("Unknown sequencer setting " + k);
          if (Array.isArray(n.seq[k]) && Array.isArray(v) && v.length <= n.seq[k].length)
            n.seq[k].splice(0, v.length, ...v);
          else n.seq[k] = v;
        }
        validateSequence(n);
      } else {
        n[m[2]] =
          m[2] === "comp" && typeof value === "string" && names.has(value)
            ? names.get(value)!.id
            : value;
        if (isBusLikeType(n.t) && m[2] === "lanes") syncBusParams(n);
      }
    } else if (/^Clear connections$/i.test(line)) g.wires = [];
    else if ((m = /^Connect (\S+) to (\S+)$/i.exec(line))) {
      const a = socket(m[1], "outputs"),
        b = socket(m[2], "inputs");
      if (g.wires.some((w) => w[1] === b)) throw Error("Already connected to " + m[2]);
      const type = ports({ ...g, drums: { length: 32 }, layers: { length: 3 } }, "outputs")[a],
        accept = ports(g, "inputs")[b];
      if (!accept.includes(type))
        throw Error(m[1] + " is " + type + ". " + m[2] + " accepts " + accept.join(" or ") + ".");
      g.wires.push([a, b]);
    } else if ((m = /^Map (\S+) to (\S+) by (\S+)(?: via (\S+))?(?: with (.+))?$/i.exec(line))) {
      const route = {
        curve: 1,
        ...options(m[5], modOptions),
        src: socket(m[1], "outputs"),
        dest: socket(m[2], "params"),
        depth: number(m[3]),
      };
      if (m[4]) route.via = socket(m[4], "outputs");
      else if (route.via) route.via = socket(route.via, "outputs");
      checkRoute(route);
      g.mods.push(route);
    } else if ((m = /^Automate (scratch )?(\S+) (Linear|Smooth|Step)( off)? (.+)$/.exec(line))) {
      const data = parseJSON(m[5]);
      g.lanes[m[1] ? 1 : 0].push({
        dest: socket(m[2], "params"),
        shape: m[3],
        on: !m[4],
        ...(Array.isArray(data) ? { points: data } : { points: data.points, motion: data.motion }),
      });
    } else if ((m = /^Generate (\w+) from (\S+)$/i.exec(line))) {
      if (!Object.hasOwn(generatorTypes, m[1])) throw Error("Unknown generator input " + m[1]);
      g.generator[m[1]] = socket(m[2], "outputs");
    } else if ((m = /^Rack (\w+) (.+)$/i.exec(line))) {
      if (!extras.includes(m[1])) throw Error("Unknown rack setting " + m[1]);
      g[m[1]] = parseJSON(m[2]);
    } else if ((m = /^Group (.+)$/i.exec(line))) {
      const group = parseJSON(m[1]);
      group.nodes = group.nodes.map((n: ModuleNode) => ({ ...make(n.t, n.id), ...n }));
      g.groups.push(group);
    } else return false;
    return true;
  };
}
const same = (a: any, b: any) => json(a) === json(b);
function buildRackReference(g: Patch, isPure: boolean, isFx = false): Session {
  const ref = blankRack();
  if (isFx) {
    ref.nodes = [make("fxin", "fxin"), make("fxout", "fxout")];
    ref.wires = [];
    return ref;
  }
  if (isPure) {
    ref.nodes = [make("instout", "instout")];
    ref.wires = [];
    return ref;
  }
  const srcList = strips(g)?.sources as string[] | undefined;
  if (Array.isArray(srcList) && srcList.length > 2) {
    ref.layers = Array.from({ length: srcList.length - 2 }, () => ({}) as Session);
    syncConsoleChannels(ref);
  }
  return ref;
}

export function writeRack(g: Patch, keepIds = false) {
  const isPure = g.nodes.some((n: ModuleNode) => n.t === "instout");
  const isFx = g.nodes.some((n: ModuleNode) => n.t === "fxout");
  const out = [],
    ref = buildRackReference(g, isPure, isFx);
  if (g.label !== g.name) out.push("Label " + json(g.label));
  for (const [k, v] of Object.entries<any>(g.settings)) {
    if (k === "voices") {
      if (!isFx || v !== 1) out.push("Voices " + v);
    } else if (k === "unison") {
      if (!isFx || v !== 1) out.push("Unison " + v);
    } else if (defaults[k] !== v) out.push("Voice " + k + " " + json(v));
  }
  const locks = g.nodes.flatMap((n: ModuleNode) =>
    Object.keys(n.p)
      .filter(
        (k) =>
          ["out", "summer", "strips"].includes(n.t) ||
          ["Tune", "Fine", "Octave", "Root", "Transpose"].includes(k)
      )
      .map((k) => n.id + "." + k)
  );
  const customLocks = g.lockInit && !same([...locks].sort(), [...g.locks].sort());
  // Free-standing patches can use short, readable names. Keep permanent
  // identities when a second graph or saved state refers to those exact IDs.
  keepIds =
    keepIds ||
    customLocks ||
    g.generators?.length ||
    g.variations?.length ||
    g.limits ||
    g.loops?.some((l: any) => l.lanes.length);
  const nick = new Map(),
    used = new Set([
      ...builtins,
      "instrument",
      "note",
      "Ain",
      "Bin",
      "Cin",
      "Aout",
      "Bout",
      "Cout",
    ]);
  if (!keepIds)
    for (const n of g.nodes) {
      if (builtins.includes(n.t)) continue;
      let name = n.alias || n.t;
      for (let i = 2; used.has(name); i++) name = n.t + i;
      used.add(name);
      nick.set(n.id, name);
    }
  for (const k of isPure || isFx ? [] : mixer(g).channels) {
    if (isSourceChannel(k)) continue;
    if (isExtraChannel(k)) {
      addChannel(ref, k);
      out.push("Channel " + k);
      continue;
    }
    const a = boundary(g, k, "sendin").id,
      b = boundary(g, k, "sendout").id;
    out.push("Send " + k + (keepIds ? " " + a + " " + b : ""));
    installSend(ref, k, a, b);
    nick.set(a, k + "in");
    nick.set(b, k + "out");
  }
  const path = (x: string) => {
    const [id, k] = x.split(".");
    return x === "strips.Main" || x === "instout.In"
      ? "instrument"
      : (nick.get(id) || id) + "." + k;
  };
  // Implicit mixer and send modules are created before the user modules.
  for (const n of [...g.nodes].sort(
    (a, b) =>
      Number(builtins.includes(b.t)) - Number(builtins.includes(a.t)) ||
      Number(b.t === "compin") - Number(a.t === "compin")
  )) {
    const base = ref.nodes.find((a) => a.id === n.id) || make(n.t);
    const alias = nick.get(n.id) || n.id;
    if (!builtins.includes(n.t))
      out.push(
        "Add " + n.t + (n.t === alias ? "" : " as " + alias) + (n.section ? " in " + n.section : "")
      );
    for (const key of nodeOptions)
      if (key !== "section" && n[key] !== undefined && !same(n[key], base[key])) {
        const val = key === "comp" ? nick.get(n[key]) || n[key] : n[key];
        out.push("Configure " + alias + "." + key + " " + json(val));
      }
    const param = signature(n, types[n.t]).params;
    for (const [key, v] of Object.entries<any>(n.p))
      if (v !== base.p[key])
        out.push("Set " + alias + "." + key + " to " + valueText(param[key], v));
  }
  out.push("");
  const wired = ref.wires.every(([a, b]) => g.wires.some(([x, y]) => x === a && y === b));
  if (!wired) out.push("Clear connections");
  for (const [a, b] of g.wires)
    if (!wired || !ref.wires.some(([x, y]) => a === x && b === y))
      out.push("Connect " + path(a) + " to " + path(b));
  for (const { src, dest, depth, via, ...other } of g.mods) {
    if (other.curve === 1) delete (other as Partial<import("../engine/model").Mapping>).curve;
    out.push(
      "Map " +
        path(src) +
        " to " +
        path(dest) +
        " by " +
        depth +
        (via ? " via " + path(via) : "") +
        (Object.keys(other).length ? " with " + json(other) : "")
    );
  }
  for (const [i, lanes] of g.lanes.entries())
    for (const l of lanes)
      out.push(
        "Automate " +
          (i ? "scratch " : "") +
          path(l.dest) +
          " " +
          l.shape +
          (l.on ? "" : " off") +
          " " +
          json(l.motion ? { points: l.points, motion: l.motion } : l.points)
      );
  for (const [k, v] of Object.entries<any>(g.generator || {}))
    if (v) out.push("Generate " + k + " from " + path(v));
  for (const key of extras) {
    if (key === "locks" || key === "lockInit") continue;
    if (g[key] !== undefined && !same(g[key], ref[key]))
      out.push("Rack " + key + " " + json(g[key]));
  }
  if (customLocks) out.push("Rack locks " + json(g.locks), "Rack lockInit true");
  for (const sub of g.groups) {
    const nodes = sub.nodes.map((n: ModuleNode) => {
      const base = make(n.t),
        item: Record<string, any> = { t: n.t, id: n.id };
      for (const [k, v] of Object.entries<any>(n)) if (!same(v, base[k])) item[k] = v;
      return item;
    });
    out.push("Group " + json({ ...sub, nodes }));
  }
  return out;
}
