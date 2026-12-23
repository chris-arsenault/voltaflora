import { SPECTRUM_BINS, SPECTRUM_PACKET_LEN } from "../../audio/spectrum";
import type { DspKernelHandle } from "../../audio/wasmInstance";

export function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function packetBufferLength(domain: string): number {
  const sizes: Record<string, number> = {
    notes: 97,
    buffer: 258,
    event: 70,
    excitation: 33,
    spectrum: SPECTRUM_PACKET_LEN,
  };
  return sizes[domain] ?? 0;
}

function ensureF32(obj: Record<string, unknown>, key: string, len: number): Float32Array {
  let arr = obj[key] as Float32Array | undefined;
  if (!arr) {
    arr = new Float32Array(len);
    obj[key] = arr;
  }
  return arr;
}

function ensureF64(obj: Record<string, unknown>, key: string, len: number): Float64Array {
  let arr = obj[key] as Float64Array | undefined;
  if (!arr) {
    arr = new Float64Array(len);
    obj[key] = arr;
  }
  return arr;
}

function readEventPacketOut(view: Float64Array, outCell: Record<string, unknown>): void {
  outCell.id = view[1];
  outCell.changed = view[2] > 0.5;
  outCell.frame = view[3];
  outCell.time = view[3];
  const count = view[4] | 0;
  outCell.count = count;
  if (count <= 0) {
    outCell.pitch = view[5];
    outCell.vel = view[37];
    return;
  }
  const p = ensureF64(outCell, "pitches", 32);
  const v = ensureF64(outCell, "velocities", 32);
  for (let i = 0; i < count; i++) {
    p[i] = view[5 + i];
    v[i] = view[37 + i];
  }
  outCell.pitch = p[0];
  outCell.vel = v[0];
}

function readNotesOrExciteOut(
  view: Float64Array,
  domain: string,
  outCell: Record<string, unknown>
): void {
  const count = Math.min(32, Math.max(0, view[0] | 0));
  const d = ensureF32(outCell, "data", 32);
  for (let i = 0; i < count; i++) d[i] = view[1 + i];
  if (domain !== "notes") return;
  const vel = ensureF32(outCell, "velocities", 32);
  let age = outCell.ages as Float64Array | undefined;
  if (!age) {
    age = new Float64Array(32);
    outCell.ages = age;
  }
  for (let i = 0; i < count; i++) {
    vel[i] = view[33 + i];
    age[i] = view[65 + i];
  }
}

export function readPacketOutput(
  kernel: DspKernelHandle,
  slot: number,
  domain: string,
  outCell: Record<string, unknown>
): void {
  const view = kernel.stateSlotView(slot);
  if (!view.length) return;
  if (domain === "event") {
    readEventPacketOut(view, outCell);
  } else if (domain === "spectrum") {
    const revision = view[2 * SPECTRUM_BINS];
    if (outCell.revision === revision && outCell.spectrumOffset === view.byteOffset) return;
    ensureF32(outCell, "data", SPECTRUM_BINS).set(view.subarray(0, SPECTRUM_BINS));
    ensureF32(outCell, "centers", SPECTRUM_BINS).set(
      view.subarray(SPECTRUM_BINS, 2 * SPECTRUM_BINS)
    );
    outCell.revision = revision;
    outCell.spectrumOffset = view.byteOffset;
    outCell.ready = revision > 0;
  } else if (domain === "buffer") {
    const d = ensureF32(outCell, "data", 256);
    for (let i = 0; i < 256; i++) d[i] = view[1 + i];
    outCell.ready = view[257] > 0.5;
  } else {
    readNotesOrExciteOut(view, domain, outCell);
  }
}
