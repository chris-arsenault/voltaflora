import type { Session } from "./model";
import { groove } from "../sequencing/groove";
import {
  remapPitch,
  resolveTrackSourceKey,
  type RemapMode,
  type ResolvedKey,
} from "../sequencing/keyMap";
import { notePitchAt } from "../sequencing/slides";
import { noteVelocityAt } from "../sequencing/dynamics";
import { combineTies, q } from "../sequencing/music";
import { qp } from "../sequencing/scales";
import { gateLength } from "./expression";

// Musical time is converted once at schedule installation. Event identities
// survive edits. An occurrence is addressed by source, identity and frame.
export function timeline(notes: any, length: any, frames: number, source: any, clock: any) {
  const frame = (t: any) => Math.round((clock ? clock.time(q(t)) : q(t)) * frames);
  const rows = combineTies(notes)
    .filter((n) => n[0] < length)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const byId = new Map(),
    starts = new Map();
  const scheduled = rows.map(([t, p, d, v, m = {}], i) => {
    const strum =
      typeof m.strum === "number" && m.strum > 0 ? Math.min(m.strum, Math.max(0, d - 1 / 240)) : 0;
    const start = frame(Math.min(length, t + strum)),
      end = Math.max(start + 1, frame(Math.min(length, t + d)));
    const note: Record<string, any> = {
      source,
      id: m.id || [t, p, i].join("/"),
      pitch: p,
      velocity: v,
      mark: m,
      start,
      end,
      duration: end - start,
      off: start + Math.max(1, Math.round(gateLength(end - start, m))),
      voice: m.voice || 1,
    };
    byId.set(note.id, note);
    const key = start + "-" + note.voice;
    if (!starts.has(key)) starts.set(key, note);
    return note;
  });
  for (const a of scheduled) {
    if (!a.mark.slur || a.mark.staccato) continue;
    const b = a.mark.to ? byId.get(a.mark.to) : starts.get(a.end + "-" + a.voice);
    if (b && b.start === a.end) {
      a.link = b.id;
      a.slur = b.slur = true;
      a.off = a.end;
    }
  }
  return scheduled;
}
function slot() {
  return {
    state: "idle",
    start: -1,
    off: -1,
    end: -1,
    pitch: 48,
    velocity: 0,
    quiet: 0,
    serial: 0,
  };
}
const isLiveSource = (source: string) => source === "trigger" || source === "pad";
const isScoreSource = (source: string) => source === "score" || source === "scratch";
function release(v: any, frame: any) {
  if (v.state === "held") {
    v.state = "release";
    v.released = frame;
    v.quiet = 0;
  }
}
export class Events {
  declare frame: number;
  declare sr: number;
  declare index: number;
  declare mode: number;
  declare local: number;
  transpose = 0;
  keyMap: { from?: ResolvedKey; to: ResolvedKey; mode: RemapMode } | null = null;
  sourceKey: ResolvedKey = { root: 0, scale: "Minor" };
  declare edit: boolean;
  declare seek: boolean;
  declare restart: boolean;
  declare track: Session;
  declare generators: any[];
  declare pool: any[];
  declare programs: any[][];
  declare identities: Map<string, any>[];
  constructor(track: any, capacity: number, sr: number) {
    this.sr = sr;
    this.track = track;
    if (track) this.sourceKey = resolveTrackSourceKey(track);
    this.frame = 0;
    this.mode = -1;
    this.index = 0;
    this.pool = Array.from({ length: capacity }, slot);
    this.generators = this.pool.map((_, i) => ({
      source: "generator",
      id: i,
      high: false,
      velocity: 0,
      pitch: 48,
      duration: Infinity,
    }));
  }
  schedule(track: any, length: any, frames: number) {
    this.track = track;
    this.sourceKey = resolveTrackSourceKey(track);
    const clock = groove(track);
    this.programs = track.notes.map((ns: any, i: any) =>
      timeline(ns, length * (i ? 1 : track.bars), frames, i ? "scratch" : "score", clock)
    );
    this.identities = this.programs.map((rows) => new Map(rows.map((e) => [e.id, e])));
    this.seek = true;
  }
  choose(e: any) {
    const cfg = this.track.settings;
    let idle,
      tail,
      steal,
      legato,
      reserved,
      score = Infinity;
    for (let i = 0; i < this.pool.length; i++) {
      const v = this.pool[i];
      if (v.end === this.frame && v.source === e.source && v.link === e.id) return v;
      if (v.state === "idle") {
        idle ??= v;
        continue;
      }
      if (v.state === "release") {
        if (v.link && v.end === this.frame) {
          reserved ??= v;
          continue;
        }
        if (
          v.end === this.frame &&
          cfg.legato &&
          !v.mark?.staccato &&
          !v.link &&
          v.source === e.source
        )
          legato ??= v;
        if (!tail || v.released < tail.released) tail = v;
        continue;
      }
      const x = cfg.steal === "Lowest" ? v.pitch : cfg.steal === "Quietest" ? v.velocity : v.start;
      if (x < score) {
        score = x;
        steal = v;
      }
    }
    return legato || idle || tail || steal || reserved;
  }
  effectivePitch(rawPitch: number, source: string): number {
    if (isLiveSource(source)) return Math.max(0, Math.min(127, rawPitch));
    const mapped = this.keyMap
      ? remapPitch(rawPitch, this.keyMap.from ?? this.sourceKey, this.keyMap.to, this.keyMap.mode)
      : rawPitch;
    return Math.max(0, Math.min(127, qp(mapped + this.transpose)));
  }
  private generatorEffectivePitch(e: { pitch: number; [k: string]: unknown }): number {
    if (
      e.lastRawPitch === e.pitch &&
      e.lastKeyMap === this.keyMap &&
      e.lastSourceKey === this.sourceKey &&
      e.lastTranspose === this.transpose
    ) {
      return e.lastMappedPitch as number;
    }
    const mapped = this.effectivePitch(e.pitch, "generator");
    Object.assign(e, {
      lastRawPitch: e.pitch,
      lastKeyMap: this.keyMap,
      lastSourceKey: this.sourceKey,
      lastTranspose: this.transpose,
      lastMappedPitch: mapped,
    });
    return mapped;
  }
  hasActiveTriggerVoice(): boolean {
    return this.pool.some((v) => v.source === "trigger" && v.state !== "idle");
  }
  on(e: any, age = 0) {
    const v = this.choose(e);
    const linked =
      v.end === this.frame &&
      v.source === e.source &&
      (v.link === e.id || (this.track.settings.legato && !v.mark?.staccato));
    if (v.state === "held" && !linked) v.stolenAt = this.frame;
    v.sample = e.sample;
    v.state = "held";
    v.source = e.source;
    v.id = e.id;
    v.serial++;
    v.start = this.frame - age;
    v.pitch = this.effectivePitch(e.pitch, e.source);
    v.velocity = e.velocity;
    v.liveVelocity = e.velocity;
    v.mark = e.mark;
    v.link = e.link;
    v.slur = linked || e.slur;
    v.duration = e.duration;
    v.end = v.start + e.duration;
    v.off = e.off == null ? v.end : v.start + e.off - e.start;
    v.attack = !linked;
    v.quiet = 0;
    return v;
  }
  private releaseExpiredVoices(): void {
    for (const v of this.pool) {
      if (this.frame >= v.off || !isLiveSource(v.source)) release(v, this.frame);
    }
  }
  private updateVoicesOnBegin(changed: boolean, wrap: boolean): void {
    for (let i = 0; i < this.pool.length; i++) {
      const v = this.pool[i];
      if (changed && !(this.mode === -1 && isLiveSource(v.source))) {
        v.state = "idle";
        v.end = -1;
        v.link = null;
        this.generators[i].high = false;
      } else if (this.frame >= v.off || (!changed && wrap && isScoreSource(v.source))) {
        release(v, this.frame);
      }
    }
  }
  // Direct dispatch on the current render sample. No per-sample queue allocation.
  begin(mode: any, local: any, part: any) {
    const track = this.track,
      edit = mode || track.clip,
      rows = this.programs[mode];
    if (part?.family?.transport?.running === false) {
      this.edit = Boolean(edit);
      this.releaseExpiredVoices();
      return;
    }
    const changed = mode !== this.mode || edit !== this.edit || this.restart;
    this.restart = false;
    const wrap = local < this.local;
    if (changed || wrap || this.seek) this.index = 0;
    this.updateVoicesOnBegin(changed, wrap);
    if (edit) {
      if (this.seek && !changed && !wrap) {
        for (const v of this.pool) {
          if (v.state !== "held" || v.source === "pad" || v.source === "trigger") continue;
          const e = this.identities[mode].get(v.id);
          if (!e || local < e.start || local >= e.off) {
            release(v, this.frame);
            continue;
          }
          v.start = this.frame + e.start - local;
          v.off = this.frame + e.off - local;
          v.end = this.frame + e.end - local;
          v.duration = e.duration;
          v.mark = e.mark;
          v.slur = e.slur;
          v.link = e.link;
          v.pitch = this.effectivePitch(e.pitch, e.source);
          v.velocity = e.velocity;
        }
      }
      while (this.index < rows.length && rows[this.index].start <= local) {
        const e = rows[this.index++];
        if (local >= e.off) continue;
        if (this.seek && !changed && !wrap) {
          let held = false;
          for (let i = 0; i < this.pool.length; i++) {
            const v = this.pool[i];
            if (v.state === "held" && v.source === e.source && v.id === e.id) {
              held = true;
              break;
            }
          }
          if (held) continue;
        }
        this.on(e, local - e.start);
      }
    } else {
      const count = track.chord?.length || 1;
      for (let i = 0; i < count; i++) {
        const host = part.stacks[i * track.settings.unison],
          f = host.performance,
          e = this.generators[i];
        const stream = f.eventTap,
          high = (stream || f.gateTap)?.v > 0;
        e.pitch = (stream?.pitch ?? f.pitchTap?.v ?? 48) + host.interval;
        e.velocity = Math.max(0, Math.min(1, stream?.vel ?? f.velTap?.v ?? 1));
        if (high && (!e.high || (stream && e.sequence !== stream.id))) {
          if (e.slot?.source === "generator" && e.slot.id === i) release(e.slot, this.frame);
          e.slot = this.on(e);
          e.sequence = stream?.id;
        }
        const v = e.slot;
        if (v && v.source === "generator" && v.id === i) {
          if (!high) release(v, this.frame);
          else {
            v.pitch = this.generatorEffectivePitch(e);
            v.velocity = e.velocity;
          }
        }
        e.high = high;
      }
    }
    this.mode = mode;
    this.edit = edit;
    this.local = local;
    this.seek = false;
  }
  publish(h: any) {
    const v = this.pool[h.slot],
      f = h.performance,
      b = f.bus,
      gate = v.state === "held",
      mark = v.mark;
    const u = gate ? (this.frame - v.start) / v.duration : 0;
    const fresh = gate && h.serial !== v.serial;
    if (fresh) {
      h.serial = v.serial;
      h.started = this.frame;
      f.pulse = Math.ceil(this.sr * 0.002);
    }
    h.sampleLock = v.sample;
    h.attack = fresh && v.attack;
    b.Trigger.v = +(f.pulse > 0);
    if (f.pulse > 0) f.pulse--;
    const pitch =
      mark?.slides || mark?.vibrato || mark?.trill
        ? notePitchAt(v.pitch, mark, (this.frame - v.start) / v.duration, v.duration / this.sr)
        : v.pitch;
    let velocity = v.liveVelocity ?? v.velocity;
    if (gate) {
      velocity = mark?.dynamics
        ? noteVelocityAt(v.velocity, mark, Math.max(0, Math.min(1, u)))
        : v.velocity;
      v.liveVelocity = velocity;
    }
    b.Pitch.v = pitch;
    b.Velocity.v = velocity;
    b.Volume.v = velocity;
    b.Gate.v = +gate;
    b.Slur.v = +(gate && !!v.slur);
    b.Staccato.v = +(gate && !!mark?.staccato);
    b.Accent.v = gate && mark?.accent ? (mark.strength ?? 1) : 0;
    b.Pressure.v = gate
      ? (mark?.pressure ?? 0) * (1 - u) + (mark?.pressureEnd ?? mark?.pressure ?? 0) * u
      : 0;
    b.Timbre.v = gate
      ? (mark?.timbre ?? 0) * (1 - u) + (mark?.timbreEnd ?? mark?.timbre ?? 0) * u
      : 0;
    b.Bend.v = gate ? (mark?.bend ?? 0) * u : 0;
    if (this.edit) {
      h.note = pitch;
      h.vel = velocity;
      h.gate = +gate;
    } else {
      h.note = f.pitch;
      h.vel = f.velocity;
      h.gate = f.gate;
      if (v.state === "idle" && this.generators[h.slot].pitch != null)
        b.Pitch.v = this.generators[h.slot].pitch;
    }
  }
  finish(part: any) {
    const copies = this.track.settings.unison;
    for (let i = 0; i < this.pool.length; i++) {
      const v = this.pool[i];
      if (v.state !== "release") continue;
      let peak = 0;
      for (let u = 0; u < copies; u++) {
        const h = part.stacks[i * copies + u];
        peak = Math.max(peak, Math.abs(h.l), Math.abs(h.r));
        for (let k = 0; k < h.tail.length; k++)
          peak = Math.max(
            peak,
            Math.abs(h.tail[k].v),
            Math.abs(h.tail[k].l || 0),
            Math.abs(h.tail[k].r || 0)
          );
      }
      v.quiet = peak < 1e-5 ? v.quiet + 1 : 0;
      if (v.quiet > part.quietFrames) {
        v.state = "idle";
        if (part.family.sleep)
          for (let u = 0; u < copies; u++) {
            const h = part.stacks[i * copies + u];
            for (let k = 0; k < h.tail.length; k++) {
              const signal = h.tail[k];
              signal.v = 0;
              if (signal.l != null) signal.l = signal.r = 0;
            }
          }
      }
    }
    this.frame++;
  }
}
