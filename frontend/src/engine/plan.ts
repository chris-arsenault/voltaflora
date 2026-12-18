import type { Patch, ModuleNode, Mapping, Lane } from "./model";
import { withBypass } from "./bypass";
import { signature, polyPort, owner, oscillatorBank } from "./voices";
import { noteInput } from "./expression";
import { response, contract } from "./bindings";
import { types, actual, clamp, order, validate, ports } from "../modules/modules";

import { count } from "../sequencing/rhythm";
import { laneValue } from "../sequencing/automation";
export { laneValue };
function parameter(host: any, n: ModuleNode, key: string, outputs: any, controls: any) {
  const dest = n.id + "." + key;
  const spec = signature(n, types[n.t]).params[key];
  const lanes = host.g.lanes.map((ls: any) => ls.find((l: Lane) => l.on && l.dest === dest));
  const routes = host.g.mods
    .filter((m: Mapping) => m.dest === dest)
    .map((m: Mapping) => ({
      ...m,
      route: host.g.mods.indexOf(m),
      ref: m,
      smooth: 0,
      alpha: m.slew ? 1 - Math.exp(-1000 / (host.sr * m.slew)) : 1,
      signal: host.signals[m.src],
      type: outputs[m.src],
      side: host.signals[m.via],
      pitched: outputs[m.via] === "pitch",
    }));
  let previous: any;
  function commit(v: any) {
    const x = clamp(v);
    if (previous === x) return;
    previous = x;
    host.effective[dest] = x;
    controls[key] = actual(spec, x);
  }
  commit(n.p[key]);
  if (!routes.length && !lanes.some(Boolean)) {
    host.setters[dest] = commit;
    return;
  }
  // Specialize common single-source maps without lowering modulation rate.
  if (routes.length === 1 && !lanes.some(Boolean)) {
    const { signal, curve, depth, type, side, transfer, slew, polarity, low, high } = routes[0];
    if (
      !side &&
      !transfer &&
      !slew &&
      curve === 1 &&
      (!polarity || polarity === "native") &&
      (["audio", "cv", "trigger", "gate"].includes(type) ||
        (type === "velocity" && low == null && high == null))
    ) {
      const m = routes[0];
      return () => {
        const delta = m.ref.depth * signal.v;
        host.modActivity[m.route] = delta;
        commit(n.p[key] + delta);
      };
    }
  }
  return () => {
    const lane = lanes[host.mode];
    let v = lane
      ? laneValue(
          lane,
          host.clipPhase ?? host.phase,
          count(host.g) * (host.mode ? 1 : host.g.bars || 1)
        )
      : n.p[key];
    if (lane) host.baselines[dest] = v;
    for (let j = 0; j < routes.length; j++) {
      const m = routes[j];
      const scale = m.side ? clamp(m.pitched ? m.side.v / 127 : m.side.v, -1, 1) : 1;
      const value = response(m.signal.v, m.type, m);
      m.smooth += m.alpha * (value - m.smooth);
      const delta = m.ref.depth * scale * m.smooth;
      host.modActivity[m.route] = delta;
      v += delta;
    }
    commit(v);
  };
}

// Resolve names, input defaults, transport overrides and routing once per edit.
// Constant controls are set by messages and have no per-sample callback.
export function compile(host: any, g: Patch, family?: any) {
  if (!family) validate(g);
  const outputs = family?.outputs ?? ports(g, "outputs"),
    inputs = family?.inputs ?? new Map(g.wires.map(([s, t]) => [t, s]));
  const prior = host.performance,
    next: Record<string, any> = {},
    prev = host.signals;
  host.poly = family?.poly;
  host.commits = [];
  host.g = g;
  const first = family?.stacks[0];
  host.signals = Object.fromEntries(
    Object.keys(outputs).map((k) => [
      k,
      family?.global?.[k] ??
        (first && !polyPort(family.poly, k) ? first.signals[k] : { v: prev?.[k]?.v ?? 0 }),
    ])
  );
  for (const k in outputs) {
    const signal = host.signals[k],
      poly = family && polyPort(family.poly, k);
    const module = types[g.nodes.find((n: ModuleNode) => n.id === owner(k))?.t ?? ""];
    signal.contract ??= contract(
      outputs[k],
      family?.global?.[k] || module?.global ? "global" : poly ? "voice" : "shared",
      host.sr,
      module?.formats?.[k.split(".")[1]]
    );
  }
  host.performance = noteInput.prepare({ host });
  if (prior) {
    for (const k of ["last", "pitch", "velocity", "pulse"]) host.performance[k] = prior[k];
  }
  host.effective = {};
  host.modActivity = {};
  host.baselines = {};
  host.setters = {};
  host.scopes = {};
  host.networks = {};
  host.ops = (family?.nodes ?? order(g)).map((n: ModuleNode) => {
    const shared = family && !family.poly.has(n.id);
    if (shared && first) return null;
    const id = n.id,
      d = signature(n, types[n.t]),
      p: Record<string, any> = {},
      o: Record<string, any> = {},
      r: Record<string, any> = {},
      bindings: any[] = [];
    const s = (next[id] = host.states[id] ?? {
      a: d.pitched && !shared ? host.seed || 0 : 0,
      b: 0,
      c: 0,
      z: 0,
      x: 1,
      y: 1,
      w: 15,
    });
    for (const k in d.inputs) {
      const input = host.signals[inputs.get(id + "." + k)] ?? { v: d.defaults?.[k] ?? 0 };
      if (!shared && d.pitched && k === "Pitch" && host.detune) {
        const selected = (r[k] = { v: 0 });
        bindings.push(() => {
          selected.v = input.v + host.detune;
        });
      } else r[k] = input;
    }
    for (const k in d.outputs) o[k] = host.signals[id + "." + k];
    for (const k in d.params) {
      const binding = parameter(host, n, k, outputs, p);
      if (binding) bindings.push(binding);
    }
    const ctx = {
      r,
      o,
      p,
      s,
      sr: host.sr,
      n,
      host,
      family,
      sink:
        (n.t === "summer" || n.t === "instout") && family ? family.output : shared ? family : host,
    };
    const tick = withBypass(n.local ? oscillatorBank(d, ctx) : d.prepare(ctx), ctx);
    if (!bindings.length) return tick;
    if (bindings.length === 1) {
      const bind = bindings[0];
      return () => {
        bind();
        tick();
      };
    }
    return () => {
      for (let j = 0; j < bindings.length; j++) bindings[j]();
      tick();
    };
  });
  host.states = next;
}
