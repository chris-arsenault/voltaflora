import type { Recording } from "./protocol";
import type { DspKernelHandle } from "./wasmInstance";

interface SlabRecord {
  rec: Recording;
  gen: number;
}

let nextSlabId = 1;
let globalGeneration = 0;
const recordingIds = new WeakMap<Recording, number>();
const slabsById = new Map<number, SlabRecord>();
const freedSlabIds: Array<{ id: number; gen: number }> = [];
const instanceSyncedGen = new WeakMap<object, number>();

export function registerRecordingSlab(rec: Recording): number {
  const existing = recordingIds.get(rec);
  if (existing !== undefined) {
    if (!slabsById.has(existing)) {
      slabsById.set(existing, { rec, gen: ++globalGeneration });
    }
    return existing;
  }
  const id = nextSlabId++;
  recordingIds.set(rec, id);
  slabsById.set(id, { rec, gen: ++globalGeneration });
  return id;
}

export function allocateDynamicSlabId(): number {
  return nextSlabId++;
}

export function updateDynamicSlab(slabId: number, rec: Recording): void {
  slabsById.set(slabId, { rec, gen: ++globalGeneration });
}

export function releaseDynamicSlab(slabId: number): void {
  if (slabsById.delete(slabId)) {
    freedSlabIds.push({ id: slabId, gen: ++globalGeneration });
  }
}

export function getSlabRecording(slabId: number): Recording | undefined {
  return slabsById.get(slabId)?.rec;
}

export function getSlabGeneration(): number {
  return globalGeneration;
}

let sampleLockResolver: ((lock: unknown) => number) | null = null;

export function registerSampleLockSlabResolver(fn: (lock: unknown) => number): void {
  sampleLockResolver = fn;
}

export function resolveSampleLockPlus1(lock: unknown): number {
  return lock != null && sampleLockResolver ? sampleLockResolver(lock) : 0;
}

export function syncSlabsToKernel(kernel: DspKernelHandle): void {
  const token = kernel.instanceToken;
  const lastGen = instanceSyncedGen.get(token) ?? 0;
  if (lastGen === globalGeneration) return;
  for (const [id, entry] of slabsById) {
    if (entry.gen > lastGen) {
      kernel.uploadSlab(id, entry.rec.rate, entry.rec.left, entry.rec.right);
    }
  }
  for (const freed of freedSlabIds) {
    if (freed.gen > lastGen && !slabsById.has(freed.id)) {
      kernel.freeSlab(freed.id);
    }
  }
  instanceSyncedGen.set(token, globalGeneration);
}
