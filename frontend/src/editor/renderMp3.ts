import { createMp3Encoder } from "wasm-media-encoders";
import type { Ensemble } from "../engine/ensemble";

export async function renderMp3(engine: Ensemble, frames: number): Promise<Blob> {
  const encoder = await createMp3Encoder();
  encoder.configure({ sampleRate: engine.sr, channels: 2, bitrate: 192 });
  const left = new Float32Array(8192);
  const right = new Float32Array(left.length);
  const chunks: BlobPart[] = [];
  let lastYield = performance.now();
  for (let offset = 0; offset < frames; offset += left.length) {
    const l = left.subarray(0, frames - offset);
    const r = right.subarray(0, frames - offset);
    engine.render(l, r);
    // The encoder reuses its output buffer on every call.
    chunks.push(encoder.encode([l, r]).slice());
    if (performance.now() - lastYield > 50) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
  chunks.push(encoder.finalize().slice());
  return new Blob(chunks, { type: "audio/mpeg" });
}
