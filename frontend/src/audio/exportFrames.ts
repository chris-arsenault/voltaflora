import type { Session } from "../engine/model";
import { duration } from "../sequencing/music";
import { seconds } from "../sequencing/rhythm";

export const EXPORT_RATE = 44100;

export function arrangementFrames(g: Session, scratch = false) {
  const bars = g.loop ? g.loop[1] - g.loop[0] : duration(g);
  const frames = Math.round(seconds(g) * EXPORT_RATE * (scratch ? 1 : bars));
  if (!Number.isFinite(frames) || frames <= 0) throw Error("Invalid render duration");
  return frames;
}

export function exportFrames(g: Session, scratch = false) {
  const frames = arrangementFrames(g, scratch);
  if (frames > EXPORT_RATE * 300) throw Error("Render up to five minutes at once");
  return frames;
}
