// Keeps a sampler's zone table in step with its node and with recordings loaded on this thread.

import type { Recording } from "../audio/protocol";
import { registerRecordingSlab } from "../audio/slabRegistry";
import type { BlockHook } from "../engine/dsp/types";
import type { ModuleNode } from "../engine/model";
import { asset, mapping, ready } from "../samples/sampleBanks";
import { pcm, validateSampleMap } from "./percussionPcm";

export interface SamplerTask {
  readonly kind: "sampler";
  readonly nodeId: string;
  readonly configSlot: number;
  readonly stateSlot: number;
  readonly selectMode: number;
  readonly hasGate: boolean;
  readonly hasTrig: boolean;
}

interface Zone {
  readonly lo: number;
  readonly hi: number;
  readonly layer: number;
  readonly root: number;
  readonly cents?: number;
  readonly file?: unknown;
}

const slabOf = (rec: Recording | undefined) => (rec ? registerRecordingSlab(rec) : 0);

function writeReleases(dst: Float64Array, enabled: boolean): void {
  dst[6] = enabled ? 1 : 0;
  for (let i = 0; i < 6; i++) dst[7 + i] = enabled ? slabOf(asset("release", i)) : 0;
}

function writeZones(dst: Float64Array, zones: readonly Zone[], bank: string | undefined): void {
  dst[13] = zones.length;
  zones.forEach((z, i) => {
    const slab = slabOf(bank ? asset(bank, i) : pcm(z.file));
    dst.set([slab, z.lo, z.hi, z.layer, z.root - (z.cents ?? 0) / 100], 14 + i * 5);
  });
}

/** Writes the node's zones and slab ids into the sampler solver's configuration table. */
function writeConfig(dst: Float64Array, n: ModuleNode, task: SamplerTask): void {
  const mapped = mapping(n.sample);
  const bank = n.sample?.bank as string | undefined;
  const single = mapped ? 0 : registerRecordingSlab(pcm(n.sample));
  const wiring = [task.selectMode, Number(task.hasGate), Number(task.hasTrig)];
  dst.set([Number(Boolean(mapped)), mapped?.layers ?? 1, single, ...wiring]);
  writeReleases(dst, bank === "grand" && ready("release"));
  if (mapped && !bank) validateSampleMap(mapped);
  writeZones(dst, mapped?.zones ?? [], bank);
}

export function startSamplerTask(task: SamplerTask, n: ModuleNode): BlockHook {
  let loaded = "";
  return ({ kernel }) => {
    const bank = (n.sample as { bank?: string } | undefined)?.bank;
    const banks = `${bank ? ready(bank) : false},${bank === "grand" ? ready("release") : false}`;
    if (banks === loaded) return;
    loaded = banks;
    writeConfig(kernel.stateSlotView(task.configSlot), n, task);
  };
}
