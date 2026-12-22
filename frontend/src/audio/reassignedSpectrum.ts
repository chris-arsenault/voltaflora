export const MASTER_SPECTRUM_FFT_SIZE = 16384;
const SIZE = MASTER_SPECTRUM_FFT_SIZE;
const HALF = SIZE / 2;
const TAU = 2 * Math.PI;

export class ReassignedSpectrum {
  readonly samples = new Float32Array(SIZE);
  readonly power = new Float64Array(HALF);
  readonly frequencyBins = new Float64Array(HALF);

  private readonly real = new Float64Array(SIZE);
  private readonly imag = new Float64Array(SIZE);
  private readonly order = new Uint16Array(SIZE);
  private readonly cosine = new Float64Array(HALF);
  private readonly sine = new Float64Array(HALF);
  private readonly window = new Float64Array(SIZE);
  private readonly derivative = new Float64Array(SIZE);
  private readonly powerScale: number;

  constructor() {
    let windowPower = 0;
    for (let i = 0; i < SIZE; i++) {
      const phase = (TAU * i) / SIZE;
      this.window[i] = 0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase);
      // Differentiate with respect to window phase so the shift is in FFT bins.
      this.derivative[i] = 0.5 * Math.sin(phase) - 0.16 * Math.sin(2 * phase);
      windowPower += this.window[i] ** 2;
      this.order[i] = (this.order[i >> 1] >> 1) | ((i & 1) * HALF);
    }
    for (let i = 0; i < HALF; i++) {
      const phase = (-TAU * i) / SIZE;
      this.cosine[i] = Math.cos(phase);
      this.sine[i] = Math.sin(phase);
    }
    // The summed positive-frequency power of a full-scale sine should be 1.
    this.powerScale = 4 / (SIZE * windowPower);
  }

  compute(): void {
    const { real, imag, samples, order, window, derivative } = this;
    for (let i = 0; i < SIZE; i++) {
      // Pack the two real signals into one complex transform.
      real[order[i]] = samples[i] * window[i];
      imag[order[i]] = samples[i] * derivative[i];
    }
    this.transform();

    for (let bin = 1; bin < HALF; bin++) {
      const mirror = SIZE - bin;
      const re = (real[bin] + real[mirror]) * 0.5;
      const im = (imag[bin] - imag[mirror]) * 0.5;
      const derivativeRe = (imag[bin] + imag[mirror]) * 0.5;
      const derivativeIm = (real[mirror] - real[bin]) * 0.5;
      const magnitudeSquared = re * re + im * im;
      const power = magnitudeSquared * this.powerScale;
      this.power[bin] = power;
      const shift = (re * derivativeIm - im * derivativeRe) / magnitudeSquared;
      // A Blackman main lobe extends three bins to each side of an isolated tone.
      // Keep the original frequency when cancellation makes the estimate unreliable.
      this.frequencyBins[bin] = power > 1e-10 && Math.abs(shift) <= 3 ? bin - shift : bin;
    }
  }

  private transform(): void {
    const { real, imag, cosine, sine } = this;
    for (let span = 2; span <= SIZE; span *= 2) {
      const halfSpan = span / 2;
      const stride = SIZE / span;
      for (let start = 0; start < SIZE; start += span) {
        for (let offset = 0; offset < halfSpan; offset++) {
          const a = start + offset;
          const b = a + halfSpan;
          const twiddle = offset * stride;
          const re = real[b] * cosine[twiddle] - imag[b] * sine[twiddle];
          const im = real[b] * sine[twiddle] + imag[b] * cosine[twiddle];
          real[b] = real[a] - re;
          imag[b] = imag[a] - im;
          real[a] += re;
          imag[a] += im;
        }
      }
    }
  }
}
