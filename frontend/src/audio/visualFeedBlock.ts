import type { WatchColMeta } from "../engine/dsp/partWatch";
import {
  advancePureBinaryBlock,
  advancePureCvBlock,
  createInitialDecimatedState,
  createSampleRing,
  type DecimatedState,
  type SampleRing,
} from "./sampleRing";

export { createSampleRing, type SampleRing };

export interface VisualCellLike {
  v: number;
  l?: number;
  r?: number;
  tapped?: boolean;
  changed?: boolean;
  pitch?: unknown;
  vel?: unknown;
  selected?: unknown;
  data?: Float32Array;
  contract: { domain: string; binHz?: number };
}

export type VisualSnapshot = Record<string, unknown>;

export type BlockWatchJob = (
  watchView: Float64Array,
  wStride: number,
  frames: number,
  colMap: WeakMap<object, WatchColMeta>
) => boolean;

interface DecimatedConfig {
  step: number;
  audio: boolean;
  stereo: boolean;
  percussion: boolean;
  binary: boolean;
  event: boolean;
  left: SampleRing;
  right: SampleRing | null;
}

function updateAudioPeaks(st: DecimatedState, cfg: DecimatedConfig, v: number, vr: number): void {
  const av = Math.abs(v);
  if (av > st.peak) st.peak = av;
  if (cfg.stereo) {
    const ar = Math.abs(vr);
    if (ar > st.peakR) st.peakR = ar;
  }
  if (cfg.percussion && av > st.latched) st.latched = av;
}

function updateBinaryLatch(
  st: DecimatedState,
  event: boolean,
  v: number,
  evChanged: boolean,
  evPitch: unknown,
  evVel: unknown
): void {
  const high = v > 0;
  const edge = !st.prev || (event && evChanged);
  if (high && edge) {
    st.count++;
    st.last = st.frame;
    st.latched = 1;
    if (event) {
      st.pitch = evPitch;
      st.velocity = evVel;
    }
  }
  st.prev = high;
}

function pickDecimatedValue(st: DecimatedState, cfg: DecimatedConfig, v: number): number {
  if (cfg.percussion) return st.latched;
  if (cfg.binary) return +(st.prev || st.latched);
  return v;
}

function stepDecimatedSample(
  st: DecimatedState,
  cfg: DecimatedConfig,
  v: number,
  vr: number,
  evChanged: boolean,
  evPitch: unknown,
  evVel: unknown
): void {
  ++st.frame;
  if (cfg.audio) updateAudioPeaks(st, cfg, v, vr);
  if (cfg.binary) updateBinaryLatch(st, cfg.event, v, evChanged, evPitch, evVel);
  if (++st.start >= cfg.step) {
    cfg.left.push(pickDecimatedValue(st, cfg, v));
    if (cfg.stereo) cfg.right!.push(vr);
    st.start = 0;
    st.latched = 0;
  }
}

function advanceGeneralDecimatedBlock(
  st: DecimatedState,
  cfg: DecimatedConfig,
  watchView: Float64Array,
  wStride: number,
  meta: WatchColMeta,
  cell: VisualCellLike,
  frames: number
): void {
  const { colL, colR, colChanged, colPitch, colVel } = meta;
  for (let f = 0, base = 0; f < frames; f++, base += wStride) {
    const v = watchView[base + colL];
    const vr = cfg.stereo && colR >= 0 ? watchView[base + colR] : 0;
    const ch =
      cfg.event && colChanged >= 0 ? watchView[base + colChanged] > 0.5 : Boolean(cell.changed);
    const pt = cfg.event && colPitch >= 0 ? watchView[base + colPitch] : cell.pitch;
    const vl = cfg.event && colVel >= 0 ? watchView[base + colVel] : cell.vel;
    stepDecimatedSample(st, cfg, v, vr, ch, pt, vl);
  }
}

function pushMonoAudioStream(
  cell: VisualCellLike,
  left: SampleRing,
  st: DecimatedState,
  jobs: Array<() => void>,
  blockJobs: BlockWatchJob[]
): void {
  jobs.push(() => {
    const v = cell.v;
    const abs = v < 0 ? -v : v;
    if (abs > st.peak) st.peak = abs;
    left.push(v);
  });
  let cachedMap: WeakMap<object, WatchColMeta> | null = null;
  let cachedMeta: WatchColMeta | undefined;
  blockJobs.push((watchView, wStride, frames, colMap) => {
    if (colMap !== cachedMap) {
      cachedMap = colMap;
      cachedMeta = colMap.get(cell);
    }
    if (!cachedMeta || cachedMeta.colL < 0) return false;
    const pk = left.pushStrided(watchView, cachedMeta.colL, wStride, frames);
    if (pk > st.peak) st.peak = pk;
    return true;
  });
}

function pushStereoAudioStream(
  cell: VisualCellLike,
  left: SampleRing,
  right: SampleRing,
  st: DecimatedState,
  jobs: Array<() => void>,
  blockJobs: BlockWatchJob[]
): void {
  jobs.push(() => {
    const vl = cell.l || 0;
    const vr = cell.r || 0;
    st.peak = Math.max(st.peak, Math.abs(vl));
    st.peakR = Math.max(st.peakR, Math.abs(vr));
    left.push(vl);
    right.push(vr);
  });
  let cachedMap: WeakMap<object, WatchColMeta> | null = null;
  let cachedMeta: WatchColMeta | undefined;
  blockJobs.push((watchView, wStride, frames, colMap) => {
    if (colMap !== cachedMap) {
      cachedMap = colMap;
      cachedMeta = colMap.get(cell);
    }
    if (!cachedMeta || cachedMeta.colL < 0) return false;
    st.peak = Math.max(st.peak, left.pushStrided(watchView, cachedMeta.colL, wStride, frames));
    if (cachedMeta.colR >= 0) {
      st.peakR = Math.max(st.peakR, right.pushStrided(watchView, cachedMeta.colR, wStride, frames));
    } else {
      for (let f = 0; f < frames; f++) right.push(0);
    }
    return true;
  });
}

function pushExcitationStream(
  cell: VisualCellLike,
  lanes: Float32Array,
  jobs: Array<() => void>,
  blockJobs: BlockWatchJob[]
): void {
  jobs.push(() => {
    const data = cell.data;
    if (!data) return;
    for (let j = 0; j < cell.v; j++) lanes[j] = Math.max(lanes[j], Math.abs(data[j]));
  });
  blockJobs.push((watchView, wStride, frames, colMap) => {
    const meta = colMap.get(cell);
    if (!meta || meta.colL < 0 || meta.colExcite < 0) return false;
    for (let f = 0, base = 0; f < frames; f++, base += wStride) {
      const n = Math.min(32, watchView[base + meta.colL]);
      const eBase = base + meta.colExcite;
      for (let j = 0; j < n; j++) {
        const av = Math.abs(watchView[eBase + j]);
        if (av > lanes[j]) lanes[j] = av;
      }
    }
    return true;
  });
}

function registerDecimatedStream(
  cell: VisualCellLike,
  st: DecimatedState,
  cfg: DecimatedConfig,
  jobs: Array<() => void>,
  blockJobs: BlockWatchJob[]
): void {
  const isPureCv = !cfg.audio && !cfg.binary && !cfg.percussion && !cfg.stereo;
  const isPureBinary = !cfg.audio && cfg.binary && !cfg.event && !cfg.percussion && !cfg.stereo;
  jobs.push(() => {
    const v = cfg.stereo ? cell.l || 0 : cell.v;
    const vr = cfg.stereo ? cell.r || 0 : 0;
    stepDecimatedSample(st, cfg, v, vr, Boolean(cell.changed), cell.pitch, cell.vel);
  });
  let cachedMap: WeakMap<object, WatchColMeta> | null = null;
  let cachedMeta: WatchColMeta | undefined;
  blockJobs.push((watchView, wStride, frames, colMap) => {
    if (colMap !== cachedMap) {
      cachedMap = colMap;
      cachedMeta = colMap.get(cell);
    }
    if (!cachedMeta || cachedMeta.colL < 0) return false;
    if (isPureCv) {
      advancePureCvBlock(st, cfg.step, cfg.left, watchView, wStride, cachedMeta.colL, frames);
    } else if (isPureBinary) {
      advancePureBinaryBlock(st, cfg.step, cfg.left, watchView, wStride, cachedMeta.colL, frames);
    } else {
      advanceGeneralDecimatedBlock(st, cfg, watchView, wStride, cachedMeta, cell, frames);
    }
    return true;
  });
}

const PACKET_DOMAINS = new Set(["notes", "buffer", "spectrum", "excitation"]);

function formatPacketSnapshot(
  type: string,
  cell: VisualCellLike,
  lanes: Float32Array | null,
  out: VisualSnapshot
): VisualSnapshot {
  if (lanes) {
    out.data = lanes.slice(0, cell.v);
    lanes.fill(0);
  } else if (cell.data) {
    out.data = cell.data.slice(0, type === "notes" ? cell.v : cell.data.length);
  }
  if (type === "spectrum") out.binHz = cell.contract.binHz;
  return out;
}

function buildVisualSnapshotReader(
  cell: VisualCellLike,
  sr: number,
  type: string,
  packet: boolean,
  audio: boolean,
  stereo: boolean,
  binary: boolean,
  left: SampleRing,
  right: SampleRing | null,
  st: DecimatedState,
  lanes: Float32Array | null
): (selected?: boolean) => VisualSnapshot | undefined {
  return (selected = true) => {
    if (!selected) {
      st.peak = st.peakR = 0;
      lanes?.fill(0);
      return undefined;
    }
    const out: VisualSnapshot = { type, value: cell.v, selected: cell.selected };
    if (packet) return formatPacketSnapshot(type, cell, lanes, out);
    out.history = left.read();
    if (stereo) out.right = right!.read();
    if (audio) {
      out.peak = st.peak;
      out.peakR = st.peakR;
      st.peak = st.peakR = 0;
    }
    if (binary) {
      out.count = st.count;
      out.flash = st.frame - st.last < sr * 0.09;
      out.pitch = st.pitch;
      out.velocity = st.velocity;
    }
    return out;
  };
}

function attachNonPacketJobs(
  cell: VisualCellLike,
  sr: number,
  fullRateAudio: boolean,
  cfgBase: Omit<DecimatedConfig, "step">,
  st: DecimatedState,
  jobs: Array<() => void>,
  blockJobs: BlockWatchJob[]
): void {
  if (fullRateAudio && cfgBase.stereo) {
    pushStereoAudioStream(cell, cfgBase.left, cfgBase.right!, st, jobs, blockJobs);
    return;
  }
  if (fullRateAudio) {
    pushMonoAudioStream(cell, cfgBase.left, st, jobs, blockJobs);
    return;
  }
  const step = Math.max(1, Math.round(sr / (cfgBase.percussion ? 240 : 120)));
  registerDecimatedStream(cell, st, { ...cfgBase, step }, jobs, blockJobs);
}

function classifyVisualDomain(type: string, percussion: boolean) {
  const stereo = type === "stereo";
  const audio = type === "audio" || stereo;
  const event = type === "event";
  const binary = type === "trigger" || type === "gate" || event;
  const packet = PACKET_DOMAINS.has(type);
  const fullRateAudio = audio && !percussion;
  return { stereo, audio, event, binary, packet, fullRateAudio, size: fullRateAudio ? 512 : 144 };
}

export function createVisualStream(
  cell: VisualCellLike,
  sr: number,
  jobs: Array<() => void>,
  blockJobs: BlockWatchJob[],
  percussion = false
): (selected?: boolean) => VisualSnapshot | undefined {
  cell.tapped = true;
  const type = cell.contract.domain;
  const d = classifyVisualDomain(type, percussion);
  const left = createSampleRing(d.size);
  const right = d.stereo ? createSampleRing(d.size) : null;
  const st = createInitialDecimatedState();
  const lanes = type === "excitation" ? new Float32Array(32) : null;
  if (lanes) pushExcitationStream(cell, lanes, jobs, blockJobs);
  if (!d.packet) {
    const cfg = {
      audio: d.audio,
      stereo: d.stereo,
      percussion,
      binary: d.binary,
      event: d.event,
      left,
      right,
    };
    attachNonPacketJobs(cell, sr, d.fullRateAudio, cfg, st, jobs, blockJobs);
  }
  return buildVisualSnapshotReader(
    cell,
    sr,
    type,
    d.packet,
    d.audio,
    d.stereo,
    d.binary,
    left,
    right,
    st,
    lanes
  );
}
