import type { Performance } from "./expression";
import type { Session, Signal } from "./model";

export class VoiceHost {
  sr: number;
  mode = 0;
  dr = [9, 9, 9];
  states: Record<string, Record<string, unknown>> = {};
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
  declare g: Session;
  signals: Record<string, Signal> = {};
  declare performance: Performance;
  effective: Record<string, number> = {};
  modActivity: Record<string, number> = {};
  baselines: Record<string, number> = {};
  scopes: Record<string, unknown> = {};
  networks: Record<string, unknown> = {};
  meters: Record<string, number> = {};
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

  constructor(sr: number) {
    this.sr = sr;
    this.g = undefined as unknown as Session;
    this.performance = undefined as unknown as Performance;
  }
}
