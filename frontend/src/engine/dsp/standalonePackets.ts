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
    spectrum: 33,
  };
  return sizes[domain] ?? 0;
}

function writeNotesPacket(view: Float64Array, cell: Record<string, unknown>): void {
  const count = Math.min(32, Math.max(0, num(cell.v) | 0));
  view[0] = count;
  const data = cell.data as ArrayLike<number> | undefined;
  const vels = cell.velocities as ArrayLike<number> | undefined;
  const ages = cell.ages as ArrayLike<number> | undefined;
  for (let i = 0; i < count; i++) {
    view[1 + i] = data ? num(data[i], 60) : 60;
    view[33 + i] = vels ? num(vels[i], 1) : 1;
    view[65 + i] = ages ? num(ages[i], i) : i;
  }
}

function writeEventPacket(view: Float64Array, cell: Record<string, unknown>): void {
  view[0] = num(cell.v);
  view[1] = num(cell.id);
  view[2] = cell.changed ? 1 : 0;
  view[3] = num(cell.frame ?? cell.time);
  const pitches = cell.pitches as ArrayLike<number> | undefined;
  const vels = (cell.velocities ?? cell.vels) as ArrayLike<number> | undefined;
  const count = num(cell.count) | 0;
  view[4] = count;
  if (count > 0 && pitches) {
    const limit = Math.min(32, count);
    for (let i = 0; i < limit; i++) {
      view[5 + i] = num(pitches[i], 60);
      view[37 + i] = vels ? num(vels[i], 1) : 1;
    }
    return;
  }
  view[5] = num(cell.pitch, 60);
  view[37] = num(cell.vel);
}

function writeExcitationPacket(view: Float64Array, cell: Record<string, unknown>): void {
  const data = cell.data as ArrayLike<number> | undefined;
  if (!data) return;
  const c = Math.min(32, num(cell.v, data.length) | 0);
  view[0] = c;
  for (let i = 0; i < c; i++) view[1 + i] = num(data[i]);
}

function writeFixedArrayPacket(
  view: Float64Array,
  cell: Record<string, unknown>,
  startOffset: number,
  maxLen: number,
  readyOffset: number
): void {
  const data = cell.data as ArrayLike<number> | undefined;
  if (startOffset > 0) view[0] = 0;
  if (data) {
    const n = Math.min(maxLen, data.length);
    for (let i = 0; i < n; i++) view[startOffset + i] = num(data[i]);
  }
  view[readyOffset] = (cell.ready ?? Boolean(data)) ? 1 : 0;
}

function writeArrayPacket(view: Float64Array, domain: string, cell: Record<string, unknown>): void {
  if (domain === "excitation") {
    writeExcitationPacket(view, cell);
    return;
  }
  if (domain === "spectrum") {
    writeFixedArrayPacket(view, cell, 0, 32, 32);
    return;
  }
  writeFixedArrayPacket(view, cell, 1, 256, 257);
}

export function syncPacketInput(
  kernel: DspKernelHandle,
  slot: number,
  domain: string,
  cell: Record<string, unknown>
): void {
  const view = kernel.stateSlotView(slot);
  if (!view.length) return;
  if (domain === "notes") writeNotesPacket(view, cell);
  else if (domain === "event") writeEventPacket(view, cell);
  else writeArrayPacket(view, domain, cell);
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
    const d = ensureF32(outCell, "data", 32);
    for (let i = 0; i < 32; i++) d[i] = view[i];
    outCell.ready = view[32] > 0.5;
  } else if (domain === "buffer") {
    const d = ensureF32(outCell, "data", 256);
    for (let i = 0; i < 256; i++) d[i] = view[1 + i];
    outCell.ready = view[257] > 0.5;
  } else {
    readNotesOrExciteOut(view, domain, outCell);
  }
}
