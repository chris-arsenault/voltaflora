// One optional tap on the actual output buffers. Never mix voices or stereo
// channels together. Retain transients between the worklet's UI reports.
export function cableMeter(part: any, { key, id }: any) {
  const first = part.stacks[0].signals[key];
  if (!first) return null;
  const { domain: type, cardinality, binHz } = first.contract;
  const voices = cardinality === "voice" ? part.stacks : [part.stacks[0]];
  const signals = voices.map((h: any) => h.signals[key]);
  const audio = type === "audio" || type === "stereo" || type === "buffer";
  // Rolling 256-sample window per lane. Pick the strongest lane for the
  // thumbnail only. Numeric peaks still cover all lanes, including tails.
  const windows = audio
    ? signals.map(() => ({
        samples: new Float32Array(256),
        r: type === "stereo" ? new Float32Array(256) : null,
        max: 0,
      }))
    : null;
  let cursor = 0;
  const prev = new Uint8Array(signals.length);
  let peak = 0,
    right = 0,
    rises = 0,
    high = 0,
    frames = 0,
    pitch: any,
    vel: any;
  const edges = type === "trigger" || type === "gate" || type === "event";
  function sample() {
    frames++;
    cursor = (cursor + 1) & 255;
    high = 0;
    for (let i = 0; i < signals.length; i++) {
      const s = signals[i];
      if (audio) {
        const w = windows[i];
        w.samples[cursor] = type === "stereo" ? s.l || 0 : s.v;
        if (w.r) w.r[cursor] = s.r || 0;
        w.max = Math.max(w.max, Math.abs(w.samples[cursor]), w.r ? Math.abs(w.r[cursor]) : 0);
      }
      if (type === "stereo") {
        peak = Math.max(peak, Math.abs(s.l || 0));
        right = Math.max(right, Math.abs(s.r || 0));
      } else if (type === "excitation") {
        for (let j = 0; j < s.v; j++) peak = Math.max(peak, Math.abs(s.data[j]));
      } else peak = Math.max(peak, Math.abs(s.v));
      if (edges) {
        const on = s.v > 0;
        if (on) {
          high++;
          if (!prev[i] || (type === "event" && s.changed)) {
            rises++;
            if (type === "event") {
              pitch = s.pitch;
              vel = s.vel;
            }
          }
        }
        prev[i] = +on;
      }
    }
  }
  function read() {
    if (!frames) return null;
    const values = [];
    let bin = 0;
    if (type === "notes") for (let j = 0; j < first.v; j++) values.push(first.data[j]);
    else if (type === "spectrum") {
      for (let j = 0; j < first.data.length; j++) if (first.data[j] > first.data[bin]) bin = j;
      values.push(first.data[bin]);
    } else {
      for (let j = 0; j < signals.length; j++) {
        if (
          !key.startsWith("note.") ||
          signals.length === 1 ||
          !["pitch", "velocity"].includes(type) ||
          voices[j].performance.bus.Gate.v
        )
          values.push(signals[j].v);
      }
    }
    const result: Record<string, any> = {
      id,
      type,
      peak,
      right,
      values,
      high,
      rises,
      pitch,
      vel,
      hz: binHz && (first.centers?.[bin] ?? bin) * binHz,
    };
    if (audio) {
      let index = 0;
      for (let j = 1; j < windows.length; j++) if (windows[j].max > windows[index].max) index = j;
      result.wave = windows[index].samples;
      result.waveR = windows[index].r;
      result.start = (cursor + 1) & 255;
      for (const w of windows) w.max = 0;
    }
    peak = right = frames = 0;
    return result;
  }
  return { key, sample, read };
}
