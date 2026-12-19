import { groove } from "../sequencing/groove";
export { laneValue } from "../sequencing/automation";
import { SingleEngineController } from "./dsp/singleEngine";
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
  busIn = 0;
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
  private singleDsp: SingleEngineController | null = null;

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
    this.singleDsp ??= new SingleEngineController(this.sr);
    this.singleDsp.compileHost(this, g);
  }

  setKnob(id: string, k: string, value: number) {
    if (this.singleDsp) {
      this.singleDsp.setKnob(this, id, k, value);
      return;
    }
    const n = this.g?.nodes.find((x) => x.id === id);
    if (!n || !Object.hasOwn(n.p, k)) return;
    n.p[k] = value;
    this.setters[id + "." + k]?.(value);
  }

  render(L: Float32Array, R: Float32Array) {
    this.singleDsp?.render(this, L, R);
  }
}
