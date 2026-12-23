import type { ModuleNode } from "../engine/model";

export const DELAY_MODES = ["Auto", "Linked", "Split"];

/** `sides` runs separate left and right lines. `split` also gives them separate times. */
export function delayLayout(n: ModuleNode, inputDomain?: string) {
  const mode = n.mode ?? "Auto";
  const stereo = inputDomain === "stereo";
  const split = mode === "Split" || (mode === "Auto" && stereo);
  return { sync: Boolean(n.sync), split, sides: split || stereo };
}

export function validDelayConfig(n: ModuleNode): boolean {
  return (
    (n.sync === undefined || typeof n.sync === "boolean") &&
    (n.mode === undefined || DELAY_MODES.includes(n.mode))
  );
}

export function delayControlShown(n: ModuleNode, key: string, inputDomain?: string): boolean {
  const { sync, split, sides } = delayLayout(n, inputDomain);
  const shown: Record<string, boolean> = {
    Time: !sync,
    Division: sync,
    TimeR: split && !sync,
    DivisionR: split && sync,
    PingPong: sides,
    Cross: sides && n.p.PingPong < 0.5,
    Age: n.p.Type >= 0.25,
  };
  return shown[key] ?? true;
}

export function delayControlLabel(n: ModuleNode, key: string, inputDomain?: string): string {
  if (key === "PingPong") return "Ping\u00a0pong";
  if (key === "TimeR" || key === "DivisionR") return "Right";
  if (key === "Time" || key === "Division")
    return delayLayout(n, inputDomain).split ? "Left" : "Time";
  return key;
}
