import { groove } from "../sequencing/groove";
import { compile } from "./plan";
export { laneValue } from "./plan";
import { upgrade, schedule, count, seconds, drumSample } from "../sequencing/rhythm";
import type { Session, Signal } from "./model";
export class Engine {
  sr: number;
  pos: number[];
  states: Record<string, Record<string, any>>;
  step: number;
  running: boolean;
  mode: number;
  ticks: number;
  level: number;
  dr: number[];
  declare events: Uint8Array;
  declare groove: ReturnType<typeof groove>;
  declare g: Session;
  declare signals: Record<string, Signal>;
  declare setters: Record<string, (value: number) => void>;
  declare effective: Record<string, number>;
  declare performance: import("./expression").Performance;
  declare ops: Array<() => void>;
  declare commits: Array<() => void>;
  declare length: number;
  declare delta: number;
  declare phase: number;
  declare edit: number | boolean;
  declare l: number;
  declare r: number;
  declare note: number;
  declare vel: number;
  declare gate: number;

  constructor(sr: number) {
    this.sr = sr;
    this.pos = [0, 0];
    this.states = {};
    this.step = -1;
    this.running = false;
    this.mode = 0;
    this.ticks = 0;
    this.level = 0;
    this.dr = [9, 9, 9];
  }
  set(g: Session) {
    upgrade(g);
    compile(this, g);
    this.events = schedule(g);
    this.groove = groove(g);
    this.length = count(g);
    this.delta = 1 / (seconds(g) * this.sr);
  }
  setKnob(id: string, k: string, value: number) {
    const n = this.g.nodes.find((x) => x.id === id);
    if (!n || !Object.hasOwn(n.p, k)) return;
    n.p[k] = value;
    this.setters[id + "." + k]?.(value);
  }
  render(L: Float32Array, R: Float32Array) {
    const g = this.g;
    if (!g) return;
    for (let i = 0; i < L.length; i++) {
      this.level += 0.005 * ((this.running ? g.volume : 0) - this.level);
      if (!this.running && this.level < 0.0001) {
        L[i] = R[i] = 0;
        continue;
      }
      const m = this.mode,
        wall = this.pos[m],
        t = (this.phase = this.groove
          ? this.groove.position(wall * this.length) / this.length
          : wall),
        st = Math.floor(t * this.events.length);
      this.edit = m || g.clip;
      if (this.step !== st) {
        this.step = st;
        for (let j = 0; j < 3; j++) if (!m && (this.events[st] >> j) & 1) this.dr[j] = 0;
      }
      this.performance.tick(m, this.edit, t * this.length, this.sr);
      this.note = this.performance.pitch;
      this.vel = this.performance.velocity;
      this.gate = this.performance.gate;
      this.l = this.r = 0;
      for (let j = 0; j < this.ops.length; j++) this.ops[j]();
      for (let j = 0; j < this.commits.length; j++) this.commits[j]();
      let v = 0;
      for (let j = 0; j < 3; j++) {
        if (!m && this.dr[j] < 0.75) v += drumSample(g.drums[j].sound, this.dr[j])!;
        this.dr[j] += 1 / this.sr;
      }
      L[i] = Math.tanh(this.l + v) * this.level;
      R[i] = Math.tanh(this.r + v) * this.level;
      if (this.running) this.pos[m] = (wall + this.delta) % 1;
    }
  }
}
