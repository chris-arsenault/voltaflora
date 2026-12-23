// Keeps a sampler's zone table in step with its node and with recordings loaded on this thread.

import type { Recording } from "../audio/protocol";
import { registerRecordingSlab } from "../audio/slabRegistry";
import { SAMPLER_CFG_HEADER, SAMPLER_ZONE_STRIDE } from "../engine/dsp/solvers";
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

const SYNTH_ROLL_PROFILES: readonly number[] = [4, 1, 2, 2, 4, 1, 1, 0];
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

// 0 = clean (keys/release/silent), 1 = snare, 2 = cymbal, 3 = drum body, 4 = drum tone without a stick contact
export function resolveSamplerRollProfile(sample: unknown): number {
  const bank = (sample as { bank?: string } | null)?.bank;
  if (bank) return classifyBankRollProfile(bank);
  if (typeof sample === "number") return SYNTH_ROLL_PROFILES[sample] ?? 3;
  return 3;
}

interface Attack {
  /** Frames before the stick contact. */
  readonly onset: number;
  /** Milliseconds until the recording reaches most of its peak. */
  readonly rise: number;
  /** Level just after the contact as a share of the recording's peak, 0..1. */
  readonly share: number;
}

const NO_ATTACK: Attack = { onset: 0, rise: 0, share: 1 };
const attacks = new WeakMap<Recording, Attack>();
const SHAKE_LEAD_MS = 8;
const ATTACK_MS = 6;

/** Finds where a recording speaks, so rolled strokes skip its lead-in. */
export function measureAttack(rec: Recording | undefined): Attack {
  if (!rec) return NO_ATTACK;
  const known = attacks.get(rec);
  if (known) return known;
  const hop = Math.max(1, Math.round(rec.rate * 0.0005));
  const hops = Math.min(Math.floor(rec.left.length / hop), 1000);
  const levels = Array.from({ length: hops }, (_, k) => {
    let sum = 0;
    for (let i = k * hop; i < (k + 1) * hop; i++) sum += rec.left[i] ** 2 + rec.right[i] ** 2;
    return Math.sqrt(sum);
  });
  const peak = levels.reduce((a, b) => Math.max(a, b), 0);
  const reach = (share: number) =>
    peak > 0
      ? Math.max(
          0,
          levels.findIndex((x) => x >= peak * share)
        ) * 0.5
      : 0;
  const first = reach(0.1);
  const rise = reach(0.7);
  // Shakes have no stick contact, so start them just before their loudest moment.
  const startMs = first > 8 ? Math.max(first, rise - SHAKE_LEAD_MS) : first - 0.5;
  const from = Math.max(0, Math.round(startMs * 2));
  const spoken = levels.slice(from, from + ATTACK_MS * 2).reduce((a, b) => Math.max(a, b), 0);
  const attack = {
    onset: Math.max(0, Math.round((startMs * rec.rate) / 1000)),
    rise,
    share: peak > 0 ? spoken / peak : 1,
  };
  attacks.set(rec, attack);
  return attack;
}

function writeReleases(dst: Float64Array, enabled: boolean): void {
  dst[6] = enabled ? 1 : 0;
  for (let i = 0; i < 6; i++) dst[7 + i] = enabled ? slabOf(asset("release", i)) : 0;
}

function writeZones(dst: Float64Array, zones: readonly Zone[], bank: string | undefined): void {
  dst[14] = zones.length;
  zones.forEach((z, i) => {
    const rec = bank ? asset(bank, i) : pcm(z.file);
    const { onset, rise, share } = dst[13] ? measureAttack(rec) : NO_ATTACK;
    const root = z.root - (z.cents ?? 0) / 100;
    dst.set(
      [slabOf(rec), z.lo, z.hi, z.layer, root, onset, rise, share],
      SAMPLER_CFG_HEADER + i * SAMPLER_ZONE_STRIDE
    );
  });
}

/** Mapped samples carry an attack per zone, so this covers single recordings only. */
function writeSingleAttack(dst: Float64Array, n: ModuleNode): void {
  const single = dst[13] && !mapping(n.sample);
  const { onset, share } = single ? measureAttack(pcm(n.sample)) : NO_ATTACK;
  dst.set([onset, share], 15);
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
  writeSingleAttack(dst, n);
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
