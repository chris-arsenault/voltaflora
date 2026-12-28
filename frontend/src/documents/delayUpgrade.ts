import type { Lane, ModuleNode, Patch } from "../engine/model";
import { clamp } from "../engine/values";
import { make } from "../modules/modules";
import { nameAllocator, renameLanes, renameModules } from "../modules/moduleNames";

// `delay` replaced `syncdelay` and `echo`. The API converts stored items by the
// same rules in `delay_upgrade.rs`, and both are tested on one pair of texts.

interface Rules {
  ports: Record<string, string>;
  /** Offset and factor that turn an old control position into a new one. */
  scales: Record<string, [number, number]>;
  options: Record<string, unknown>;
  /** Used unless a stereo cable already selects the same thing. */
  monoOptions?: Record<string, unknown>;
  /** Old defaults that differ from those of `delay`. */
  defaults: Record<string, number>;
}

const RULES: Record<string, Rules> = {
  syncdelay: {
    ports: { Left: "Division", Right: "DivisionR", Out: "Pair" },
    scales: { Feedback: [0, 0.94] },
    options: { sync: true },
    monoOptions: { mode: "Split" },
    defaults: { Feedback: 0.4, Mix: 0.32 },
  },
  echo: {
    ports: { Wet: "Pair" },
    scales: {
      Feedback: [0, 0.94],
      Time: [10 / 890, 930 / 890],
      Tone: [0, Math.log(18000 / 150) / Math.log(20000 / 150)],
    },
    options: { mode: "Linked" },
    defaults: { Time: 300, Feedback: 0.35, Cross: 1, Tone: 7200, Mix: 1 },
  },
};
const LONGEST_TIME = 900;

interface Renamed {
  name: string;
  rules: Rules;
}
type Names = Map<string, Renamed>;

const rulesFor = (kind: string) => (Object.hasOwn(RULES, kind) ? RULES[kind] : undefined);

function namesIn(modules: { t: string; id: string }[]): Names {
  const allocate = nameAllocator(modules.map((m) => m.id));
  const names: Names = new Map();
  for (const { t, id } of modules) {
    const rules = rulesFor(t);
    if (!rules) continue;
    const automatic = id.startsWith(t) && /^\d*$/.test(id.slice(t.length));
    names.set(id, { name: automatic ? allocate("delay") : id, rules });
  }
  return names;
}

function scaled(rules: Rules, control: string, position: number): number {
  const [offset, factor] = rules.scales[control] ?? [0, 1];
  return offset + factor * position;
}

function scaleOf(path: string, names: Names) {
  const [module, control] = path.split(".");
  const rules = names.get(module)?.rules;
  return rules?.scales[control] ? { rules, control } : undefined;
}

const depthIn = (rules: Rules, control: string, depth: number) =>
  depth * (scaled(rules, control, 1) - scaled(rules, control, 0));

function rescaleSet(line: string, path: string, value: string, names: Names): string {
  const scale = scaleOf(path, names);
  if (!scale) return line;
  if (value.endsWith(" normalized")) {
    const position = scaled(scale.rules, scale.control, +value.slice(0, -11));
    return `Set ${path} to ${Math.min(position, 1)} normalized`;
  }
  const tooLong = scale.control === "Time" && parseFloat(value) > LONGEST_TIME;
  return tooLong ? `Set ${path} to ${LONGEST_TIME}` : line;
}

function rescaleLane(line: string, path: string, names: Names): string {
  const scale = scaleOf(path, names);
  const at = line.search(/[[{]/);
  if (!scale || at < 0) return line;
  const data = JSON.parse(line.slice(at));
  for (const point of Array.isArray(data) ? data : data.points)
    point[1] = scaled(scale.rules, scale.control, point[1]);
  return line.slice(0, at) + JSON.stringify(data);
}

/** Saved settings of a rack, listed by module and then by control. */
type Snapshot = Record<string, Record<string, number>>;

function renameSnapshot(snapshot: Snapshot, names: Names): Snapshot {
  const next = Object.entries(snapshot).map(([module, controls]) => {
    const renamed = names.get(module);
    if (!renamed) return [module, controls];
    const { name, rules } = renamed;
    const moved = Object.entries(controls).map(([key, position]) => [
      rules.ports[key] ?? key,
      scaled(rules, key, position),
    ]);
    return [name, Object.fromEntries(moved)];
  });
  return Object.fromEntries(next);
}

function rescale(line: string, names: Names): string {
  const words = line.split(" ");
  if (words[0] === "Set") return rescaleSet(line, words[1], words.slice(3).join(" "), names);
  if (words[0] === "Map") {
    const scale = scaleOf(words[3], names);
    if (scale) words[5] = String(depthIn(scale.rules, scale.control, +words[5]));
    return words.join(" ");
  }
  if (line.startsWith("Rack variations ")) {
    const snapshots: Snapshot[] = JSON.parse(line.slice(16));
    return "Rack variations " + JSON.stringify(snapshots.map((s) => renameSnapshot(s, names)));
  }
  if (words[0] !== "Automate") return line;
  return rescaleLane(line, words[1] === "scratch" ? words[2] : words[1], names);
}

function renamePath(path: string, names: Names): string {
  const [module, port] = path.split(".");
  const renamed = names.get(module);
  if (!renamed || port === undefined) return path;
  return renamed.name + "." + (renamed.rules.ports[port] ?? port);
}

/** Reads `Add type`, `Add type as name` and either one with ` in A` after it. */
function added(line: string) {
  const [verb, t, ...rest] = line.split(" ");
  if (verb !== "Add" || !t) return null;
  const id = rest[0] === "as" ? rest[1] : t;
  const bus = rest.slice(rest[0] === "as" ? 2 : 0).join(" ");
  return { t, id, bus: bus && " " + bus };
}

function upgradeLine(line: string, names: Names): string {
  const module = added(line);
  if (module) {
    const name = rulesFor(module.t) && names.get(module.id)?.name;
    if (!name) return line;
    return "Add delay" + (name === "delay" ? "" : " as " + name) + module.bus;
  }
  return rescale(line, names)
    .split(/([^\w.-])/)
    .map((word) => renamePath(word, names))
    .join("");
}

// These socket names always carry stereo.
const STEREO_SOCKET = /\.(Stereo|Pair)$/;
const optionsFor = (rules: Rules, stereo: boolean) =>
  stereo ? rules.options : { ...rules.options, ...rules.monoOptions };

function addedSettings(lines: string[], names: Names): string[] {
  const out: string[] = [];
  for (const [old, { name, rules }] of names) {
    const stereo = lines.some((line) => {
      const [verb, from, , to] = line.split(" ");
      return verb === "Connect" && to === old + ".In" && STEREO_SOCKET.test(from);
    });
    for (const [key, value] of Object.entries(optionsFor(rules, stereo)))
      out.push(`Configure ${name}.${key} ${JSON.stringify(value)}`);
    for (const [key, value] of Object.entries(rules.defaults))
      if (!lines.some((l) => l.startsWith(`Set ${old}.${key} to `)))
        out.push(`Set ${name}.${key} to ${value}`);
  }
  return out;
}

const RACK_START = /^(Voltaflora |Patch |Alternate |Instrument |Pad |Kit bus |Sketch )/;
// Rows of the sequence start with the same words as racks do.
const AFTER_SEQUENCE = /^(Pad .*"name"|Kit bus )/;
const RIG_SECTION_START = /^(?:Bench|Transition|State|Cue|Layer)(?:\s|$)/i;

function sectionEnd(lines: string[], start: number, sequence: boolean): number {
  const next = sequence ? AFTER_SEQUENCE : RACK_START;
  const end = lines.findIndex((line, i) => i > start && next.test(line));
  return end < 0 ? lines.length : end;
}

function splitRigSuffix(rawLines: string[]): [string[], string[]] {
  const rigStart = rawLines.findIndex((line) => RIG_SECTION_START.test(line.trim()));
  if (rigStart < 0) return [rawLines.map((line) => line.trim()), []];
  return [rawLines.slice(0, rigStart).map((line) => line.trim()), rawLines.slice(rigStart)];
}

/** Rewrites agent text. Text without the old modules comes back unchanged. */
export function upgradeDelayText(text: string): string {
  const [lines, rigTail] = splitRigSuffix(text.split(/\r?\n/));
  if (!lines.some((line) => rulesFor(added(line)?.t ?? ""))) return text;
  const out: string[] = [];
  let mainNames: Names = new Map();
  for (let start = 0, end; start < lines.length; start = end) {
    const sequence = lines[start].startsWith("Sketch ");
    end = sectionEnd(lines, start, sequence);
    const section = lines.slice(start, end);
    if (sequence) {
      out.push(...section.map((line) => upgradeLine(line, mainNames)));
      continue;
    }
    const names = namesIn(section.map(added).filter((m) => m !== null));
    const lastAdd = section.findLastIndex((line) => line.startsWith("Add "));
    section.forEach((line, i) => {
      out.push(upgradeLine(line, names));
      if (i === lastAdd) out.push(...addedSettings(section, names));
    });
    // The sequence plays the main patch, so its automation uses those names.
    if (/^(Voltaflora|Patch) /.test(lines[start])) mainNames = new Map([...mainNames, ...names]);
  }
  return [...out, ...rigTail].join("\n");
}

function upgradeNode(n: ModuleNode, rules: Rules, stereo: boolean): void {
  const fresh = make("delay", n.id);
  const { p } = fresh;
  for (const [key, position] of Object.entries(n.p))
    p[rules.ports[key] ?? key] = clamp(scaled(rules, key, position), 0, 1);
  Object.assign(n, optionsFor(rules, stereo), { t: "delay", p });
}

function upgradeLane(lane: Lane, names: Names): void {
  const scale = scaleOf(lane.dest, names);
  if (scale)
    for (const point of lane.points) point[1] = scaled(scale.rules, scale.control, point[1]);
  lane.dest = newPath(lane.dest, names);
}

function newPath(path: string, names: Names): string {
  const [module, port] = path.split(".");
  return module + "." + (names.get(module)?.rules.ports[port] ?? port);
}

function upgradeMappings(patch: Patch, names: Names): void {
  for (const m of patch.mods ?? []) {
    const scale = scaleOf(m.dest, names);
    if (scale) m.depth = depthIn(scale.rules, scale.control, m.depth);
    m.dest = newPath(m.dest, names);
    m.src = newPath(m.src, names);
    if (m.via) m.via = newPath(m.via, names);
  }
}

function upgradeSettings(patch: Patch, names: Names): void {
  if (Array.isArray(patch.locks))
    patch.locks = patch.locks.map((path: string) => newPath(path, names));
  if (patch.limits)
    patch.limits = Object.fromEntries(
      Object.entries(patch.limits).map(([path, limit]) => [newPath(path, names), limit])
    );
}

function upgradeNodes(patch: Patch, names: Names): void {
  for (const n of patch.nodes) {
    const rules = names.get(n.id)?.rules;
    const cable = patch.wires?.find(([, to]) => to === n.id + ".In")?.[0] ?? "";
    if (rules) upgradeNode(n, rules, STEREO_SOCKET.test(cable));
  }
}

const allLanes = (patch: Patch): Lane[] =>
  [...(patch.lanes ?? []), ...(patch.loops ?? []).map((l: { lanes: Lane[] }) => l.lanes)].flat();

/** Replaces the old modules in a patch. Returns a function that does so in lanes stored elsewhere. */
export function upgradeDelayModules(patch: Patch | undefined): (lanes?: Lane[]) => void {
  if (!patch) return () => {};
  for (const group of patch.groups ?? []) upgradeDelayModules(group);
  const names = namesIn(patch.nodes ?? []);
  if (!names.size) return () => {};
  const ids = new Map([...names].map(([old, { name }]) => [old, name]));
  upgradeNodes(patch, names);
  patch.wires = (patch.wires ?? []).map(([a, b]) => [newPath(a, names), b]);
  upgradeMappings(patch, names);
  for (const lane of allLanes(patch)) upgradeLane(lane, names);
  upgradeSettings(patch, names);
  const variations = patch.variations?.map((s: Snapshot) => renameSnapshot(s, names));
  renameModules(patch, ids);
  if (variations) patch.variations = variations;
  return (lanes = []) => {
    for (const lane of lanes) upgradeLane(lane, names);
    renameLanes(lanes, ids);
  };
}
