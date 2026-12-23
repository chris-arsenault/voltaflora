/** Loudest RMS over any window of the given length. */
export function maxWindowRms(buf: Float32Array, winSamples: number): number {
  const w = Math.min(buf.length, Math.max(1, winSamples));
  let sum = 0;
  for (let i = 0; i < w; i++) sum += buf[i] * buf[i];
  let best = sum;
  for (let i = w; i < buf.length; i++) {
    sum += buf[i] * buf[i] - buf[i - w] * buf[i - w];
    if (sum > best) best = sum;
  }
  return Math.sqrt(Math.max(0, best) / w);
}
