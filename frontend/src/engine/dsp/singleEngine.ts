import { ports, validate } from "../../modules/modules";
import { groove } from "../../sequencing/groove";
import { count, drumSample, schedule, seconds, upgrade } from "../../sequencing/rhythm";
import type { Engine } from "../engine";
import type { ModuleNode, Session } from "../model";
import { clamp } from "../values";
import { resolve } from "../voices";
import { bindStacksToRuntime, collectReferencedExternals, getTracedRegistry } from "./partSignals";
import { hasGeneratorTaps } from "./partStep";
import {
  automationSpanForTrack,
  buildExtStreamPlan,
  captureVoiceFrame,
  type CompiledExtPlan,
  type ExtEvalContext,
  type FrameHostInputs,
  installExtPlan,
  syncBlockEndState,
  VOICE_SNAP_FIELDS,
  writeExtStreamFrames,
} from "./partWatch";
import { TracedGraphRuntime } from "./runtime";
import type { CompiledProgramTape } from "./types";

const MAX_BLOCK = 128;

export class SingleEngineController {
  readonly runtime: TracedGraphRuntime;
  tape!: CompiledProgramTape;
  outputs: Record<string, string> = {};
  private extPlans: Array<CompiledExtPlan | null> = [null, null];
  private activeExtMode = -1;
  private modulatedDests = new Set<string>();
  private readonly phaseBuf = new Float64Array(MAX_BLOCK);
  private readonly drBuf = new Float64Array(MAX_BLOCK * 3);
  private readonly drumMixBuf = new Float64Array(MAX_BLOCK);
  private readonly levelBuf = new Float64Array(MAX_BLOCK);
  private readonly transport10 = new Float64Array(MAX_BLOCK * 10);
  private readonly voiceSnap = new Float64Array(MAX_BLOCK * VOICE_SNAP_FIELDS);
  private fbTurn = 0;
  private fbLoop = 0;
  private fbPrevPhase = 0;

  constructor(sr: number) {
    this.runtime = new TracedGraphRuntime(sr);
  }

  compileHost(host: Engine, g: Session): void {
    upgrade(g);
    validate(g);
    host.g = g;
    host.events = schedule(g);
    host.groove = groove(g);
    host.length = count(g);
    host.delta = 1 / (seconds(g) * host.sr);
    this.outputs = ports(g, "outputs");
    const poly = resolve(g);
    this.tape = this.runtime.compile(g, {
      activeLanes: 1,
      partTag: "engine",
      allowSpeaker: false,
      registry: getTracedRegistry(),
      externalInputs: collectReferencedExternals(g),
    });
    bindStacksToRuntime({
      runtime: this.runtime,
      tape: this.tape,
      track: g,
      stacks: [host],
      outputs: this.outputs,
      poly,
    });
    this.modulatedDests = new Set<string>(g.mods.map((m) => m.dest));
    this.extPlans = [null, null];
    this.activeExtMode = -1;
    this.fbTurn = 0;
    this.fbLoop = 0;
    this.fbPrevPhase = 0;
  }

  setKnob(host: Engine, id: string, k: string, value: number): void {
    const n = host.g?.nodes.find((x: ModuleNode) => x.id === id);
    if (!n || !Object.hasOwn(n.p, k)) return;
    n.p[k] = value;
    const dest = `${id}.${k}`;
    this.runtime.setKnob(id, k, value);
    if (!this.modulatedDests.has(dest)) host.effective[dest] = clamp(value);
  }

  private ensureExtPlan(host: Engine, mode: number): CompiledExtPlan {
    const m = mode ? 1 : 0;
    let plan = this.extPlans[m];
    if (!plan) {
      plan = buildExtStreamPlan(this.tape, host.g, 1, m, false);
      this.extPlans[m] = plan;
    }
    if (this.activeExtMode !== m) {
      installExtPlan(this.runtime, this.tape, host.g, plan);
      this.activeExtMode = m;
    }
    return plan;
  }

  render(host: Engine, L: Float32Array, R: Float32Array): void {
    const g = host.g;
    if (!g) return;
    const m = host.mode ? 1 : 0;
    const edit = Boolean(m || g.clip);
    const stepOne = !edit && hasGeneratorTaps(g);
    let cursor = 0;
    while (cursor < L.length) {
      if (!host.running && host.level < 0.0001) {
        L.fill(0, cursor);
        if (R !== L) R.fill(0, cursor);
        return;
      }
      const chunk = stepOne ? 1 : Math.min(MAX_BLOCK, L.length - cursor);
      cursor += this.renderChunk(host, g, L, R, cursor, chunk, m, edit);
    }
  }

  private stepLegacyDrums(host: Engine, g: Session, f: number, m: number, st: number): void {
    if (host.step !== st) {
      host.step = st;
      if (!m) {
        for (let j = 0; j < 3; j++) {
          if ((host.events[st] >> j) & 1) host.dr[j] = 0;
        }
      }
    }
    this.drBuf[f * 3] = host.dr[0];
    this.drBuf[f * 3 + 1] = host.dr[1];
    this.drBuf[f * 3 + 2] = host.dr[2];

    let dv = 0;
    const invSr = 1 / host.sr;
    for (let j = 0; j < 3; j++) {
      if (!m && host.dr[j] < 0.75) dv += drumSample(g.drums[j].sound, host.dr[j])!;
      host.dr[j] += invSr;
    }
    this.drumMixBuf[f] = dv;
  }

  private writeSingleTransportRow(host: Engine, g: Session, f: number, t: number): void {
    const trOff = f * 10;
    const mTime = (t + this.fbTurn) * host.length;
    this.transport10[trOff] = host.running ? 1 : 0;
    this.transport10[trOff + 1] = mTime;
    this.transport10[trOff + 2] = mTime;
    this.transport10[trOff + 3] = host.length;
    this.transport10[trOff + 4] = 16 / (g.meter?.[1] || 4);
    this.transport10[trOff + 5] = (host.sr * 15) / (g.bpm || 120);
    this.transport10[trOff + 6] = 0;
    this.transport10[trOff + 7] = this.fbLoop;
    this.transport10[trOff + 8] = this.fbTurn;
    this.transport10[trOff + 9] = t;
  }

  private prepareSingleFrame(host: Engine, g: Session, f: number, m: number): void {
    const wall = host.pos[m];
    const t = (host.phase = host.groove
      ? host.groove.position(wall * host.length) / host.length
      : wall);
    this.phaseBuf[f] = t;
    if (t < this.fbPrevPhase) this.fbLoop = ++this.fbTurn;
    this.fbPrevPhase = t;

    this.writeSingleTransportRow(host, g, f, t);
    host.edit = m || g.clip;
    this.stepLegacyDrums(host, g, f, m, Math.floor(t * host.events.length));

    host.performance.tick(m, host.edit, t * host.length, host.sr);
    host.note = host.performance.pitch;
    host.vel = host.performance.velocity;
    host.gate = host.performance.gate;
    host.familyClock++;
    captureVoiceFrame(this.voiceSnap, f * VOICE_SNAP_FIELDS, 0, host);

    if (host.running) host.pos[m] = (wall + host.delta) % 1;
  }

  private renderChunk(
    host: Engine,
    g: Session,
    L: Float32Array,
    R: Float32Array,
    offset: number,
    maxFrames: number,
    m: number,
    edit: boolean
  ): number {
    const baseClock = host.familyClock;
    let activeFrames = 0;
    for (let f = 0; f < maxFrames; f++) {
      host.level += 0.005 * ((host.running ? g.volume : 0) - host.level);
      if (!host.running && host.level < 0.0001) {
        if (activeFrames === 0) {
          L[offset] = R[offset] = 0;
          return 1;
        }
        break;
      }
      this.levelBuf[f] = host.level;
      this.prepareSingleFrame(host, g, f, m);
      activeFrames++;
    }

    const kernel = this.runtime.ensureKernel();
    const extPlan = this.ensureExtPlan(host, m);
    const hostIn: FrameHostInputs = {
      transport10: this.transport10,
      phaseBuf: this.phaseBuf,
      clipPhaseBuf: this.phaseBuf,
      editFlag: edit ? 1 : 0,
      baseFamilyClock: baseClock,
      drBuf: this.drBuf,
    };
    const evalCtx: ExtEvalContext = {
      frames: activeFrames,
      mode: m,
      autoSpan: automationSpanForTrack(g, m),
      hostIn,
      stacks: [host],
      voiceSnap: this.voiceSnap,
      voiceStride: VOICE_SNAP_FIELDS,
    };
    writeExtStreamFrames(kernel, extPlan, evalCtx);
    this.runtime.stepFrames(activeFrames);

    const outL = kernel.outLF64View(activeFrames);
    const outR = kernel.outRF64View(activeFrames);
    for (let f = 0; f < activeFrames; f++) {
      const dv = this.drumMixBuf[f];
      const lv = this.levelBuf[f];
      L[offset + f] = Math.tanh(outL[f] + dv) * lv;
      R[offset + f] = Math.tanh(outR[f] + dv) * lv;
    }
    syncBlockEndState(kernel, this.tape, [host], this.outputs, 0);
    return activeFrames;
  }
}
