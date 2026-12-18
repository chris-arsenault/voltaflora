import { groove } from "../sequencing/groove";
import { compile } from "./plan";
export { laneValue } from "./plan";
import { upgrade, schedule, count, seconds, drumSample } from "../sequencing/rhythm";
import type { Session, Signal } from "./model";
export class Engine {
  sr: number;
  pos: number[];
  states: Record<string, Record<string, any>>;
  step = -1;
  running = false;
  mode = 0;
  ticks = 0;
  level = 0;
  dr = [9, 9, 9];
  slot = 0;
  copy = 0;
  interval = 0;
  seed = 0;
  detune = 0;
  left = 1;
  right = 1;
  delta = 0;
  slide = 1;
  poly: unknown = undefined;
  commits: Array<() => void> = [];
  declare g: Session;
  signals: Record<string, Signal> = {};
  declare performance: import("./expression").Performance;
  effective: Record<string, number> = {};
  modActivity: Record<string, number> = {};
  baselines: Record<string, number> = {};
  setters: Record<string, (value: number) => void> = {};
  scopes: Record<string, unknown> = {};
  networks: Record<string, unknown> = {};
  meters: Record<string, number> = {};
  ops: Array<() => void> = [];
  sampleStates: unknown[] = [];
  idleChecked = false;
  canSleep = false;
  wasIdle = false;
  tail: Signal[] = [];
  familyClock = 0;
  clipPhase: number | undefined = undefined;
  kitL = 0;
  kitR = 0;
  inst: unknown = undefined;
  instSilent: unknown = undefined;
  length = 16;
  phase = 0;
  edit: number | boolean = false;
  idle = false;
  serial: number | undefined = undefined;
  started: number | undefined = undefined;
  sampleLock: unknown = undefined;
  attack: boolean | number = false;
  note = 48;
  vel = 0;
  gate = 0;
  currentPitch: number | undefined = undefined;
  previousGate = 0;
  l = 0;
  r = 0;
  declare events: Uint8Array;
  declare groove: ReturnType<typeof groove>;

  constructor(sr: number) {
    this.sr = sr;
    this.pos = [0, 0];
    this.states = {};
    this.g = undefined as unknown as Session;
    this.performance = undefined as unknown as import("./expression").Performance;
    this.events = undefined as unknown as Uint8Array;
    this.groove = undefined as unknown as ReturnType<typeof groove>;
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
