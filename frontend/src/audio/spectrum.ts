import { getSharedExports } from "./wasmModuleStore";

export const SPECTRUM_SIZE = 16384;
export const SPECTRUM_HOP = 2048;
export const SPECTRUM_BINS = SPECTRUM_SIZE / 2 + 1;
export const SPECTRUM_PACKET_LEN = 2 * SPECTRUM_BINS + 1;

export interface SpectrumFrame {
  data: ArrayLike<number>;
  centers: ArrayLike<number>;
  binHz: number;
}

export function analyzeSpectrum(samples: Float32Array, sampleRate: number): SpectrumFrame {
  const kernel = getSharedExports();
  const input = kernel.spectrum_input_ptr();
  new Float64Array(kernel.memory.buffer, input, SPECTRUM_SIZE).set(samples);
  const output = kernel.spectrum_analyze();
  return {
    data: new Float64Array(kernel.memory.buffer, output, SPECTRUM_BINS),
    centers: new Float64Array(
      kernel.memory.buffer,
      output + SPECTRUM_BINS * Float64Array.BYTES_PER_ELEMENT,
      SPECTRUM_BINS
    ),
    binHz: sampleRate / SPECTRUM_SIZE,
  };
}
