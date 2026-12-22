import { expect, test } from "vitest";
import { MASTER_SPECTRUM_FFT_SIZE, ReassignedSpectrum } from "../src/audio/reassignedSpectrum";

function addSine(spectrum: ReassignedSpectrum, hz: number, amplitude: number, sampleRate: number) {
  const phaseStep = (2 * Math.PI * hz) / sampleRate;
  for (let i = 0; i < spectrum.samples.length; i++) {
    spectrum.samples[i] += amplitude * Math.sin(i * phaseStep + 0.43);
  }
}

function powerNear(spectrum: ReassignedSpectrum, hz: number, sampleRate: number) {
  const binHz = sampleRate / MASTER_SPECTRUM_FFT_SIZE;
  return spectrum.power.reduce(
    (sum, power, i) =>
      sum + (Math.abs(spectrum.frequencyBins[i] * binHz - hz) < binHz * 0.1 ? power : 0),
    0
  );
}

test.each([
  [44100, 27.5],
  [48000, 110],
  [96000, 110],
])(
  "concentrates a sine at its measured frequency (%i Hz sampling, %f Hz tone)",
  (sampleRate, hz) => {
    const spectrum = new ReassignedSpectrum();
    addSine(spectrum, hz, 1, sampleRate);
    spectrum.compute();

    expect(powerNear(spectrum, hz, sampleRate)).toBeCloseTo(1, 3);
  }
);

test("keeps separate harmonics at their own frequencies and levels", () => {
  const spectrum = new ReassignedSpectrum();
  const sampleRate = 48000;
  const harmonics = [
    [110, 0.5],
    [220, 0.25],
    [330, 0.125],
  ];
  for (const [hz, amplitude] of harmonics) addSine(spectrum, hz, amplitude, sampleRate);
  spectrum.compute();

  for (const [hz, amplitude] of harmonics) {
    expect(powerNear(spectrum, hz, sampleRate)).toBeCloseTo(amplitude ** 2, 4);
  }
  expect(powerNear(spectrum, 440, sampleRate)).toBeLessThan(1e-8);
});

test("silence has no energy or invalid frequency estimates", () => {
  const spectrum = new ReassignedSpectrum();
  spectrum.compute();

  expect(spectrum.power.every((power) => power === 0)).toBe(true);
  expect(spectrum.frequencyBins.every((bin, i) => bin === i)).toBe(true);
});
