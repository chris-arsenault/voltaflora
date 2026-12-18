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
export function lanePorts(count = 32) {
  const ports: Record<string, any> = {};
  for (let i = 0; i <= count; i++) {
    const prefix = i ? "pad" + i : "mainHeld";
    for (const [key, type] of Object.entries(i ? laneTypes : leadTypes))
      ports[prefix + "." + key] = type;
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
export function publishLead(bank: any, part: any) {
  let newest;
  for (const v of part.stacks)
    if (v.performance.bus.Gate.v && (!newest || v.started > newest.started)) newest = v;
  bank["mainHeld.Gate"].v = +!!newest;
  bank["mainHeld.Trigger"].v = newest?.performance.bus.Trigger.v || 0;
  if (newest) {
    bank["mainHeld.Pitch"].v = newest.performance.bus.Pitch.v;
    bank["mainHeld.Velocity"].v = newest.performance.bus.Velocity.v;
  }
}
