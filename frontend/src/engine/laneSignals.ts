export const laneTypes = {
  Trigger: "trigger",
  Gate: "gate",
  Pitch: "pitch",
  Velocity: "velocity",
  Chance: "cv",
  Ratchets: "integer",
  Index: "integer",
  Nudge: "cv",
  Event: "event",
};
export const leadTypes = { Pitch: "pitch", Velocity: "velocity", Gate: "gate", Trigger: "trigger" };
export const heldPrefixes = ["mainHeld", "inst2Held", "inst3Held", "inst4Held"] as const;
export function heldPrefix(index: number): string {
  return index === 0 ? "mainHeld" : "inst" + (index + 1) + "Held";
}
export function isHeldPrefix(id: string): boolean {
  return /^(mainHeld|inst[2-4]Held)$/.test(id);
}
export function heldInstrumentIndex(id: string): number {
  if (id === "mainHeld") return 0;
  if (/^inst[2-4]Held$/.test(id)) return Number(id.slice(4, 5)) - 1;
  return -1;
}
export function lanePorts(count = 32, instCount = 4) {
  const ports: Record<string, any> = {};
  const limit = Math.max(1, Math.min(heldPrefixes.length, instCount));
  for (let h = 0; h < limit; h++) {
    const prefix = heldPrefixes[h];
    for (const [key, type] of Object.entries(leadTypes)) ports[prefix + "." + key] = type;
  }
  for (let i = 1; i <= count; i++) {
    const prefix = "pad" + i;
    for (const [key, type] of Object.entries(laneTypes)) ports[prefix + "." + key] = type;
  }
  return ports;
}
export const allLanes = lanePorts();
export function signalBank() {
  return Object.fromEntries(Object.keys(allLanes).map((k) => [k, { v: 0 }]));
}
export function attachLane(bank: any, index: number) {
  return Object.fromEntries(
    Object.keys(laneTypes).map((k) => [k, bank["pad" + (index + 1) + "." + k]])
  );
}
export function publishHit(d: any, sr: number) {
  const b = d.signals,
    e = b.Event,
    high = +(!d.silent && d.age * sr < d.event.duration);
  b.Trigger.v = +(!d.silent && d.age < 0.002);
  e.changed = high !== e.v || !!(high && d.fired);
  b.Gate.v = e.v = high;
  if (!d.fired || d.silent) return;
  b.Pitch.v = e.pitch = d.event.pitch;
  b.Velocity.v = e.vel = d.vol;
  e.id = d.event.id;
  b.Chance.v = d.hit.chance / 100;
  b.Ratchets.v = d.hit.repeat;
  b.Index.v = d.hit.index;
  b.Nudge.v = d.hit.shift / 240;
}
interface HeldVoice {
  started: number;
  performance: { bus: Record<string, { v: number }> };
}
function newestHeldVoice(part: { stacks: HeldVoice[] }): HeldVoice | undefined {
  let newest: HeldVoice | undefined;
  for (const v of part.stacks) {
    if (v.performance.bus.Gate.v && (!newest || v.started > newest.started)) newest = v;
  }
  return newest;
}
export function publishLead(bank: any, part: any, prefix = "mainHeld", silent = false) {
  const newest = !silent && part ? newestHeldVoice(part) : undefined;
  bank[prefix + ".Gate"].v = +Boolean(newest);
  bank[prefix + ".Trigger"].v = newest ? newest.performance.bus.Trigger.v : 0;
  if (newest) {
    bank[prefix + ".Pitch"].v = newest.performance.bus.Pitch.v;
    bank[prefix + ".Velocity"].v = newest.performance.bus.Velocity.v;
  }
}
