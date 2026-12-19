import type { KernelContext } from "../engine/model";
import { createAnalogTracker, shapeAnalogOsc } from "./analog";
// Closed elliptical scan on a corrugated surface. The coordinate outputs
// are bipolar control signals, while the height is the audio waveform.
const tau = Math.PI * 2;
export function height(x: number, y: number, fold: any) {
  const grain = Math.sin(3 * x + 2 * y) * Math.cos(4 * y - x);
  return Math.sin(2.3 * x - 1.4 * y + fold * grain) * 0.78 + Math.sin(4 * y + 2 * x) * 0.22;
}
export const terrain = {
  name: "Canopy",
  color: "#ffa1cd",
  inputs: { Pitch: ["pitch"], X: ["cv", "audio"], Y: ["cv", "audio"] },
  outputs: { Out: "audio", Xpos: "cv", Ypos: "cv" },
  params: { Radius: [0.02, 0.96, 0.42, ""], Tilt: [0.05, 1, 0.57, ""], Relief: [0, 6, 1.4, ""] },
  pitched: true,
  defaults: { Pitch: 48 },
  description:
    "Wave-terrain oscillator. Scan a contour with a pitched ellipse. X and Y offset its center. Relief warps the surface.",
  prepare({ r, o, p, s, sr, n, host }: KernelContext) {
    const tracker = createAnalogTracker(n.id, host, sr, false);
    return () => {
      const cfg = tracker.step(n.analog);
      if (cfg.on && !s.analogInit) {
        s.analogInit = 1;
        s.a = (s.a + tracker.freePhase) % 1;
      }
      const hz = 440 * 2 ** ((r.Pitch.v + tracker.pitchSemitones() - 69) / 12);
      s.a = (s.a + Math.min(0.42, hz / sr)) % 1;
      s.cx = 0.55 * r.X.v;
      s.cy = 0.55 * r.Y.v;
      const x = Math.cos(tau * s.a) * p.Radius + s.cx;
      const y = Math.sin(tau * s.a) * p.Radius * p.Tilt + s.cy;
      o.Xpos.v = Math.tanh(x);
      o.Ypos.v = Math.tanh(y);
      const z = height(x, y, p.Relief);
      // Reject DC from asymmetric paths.
      s.b += ((z - s.b) * 80) / sr;
      const raw = (z - s.b) * 0.8;
      o.Out.v = cfg.on ? shapeAnalogOsc(raw, cfg.warmth) : raw;
    };
  },
};
