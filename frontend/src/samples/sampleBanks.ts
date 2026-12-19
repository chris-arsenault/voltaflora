import type { Session, Patch, ModuleNode } from "../engine/model";
import { banks } from "./banks";
export { banks };
import type { Recording, RackConnection } from "../audio/protocol";
const cache = new Map<string, { data: Recording; zones: Recording[] }>(),
  pending = new Map<string, Promise<void>>(),
  sent = new Set<string>();
let selection = 0,
  activeKeys = new Set();
export function releaseUnused(keep: string[]) {
  for (const key of cache.keys())
    if (!keep.includes(key) && !previews.has(key)) {
      cache.delete(key);
      sent.delete(key);
    }
}
export function installBank(key: string, data: Recording) {
  const zones = banks[key].zones.map((z) => {
    const i = Math.round(z.start * data.rate),
      j = i + Math.floor(z.duration * data.rate);
    return { left: data.left.subarray(i, j), right: data.right.subarray(i, j), rate: data.rate };
  });
  cache.set(key, { data, zones });
}
export function asset(key: string, i: number) {
  return cache.get(key)?.zones[i];
}
export function ready(key: string) {
  return cache.has(key);
}
async function load(key: string, work?: RackConnection) {
  if (typeof key !== "string" || !Object.hasOwn(banks, key)) throw Error("Unknown instrument");
  if (!ready(key)) {
    if (!pending.has(key))
      pending.set(
        key,
        (async () => {
          const base = import.meta.env.BASE_URL || "/";
          const response = await fetch(base + "audio/" + key + "-1.mp3", { cache: "force-cache" });
          if (!response.ok) throw Error("Could not load " + banks[key].name);
          const rate = banks[key].group === "Keys" ? 32000 : 44100;
          const audio = await new OfflineAudioContext(2, 1, rate).decodeAudioData(
            await response.arrayBuffer()
          );
          const left = audio.getChannelData(0),
            right = audio.numberOfChannels > 1 ? audio.getChannelData(1) : left;
          installBank(key, { rate, left, right });
        })().finally(() => pending.delete(key))
      );
    await pending.get(key);
  }
  if (work && !sent.has(key)) {
    work.port.postMessage({ bank: key, data: cache.get(key)!.data });
    sent.add(key);
  }
}
export function loadBanks(g: Session, work?: RackConnection) {
  const needed = new Set<string>();
  for (const rack of [
    g,
    ...(g.layers || []),
    ...(g.kit?.pads || []).map((p: any) => p.patch),
    g.kit?.bus,
  ]) {
    for (const n of rack?.nodes || [])
      if (n.sample?.bank) {
        needed.add(n.sample.bank);
        if (n.sample.bank === "grand") needed.add("release");
      }
  }
  activeKeys = needed;
  const serial = ++selection;
  return Promise.all([...needed].map((k) => load(k, work))).then(() => {
    if (serial !== selection) return;
    const keep = [...needed];
    releaseUnused(keep);
    work?.port.postMessage({ retainBanks: keep });
  });
}
export function mapping(sample: any) {
  if (sample?.bank) {
    if (
      typeof sample.bank !== "string" ||
      !Object.hasOwn(banks, sample.bank) ||
      sample.version !== 1
    )
      throw Error("Unknown instrument or bank version");
    return banks[sample.bank];
  }
  if (sample?.zones) return sample;
}

// A short preview can share loaded PCM without evicting the active instrument.
const previews = new Map<string, number>();
export async function previewBanks(g: Patch) {
  const keys = [...new Set(g.nodes.map((n: ModuleNode) => n.sample?.bank).filter(Boolean))];
  if (keys.includes("grand")) keys.push("release");
  for (const k of keys) previews.set(k, (previews.get(k) || 0) + 1);
  const done = () => {
    for (const k of keys) {
      const count = previews.get(k)! - 1;
      if (count) previews.set(k, count);
      else {
        previews.delete(k);
        if (!activeKeys.has(k)) {
          cache.delete(k);
          sent.delete(k);
        }
      }
    }
  };
  try {
    await Promise.all(keys.map((k) => load(k)));
    return done;
  } catch (e: any) {
    done();
    throw e;
  }
}
