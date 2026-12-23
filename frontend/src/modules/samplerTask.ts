// Keeps a sampler's zone table in step with its node and with recordings loaded on this thread.

import type { Recording } from "../audio/protocol";
import { registerRecordingSlab } from "../audio/slabRegistry";
import { SAMPLER_CFG_HEADER } from "../engine/dsp/solvers";
import type { BlockHook } from "../engine/dsp/types";
import type { ModuleNode } from "../engine/model";
import { asset, banks, mapping, ready } from "../samples/sampleBanks";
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

const SYNTH_ROLL_PROFILES: readonly number[] = [3, 1, 2, 2, 3, 1, 1, 0];
const SNARE_PATTERN = /snare|stick|rim/i;
const CYMBAL_PATTERN = /hh_|hat|crash|ride|cymbal|suspended|triangle/i;

function classifyBankRollProfile(bank: string): number {
  const info = banks[bank];
  if (!info || info.group === "Keys" || info.group === "Release") return 0;
  const text = `${bank} ${info.name}`;
  if (SNARE_PATTERN.test(text)) return 1;
  if (CYMBAL_PATTERN.test(text)) return 2;
  return 3;
}

// 0 = clean (keys/release/silent), 1 = snare buzz, 2 = cymbal wash, 3 = drum body
export function resolveSamplerRollProfile(sample: unknown): number {
  const bank = (sample as { bank?: string } | null)?.bank;
  if (bank) return classifyBankRollProfile(bank);
  if (typeof sample === "number") return SYNTH_ROLL_PROFILES[sample] ?? 3;
  return 3;
}

function writeReleases(dst: Float64Array, enabled: boolean): void {
  dst[6] = enabled ? 1 : 0;
  for (let i = 0; i < 6; i++) dst[7 + i] = enabled ? slabOf(asset("release", i)) : 0;
}

function writeZones(dst: Float64Array, zones: readonly Zone[], bank: string | undefined): void {
  dst[14] = zones.length;
  zones.forEach((z, i) => {
    const slab = slabOf(bank ? asset(bank, i) : pcm(z.file));
    dst.set([slab, z.lo, z.hi, z.layer, z.root - (z.cents ?? 0) / 100], SAMPLER_CFG_HEADER + i * 5);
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
  dst[13] = resolveSamplerRollProfile(n.sample);
  if (mapped && !bank) validateSampleMap(mapped);
  writeZones(dst, mapped?.zones ?? [], bank);
}

export function startSamplerTask(task: SamplerTask, n: ModuleNode): BlockHook {
  let loaded = "";
  return ({ kernel }) => {
    const bank = (n.sample as { bank?: string } | undefined)?.bank;
    const banksKey = `${bank ? ready(bank) : false},${bank === "grand" ? ready("release") : false}`;
    if (banksKey === loaded) return;
    loaded = banksKey;
    writeConfig(kernel.stateSlotView(task.configSlot), n, task);
  };
}
