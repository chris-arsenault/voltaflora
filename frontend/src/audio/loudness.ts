// Program loudness and true peak as defined by ITU-R BS.1770-4.

const BLOCK_SECONDS = 0.4;
const HOP_SECONDS = 0.1;
const OVERSAMPLE = 4;
const TAPS = 12;

export const TARGET_LUFS = -14;
export const PEAK_CEILING_DB = -1;

export interface Loudness {
  /** Null when the audio is silent. */
  lufs: number | null;
  truePeakDb: number | null;
}

type Biquad = readonly [b0: number, b1: number, b2: number, a1: number, a2: number];

function shelf(rate: number): Biquad {
  const k = Math.tan((Math.PI * 1681.974450955533) / rate);
  const q = 0.7071752369554196;
  const high = 10 ** (3.999843853973347 / 20);
  const band = high ** 0.4996667741545416;
  const a0 = 1 + k / q + k * k;
  return [
    (high + (band * k) / q + k * k) / a0,
    (2 * (k * k - high)) / a0,
    (high - (band * k) / q + k * k) / a0,
    (2 * (k * k - 1)) / a0,
    (1 - k / q + k * k) / a0,
  ];
}

function highPass(rate: number): Biquad {
  const k = Math.tan((Math.PI * 38.13547087602444) / rate);
  const q = 0.5003270373238773;
  const a0 = 1 + k / q + k * k;
  return [1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0];
}

function filter([b0, b1, b2, a1, a2]: Biquad) {
  let z1 = 0;
  let z2 = 0;
  return (x: number) => {
    const y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    return y;
  };
}

/** Adds the weighted energy of one channel to each 100 ms step. */
function addEnergy(channel: Float32Array, rate: number, steps: Float64Array): void {
  const hop = Math.round(rate * HOP_SECONDS);
  const first = filter(shelf(rate));
  const second = filter(highPass(rate));
  for (let i = 0; i < steps.length * hop; i++) {
    const y = second(first(channel[i]));
    steps[Math.floor(i / hop)] += (y * y) / hop;
  }
}

const toLufs = (power: number) => -0.691 + 10 * Math.log10(power);
const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / values.length;

function integrated(channels: Float32Array[], rate: number): number | null {
  const steps = new Float64Array(Math.floor(channels[0].length / Math.round(rate * HOP_SECONDS)));
  for (const channel of channels) addEnergy(channel, rate, steps);
  const width = Math.round(BLOCK_SECONDS / HOP_SECONDS);
  const blocks: number[] = [];
  for (let i = 0; i + width <= steps.length; i++) blocks.push(mean([...steps.slice(i, i + width)]));
  const audible = blocks.filter((power) => toLufs(power) > -70);
  if (!audible.length) return null;
  const gate = toLufs(mean(audible)) - 10;
  return toLufs(mean(audible.filter((power) => toLufs(power) > gate)));
}

/** One windowed-sinc filter for each position between two samples. */
function interpolators(): Float64Array[] {
  return Array.from({ length: OVERSAMPLE - 1 }, (_, phase) => {
    const taps = Float64Array.from({ length: TAPS }, (_, i) => {
      const x = i - TAPS / 2 + 1 - (phase + 1) / OVERSAMPLE;
      return (Math.sin(Math.PI * x) / (Math.PI * x)) * Math.cos((Math.PI * x) / TAPS) ** 2;
    });
    const sum = taps.reduce((total, tap) => total + tap, 0);
    return taps.map((tap) => tap / sum);
  });
}

function truePeak(channel: Float32Array): number {
  const filters = interpolators();
  let peak = 0;
  for (let i = 0; i < channel.length; i++) {
    peak = Math.max(peak, Math.abs(channel[i]));
    if (i + TAPS > channel.length) continue;
    for (const taps of filters) {
      let y = 0;
      for (let t = 0; t < TAPS; t++) y += taps[t] * channel[i + t];
      peak = Math.max(peak, Math.abs(y));
    }
  }
  return peak;
}

export function measureLoudness(channels: Float32Array[], rate: number): Loudness {
  const peak = Math.max(...channels.map(truePeak));
  return {
    lufs: integrated(channels, rate),
    truePeakDb: peak > 0 ? 20 * Math.log10(peak) : null,
  };
}

/** The gain toward the target. It stops at the peak ceiling, so nothing is limited. */
export function normalizingGainDb({ lufs, truePeakDb }: Loudness): number {
  if (lufs === null || truePeakDb === null) return 0;
  return Math.min(TARGET_LUFS - lufs, PEAK_CEILING_DB - truePeakDb);
}
