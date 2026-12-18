import { installBank, releaseUnused } from "../samples/sampleBanks";
import { RenderLoad } from "./usage";
import { visualFeed, monitorVoice, padActivity } from "./visualFeed";
import { cableMeter } from "./cableMeter";
import { playheads } from "./playheads";
import { apply } from "./updates";
import { seconds } from "../sequencing/rhythm";
import { Ensemble } from "../engine/ensemble";
import type { Focus, RackCommand, Preview } from "./protocol";
class Rack extends AudioWorkletProcessor {
  engine: Ensemble;
  scratch: Ensemble | null = null;
  audition: Ensemble | null = null;
  mode = 0;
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
  watched: any;
  load = new RenderLoad();
  constructor() {
    super();
    this.engine = new Ensemble(sampleRate);
    this.port.onmessage = ({ data }: MessageEvent<RackCommand>) => this.receive(data);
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
    if ("focusPad" in data) this.focusPad = data.focusPad ?? null;
    if (data.display) this.display = data.display;
    if (data.changes) {
      apply(this.engine, data.changes);
      if (this.scratch) apply(this.scratch, data.changes);
    }
    if (data.g) {
      this.engine.set(data.g);
      this.scratch?.set(data.g);
    }
    if (data.knob) {
      this.engine.setKnob(...data.knob);
      this.scratch?.setKnob(...data.knob);
    }
    if (data.preview) this.previewNote(data.preview);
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
    if (data.mode !== undefined) {
      this.audition = null;
      this.mode = data.mode;
      if (this.mode && !this.scratch) {
        this.scratch = new Ensemble(sampleRate);
        this.scratch.mode = 1;
        this.scratch.set(this.engine.g);
      }
      const e = this.mode ? this.scratch! : this.engine;
      e.running = !!data.run;
      if (data.reset) {
        e.clock.epoch++;
        e.clock.turn = e.clock.loop = 0;
        e.pos[this.mode] = 0;
        e.bar = this.mode ? 0 : (e.g.loop?.[0] ?? 0);
        e.parts = [];
        e.kit = [];
        e.set(e.g);
      }
      if (!this.mode) this.scratch = null;
    }
    if (data.disturb) (this.mode ? this.scratch! : this.engine).disturb(...data.disturb);
  }
  // Preview has its own allocation, envelopes, effects and playhead. It never
  // edits the score, starts the main transport or reuses the scratchpad.
  previewNote({ pitch, velocity }: Preview) {
    const g = this.engine.g;
    if (!g) return;
    const e = (this.audition ??= new Ensemble(sampleRate));
    const note: import("../engine/model").Note = [
      0,
      pitch,
      Math.min(3, g.bpm * 0.012),
      velocity,
      { id: "preview" },
    ];
    const bars = Math.min(16, Math.ceil(0.36 / seconds(g)));
    e.set({
      ...g,
      kit: undefined,
      loop: undefined,
      drumPatterns: undefined,
      swing: undefined,
      clip: true,
      notes: [[note], []],
      drums: [0, 1, 2].map((sound) => ({ sound, hits: [], division: "1/16" })),
      bars,
      offset: 0,
      repeats: 1,
    });
    e.clock.epoch++;
    e.clock.turn = 0;
    e.pos[0] = 0;
    e.bar = 0;
    e.running = true;
    e.parts[0].events.restart = true;
    this.remaining = Math.floor(sampleRate * 0.36);
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]) {
    this.load.begin();
    const [l, r] = outputs[0],
      e = this.mode ? this.scratch! : this.engine;
    if (this.tap && e.running && e.g) {
      const focus = this.tap.focus;
      const part =
        focus === null
          ? e.parts[0]
          : this.mode
            ? null
            : focus === "sum"
              ? e.bus
              : e.kit[focus]?.part;
      if (part !== this.watched) {
        if (this.watched) this.watched.tap = null;
        this.watched = part;
        if (part) part.tap = cableMeter(part, this.tap);
      }
    }
    // A scratch loop bypasses every drum path. Preview note state is separate
    // from the transport and never advances the score.
    const focus = this.focusPad ?? null;
    const preview = !e.running && this.audition && focus === null;
    const target = preview ? this.audition! : e;
    const p =
      focus === null
        ? target.parts[0]
        : this.mode
          ? null
          : focus === "sum"
            ? e.bus
            : e.kit?.[focus]?.part;
    const live = !!p && (e.running || !!preview);
    if (this.observed !== (live ? p : null) || this.request !== this.display) {
      if (this.observed) this.observed.visuals = null;
      this.observed = live ? p : null;
      this.request = this.display;
      if (live) p.visuals = visualFeed(p, this.display);
    }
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
      const report: any[] = [
        0,
        {},
        {},
        {},
        {},
        0,
        [e.running ? e.parts[0].peak : 0],
        live ? p.stacks.map((h: any) => h.effective) : [],
      ];
      report[0] = e.groove ? e.groove.position(e.pos[e.mode] * e.length) / e.length : e.pos[e.mode];
      report[5] = e.bar;
      if (live) {
        for (const k in monitor.signals) report[1][k] = monitor.signals[k].v;
        Object.assign(report[2], first.scopes, monitor.scopes);
        Object.assign(report[3], first.effective, monitor.effective);
        for (const k in first.networks)
          report[4][k] = (monitor.networks[k] || first.networks[k]).phases;
        report[12] = { ...first.modActivity, ...monitor.modActivity };
      }
      report[8] = live ? first.meters || {} : {};
      report[9] = live ? playheads(p) : {};
      if (!preview && this.audition && p === e.parts[0])
        playheads(this.audition.parts[0], report[9]);
      report[10] = focus;
      report[11] = e.running ? (this.watched?.tap?.read() ?? null) : null;
      const display = (report[13] = live ? p.visuals.read(monitor) : {});
      display.cpu = this.load.value;
      display.live = live;
      display.mode = e.mode;
      display.preview = !!preview;
      display.pads = !this.mode && e.running ? padActivity(e) : [];
      display.leadTrigger =
        e.running &&
        e.parts[0].stacks.some(
          (h: any) => h.started != null && e.parts[0].events.frame - h.started < sampleRate * 0.09
        );
      display.rackPeak = live ? p.peak : 0;
      display.peak = e.running || preview || pad?.length ? this.outputPeak : 0;
      this.outputPeak = 0;
      this.port.postMessage(report);
    }
    this.load.end(l.length, sampleRate);
    return true;
  }
}
registerProcessor("voltaflora", Rack);
