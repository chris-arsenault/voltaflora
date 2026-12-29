import { installBank, releaseUnused } from "../samples/sampleBanks";
import { sampleLoadBreakdown, type LoadDetail } from "./diagnostics";
import { RenderLoad } from "./usage";
import { visualFeed, monitorVoice, padActivity } from "./visualFeed";
import { cableMeter } from "./cableMeter";
import { playheads } from "./playheads";
import { apply } from "./updates";
import { seconds } from "../sequencing/rhythm";
import { Ensemble } from "../engine/ensemble";
import type { ManagedPart } from "../engine/dsp/partStep";
import type { Note, Session } from "../engine/model";
import wasmB64 from "virtual:dsp-kernel-wasm-b64";
import { focusInstrumentIndex, type Focus, type RackCommand, type Preview } from "./protocol";
import { registerWasmBase64Fallback, registerWasmModule } from "./wasmInstance";

function mergeConsoleModActivity(
  consoleMod: Record<string, number> | undefined,
  firstMod: Record<string, number> | undefined,
  monitorMod: Record<string, number> | undefined
): Record<string, number> {
  const out: Record<string, number> = {};
  if (consoleMod) {
    for (const k in consoleMod) out[String(+k + 10000)] = consoleMod[k];
  }
  return Object.assign(out, firstMod, monitorMod);
}

function partRecentlyTriggered(
  part: { events: { frame: number }; stacks: Array<{ started?: number | null }> } | undefined
): boolean {
  return Boolean(
    part?.stacks.some((h) => h.started != null && part.events.frame - h.started < sampleRate * 0.09)
  );
}

function selectFocusedPart(target: Ensemble, focus: Focus, scratchMode: boolean) {
  const instIdx = focusInstrumentIndex(focus);
  if (instIdx !== null) return target.parts[Math.min(instIdx, target.parts.length - 1)] ?? null;
  if (scratchMode) return null;
  if (focus === "sum") return target.bus;
  return typeof focus === "number" ? (target.kit?.[focus]?.part ?? null) : null;
}

class Rack extends AudioWorkletProcessor {
  engine: Ensemble;
  scratch: Ensemble | null = null;
  audition: Ensemble | null = null;
  mode = 0;
  scratchInstrument = 0;
  count = 0;
  remaining = 0;
  outputPeak = 0;
  left = new Float32Array(0);
  right = new Float32Array(0);
  focusPad: Focus = null;
  tap: RackCommand["tap"];
  display: RackCommand["display"];
  request: RackCommand["display"];
  observed: any;
  observedRev = -1;
  observedConsole: ManagedPart | null = null;
  observedConsoleRev = -1;
  watched: any;
  load = new RenderLoad();
  loadDetail: LoadDetail | null = null;
  readonly audioOnly: boolean;
  readonly reportBars: boolean;
  readonly reportBeats: boolean;
  clockState = { turn: -1, beat: -1, epoch: -1 };
  constructor(options?: { processorOptions?: Record<string, unknown> }) {
    super();
    const opts = options?.processorOptions;
    this.audioOnly = !!opts?.audioOnly;
    this.reportBars = !!opts?.reportBars;
    this.reportBeats = !!opts?.reportBeats;
    const mod = opts?.wasmModule as WebAssembly.Module | undefined;
    if (mod) registerWasmModule(mod);
    else registerWasmBase64Fallback(wasmB64);
    this.engine = new Ensemble(sampleRate);
    this.engine.transitions.onStopped = () => {
      this.resetClockState();
      if (this.audioOnly) this.port.postMessage({ stopped: true });
    };
    this.port.onmessage = ({ data }: MessageEvent<RackCommand>) => this.receive(data);
  }
  private resetClockState(): void {
    this.clockState = { turn: -1, beat: -1, epoch: -1 };
  }
  private updateFocus(data: RackCommand): void {
    if ("focusPad" in data) {
      this.focusPad = data.focusPad ?? null;
      const instIdx = focusInstrumentIndex(this.focusPad);
      if (instIdx !== null) this.scratchInstrument = instIdx;
    }
    if (data.scratchInstrument !== undefined) this.scratchInstrument = data.scratchInstrument;
    if (this.scratch) this.scratch.scratchInstrument = this.scratchInstrument;
  }
  private resetEnsemble(e: Ensemble): void {
    e.clock.epoch++;
    e.clock.turn = e.clock.loop = 0;
    e.pos[this.mode] = 0;
    e.bar = this.mode ? 0 : (e.g.loop?.[0] ?? 0);
    Object.assign(e, { parts: [], console: null, kit: [] });
    e.set(e.g, this.engine.programs);
    if (e === this.engine) this.resetClockState();
  }
  private syncStopClock(e: Ensemble): void {
    if (e === this.engine && !e.running) this.resetClockState();
  }
  private applyModeCommand(data: RackCommand): void {
    this.audition = null;
    this.mode = data.mode!;
    if (this.mode && !this.scratch) {
      this.scratch = new Ensemble(sampleRate);
      this.scratch.mode = 1;
      this.scratch.scratchInstrument = this.scratchInstrument;
      this.scratch.set(this.engine.g, this.engine.programs);
    }
    const e = this.mode ? this.scratch! : this.engine;
    if (data.run) e.transitions.startPlay(e, data.fade ?? 0);
    else {
      e.transitions.startStop(e, data.fade ?? 0, Boolean(data.reset));
      this.syncStopClock(e);
    }
    if (data.reset) this.resetEnsemble(e);
    if (!this.mode) this.scratch = null;
  }
  private applyControlCommands(data: RackCommand): void {
    if (data.knob) {
      this.engine.setKnob(...data.knob);
      this.scratch?.setKnob(...data.knob);
    }
    if (data.ramps) {
      this.engine.transitions.queueRamps(this.engine, data.ramps);
      this.scratch?.transitions.queueRamps(this.scratch, data.ramps);
    }
    if (data.musical) this.engine.transitions.queueMusical(this.engine, data.musical);
    if (data.triggers) this.engine.transitions.queueTriggers(this.engine, data.triggers);
    if (data.swap) this.engine.transitions.queueSwap(this.engine, data.swap);
    if (data.preview) this.previewNote(data.preview);
  }
  receive(data: RackCommand) {
    if (data.retainBanks) {
      releaseUnused(data.retainBanks);
      return;
    }
    if (data.bank && data.data) {
      installBank(data.bank, data.data);
      return;
    }
    if ("tap" in data || data.g || data.mode !== undefined) {
      if (this.watched) this.watched.tap = null;
      this.watched = null;
      if ("tap" in data) this.tap = data.tap;
    }
    this.updateFocus(data);
    if (data.display) this.display = data.display;
    const programs = data.programs && { ...this.engine.programs, ...data.programs };
    if (data.changes) {
      apply(this.engine, data.changes, programs);
      if (this.scratch) apply(this.scratch, data.changes, programs);
    }
    if (data.g) {
      this.engine.set(data.g, programs);
      this.scratch?.set(data.g, programs);
      this.resetClockState();
    }
    this.applyControlCommands(data);
    if (data.seek != null) {
      const e = this.engine;
      e.clock.epoch++;
      e.clock.turn = Math.floor(data.seek);
      e.bar = Math.floor(data.seek);
      e.pos[0] = e.groove
        ? e.groove.time((data.seek - e.bar) * e.length) / e.length
        : data.seek - e.bar;
      for (const part of e.parts) part.events.restart = true;
      for (const pad of e.kit) {
        pad.prev = Infinity;
        pad.age = 9;
      }
    }
    if (data.mode !== undefined) this.applyModeCommand(data);
    if (data.disturb) (this.mode ? this.scratch! : this.engine).disturb(...data.disturb);
  }
  // Preview has its own allocation, envelopes, effects and playhead. It never
  // edits the score, starts the main transport or reuses the scratchpad.
  previewNote({ pitch, velocity, instrument }: Preview) {
    const g = this.engine.g;
    if (!g) return;
    const e = (this.audition ??= new Ensemble(sampleRate));
    const targetIdx = Math.max(
      0,
      Math.min(g.layers.length, instrument ?? focusInstrumentIndex(this.focusPad) ?? 0)
    );
    const note: Note = [0, pitch, Math.min(3, g.bpm * 0.012), velocity, { id: "preview" }];
    const bars = Math.min(16, Math.ceil(0.36 / seconds(g)));
    const clipMeta = { clip: true, bars, offset: 0, repeats: 1 };
    const layers =
      targetIdx === 0
        ? []
        : g.layers.map((layer, idx) => ({
            ...layer,
            ...clipMeta,
            muted: idx !== targetIdx - 1,
            solo: idx === targetIdx - 1,
            notes: [idx === targetIdx - 1 ? [note] : [], []],
          }));
    const audition: Session = {
      ...g,
      ...clipMeta,
      layers,
      kit: undefined,
      loop: undefined,
      drumPatterns: undefined,
      swing: undefined,
      muted: targetIdx !== 0,
      solo: targetIdx === 0,
      notes: [targetIdx === 0 ? [note] : [], []],
      drums: [0, 1, 2].map((sound) => ({ sound, hits: [], division: "1/16" })),
    };
    e.set(audition, this.engine.programs);
    e.clock.epoch++;
    e.clock.turn = 0;
    e.pos[0] = 0;
    e.bar = 0;
    e.running = true;
    for (const part of e.parts) part.events.restart = true;
    this.remaining = Math.floor(sampleRate * 0.36);
  }
  private refreshLoadDetail(e: Ensemble): void {
    if (!e.running || !e.g) this.loadDetail = null;
    else if (this.loadDetail === null || this.count % 256 === 0) {
      this.loadDetail = sampleLoadBreakdown(e);
    }
  }
  private resolveConsoleFirst(target: Ensemble, focusInst: number | null) {
    if (focusInst === null) return null;
    return target.console?.stacks[0] ?? (focusInst > 0 ? target.parts[0]?.stacks[0] : null);
  }
  private syncSingleFeed(
    prev: ManagedPart | null,
    prevRev: number,
    next: ManagedPart | null,
    displayChanged: boolean
  ): [ManagedPart | null, number] {
    const rev = next?.dsp?.runtime.retraceCount ?? -1;
    if (prev === next && prevRev === rev && !displayChanged) return [prev, prevRev];
    if (prev) prev.visuals = null;
    if (next) next.visuals = visualFeed(next, this.display);
    return [next, rev];
  }
  private syncVisualFeeds(p: ManagedPart | null, conPart: ManagedPart | null, live: boolean): void {
    const ch = this.request !== this.display;
    const f = this.syncSingleFeed.bind(this);
    [this.observed, this.observedRev] = f(this.observed, this.observedRev, live ? p : null, ch);
    [this.observedConsole, this.observedConsoleRev] = f(
      this.observedConsole,
      this.observedConsoleRev,
      conPart,
      ch
    );
    this.request = this.display;
  }
  private nextAudioOnlyBeat(sameTurn: boolean): number | undefined {
    if (!this.reportBeats) return undefined;
    const beatsPerBar = this.engine.g.meter?.[0] || 4;
    const beat = Math.min(beatsPerBar, Math.floor(this.engine.pos[0] * beatsPerBar) + 1);
    if (sameTurn && beat === this.clockState.beat) return undefined;
    this.clockState.beat = beat;
    return beat;
  }
  private emitAudioOnlyClock(): void {
    if (!this.engine.running || !this.engine.g) return;
    const { turn, epoch } = this.engine.clock;
    const sameTurn = turn === this.clockState.turn && epoch === this.clockState.epoch;
    const bar = (this.engine.bar % this.engine.g.bars) + 1;
    const beat = this.nextAudioOnlyBeat(sameTurn);
    Object.assign(this.clockState, { turn, epoch });
    const barChanged = this.reportBars && !sameTurn;
    if (!barChanged && beat === undefined) return;
    this.port.postMessage({
      ...(barChanged ? { bar } : {}),
      ...(beat !== undefined ? { beat, beatBar: bar } : {}),
    });
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    if (this.audioOnly) {
      this.engine.render(outputs[0][0], outputs[0][1]);
      this.emitAudioOnlyClock();
      return true;
    }
    this.load.begin();
    const [l, r] = outputs[0],
      e = this.mode ? this.scratch! : this.engine;
    if (this.tap && e.running && e.g) {
      let part = selectFocusedPart(e, this.tap.focus, Boolean(this.mode));
      const key = this.tap.key;
      if (part && !part.stacks?.[0]?.signals?.[key] && e.console?.stacks?.[0]?.signals?.[key]) {
        part = e.console;
      }
      if (part !== this.watched) {
        if (this.watched) this.watched.tap = null;
        this.watched = part;
        if (part) part.tap = cableMeter(part, this.tap);
      }
    }
    // A scratch loop bypasses every drum path. Preview note state is separate
    // from the transport and never advances the score.
    const focus = this.focusPad ?? null;
    const focusInst = focusInstrumentIndex(focus);
    const preview = !e.running && Boolean(this.audition) && focusInst !== null;
    const target = preview ? this.audition! : e;
    const p = selectFocusedPart(target, focus, Boolean(this.mode));
    const live = !!p && (e.running || !!preview);
    const conPart = live && focusInst !== null ? target.console : null;
    this.syncVisualFeeds(p, conPart, live);
    e.render(l, r);
    if (this.audition) {
      if (this.left?.length !== l.length) {
        this.left = new Float32Array(l.length);
        this.right = new Float32Array(l.length);
      }
      this.audition.render(this.left, this.right);
      for (let i = 0; i < l.length && this.remaining > 0; i++, this.remaining--) {
        const gain = 0.85 * Math.min(1, this.remaining / (sampleRate * 0.045));
        l[i] += gain * this.left[i];
        r[i] += gain * this.right[i];
      }
      if (!this.remaining) this.audition = null;
    }
    // Pad previews are already rendered through their own mixer. Include
    // them exactly once in the final stereo meter and the master analyser.
    const pad = inputs[0];
    if (pad?.length) {
      const a = pad[0],
        b = pad[1] || a;
      for (let i = 0; i < l.length; i++) {
        l[i] += a[i];
        r[i] += b[i];
      }
    }
    this.outputPeak ??= 0;
    for (let i = 0; i < l.length; i++)
      this.outputPeak = Math.max(this.outputPeak, Math.abs(l[i]), Math.abs(r[i]));
    if (++this.count % 8 === 0 && e.g) {
      const monitor = live ? monitorVoice(p) : null;
      const first = p?.stacks[0];
      const consoleFirst = this.resolveConsoleFirst(target, focusInst);
      const report: any[] = [
        0,
        {},
        {},
        {},
        {},
        0,
        e.parts.map((part) => (e.running ? part.peak : 0)),
        live ? p.stacks.map((h: any) => h.effective) : [],
      ];
      report[0] = e.groove ? e.groove.position(e.pos[e.mode] * e.length) / e.length : e.pos[e.mode];
      report[5] = e.bar;
      if (live) {
        for (const k in monitor.signals) report[1][k] = monitor.signals[k].v;
        Object.assign(report[2], consoleFirst?.scopes, first.scopes, monitor.scopes);
        Object.assign(report[3], consoleFirst?.effective, first.effective, monitor.effective);
        for (const k in first.networks)
          report[4][k] = Float32Array.from((monitor.networks[k] || first.networks[k]).phases);
        report[12] = mergeConsoleModActivity(
          consoleFirst?.modActivity,
          first.modActivity,
          monitor.modActivity
        );
      }
      report[8] = live ? { ...(consoleFirst?.meters || {}), ...(first.meters || {}) } : {};
      report[9] = live ? playheads(p) : {};
      if (!preview && this.audition && focusInst !== null && p === e.parts[focusInst]) {
        const audPart = this.audition.parts[Math.min(focusInst, this.audition.parts.length - 1)];
        if (audPart) playheads(audPart, report[9]);
      }
      report[10] = focus;
      report[11] = e.running ? (this.watched?.tap?.read() ?? null) : null;
      const display = (report[13] = live ? p.visuals.read(monitor) : {});
      if (conPart?.visuals) {
        const cd = conPart.visuals.read(conPart.stacks[0]) as Record<string, object>;
        display.panels = { ...cd.panels, ...display.panels };
        display.baselines = { ...cd.baselines, ...display.baselines };
      }
      this.refreshLoadDetail(e);
      const activePart = focusInst !== null ? e.parts[focusInst] : e.parts[0];
      Object.assign(display, {
        cpu: this.load.value,
        loadDetail: this.loadDetail,
        live,
        mode: e.mode,
        preview: !!preview,
        pads: !this.mode && e.running ? padActivity(e) : [],
        leadTrigger: e.running && partRecentlyTriggered(activePart),
        heldTriggers: e.parts.map((part) => e.running && partRecentlyTriggered(part)),
        rackPeak: live ? p.peak : 0,
        peak: e.running || preview || pad?.length ? this.outputPeak : 0,
      });
      this.outputPeak = 0;
      this.port.postMessage(report);
    }
    this.load.end(l.length, sampleRate);
    return true;
  }
}
registerProcessor("voltaflora", Rack);
