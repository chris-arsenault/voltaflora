import { expect, test } from "vitest";
import { analyzeSpectrum, SPECTRUM_SIZE, type SpectrumFrame } from "../src/audio/spectrum";

function addSine(samples: Float32Array, hz: number, amplitude: number, sampleRate: number) {
  const phaseStep = (2 * Math.PI * hz) / sampleRate;
  for (let i = 0; i < samples.length; i++) {
    samples[i] += amplitude * Math.sin(i * phaseStep + 0.43);
  }
}

function powerNear({ data, centers, binHz }: SpectrumFrame, hz: number) {
  let power = 0;
  for (let i = 0; i < data.length; i++) {
    if (Math.abs(centers[i] * binHz - hz) < binHz * 0.1) power += data[i] ** 2;
  }
  return power;
}

test.each([
  [44100, 27.5],
  [48000, 110],
  [96000, 110],
])(
  "concentrates a sine at its measured frequency (%i Hz sampling, %f Hz tone)",
  (sampleRate, hz) => {
    const samples = new Float32Array(SPECTRUM_SIZE);
    addSine(samples, hz, 1, sampleRate);
    const spectrum = analyzeSpectrum(samples, sampleRate);

    expect(powerNear(spectrum, hz)).toBeCloseTo(1, 3);
    for (let i = 0; i < spectrum.data.length; i++) {
      if (Math.abs(spectrum.centers[i] * spectrum.binHz - hz) >= spectrum.binHz * 0.1) {
        expect(spectrum.data[i]).toBeLessThan(0.0001);
      }
    }
  }
);

test("keeps separate harmonics at their own frequencies and levels", () => {
  const samples = new Float32Array(SPECTRUM_SIZE);
  const sampleRate = 48000;
  const harmonics = [
    [110, 0.5],
    [220, 0.25],
    [330, 0.125],
  ];
  for (const [hz, amplitude] of harmonics) addSine(samples, hz, amplitude, sampleRate);
  const spectrum = analyzeSpectrum(samples, sampleRate);

  for (const [hz, amplitude] of harmonics) {
    expect(powerNear(spectrum, hz)).toBeCloseTo(amplitude ** 2, 4);
  }
  expect(powerNear(spectrum, 440)).toBeLessThan(1e-8);
});

test("silence has no energy or invalid frequency estimates", () => {
  const samples = new Float32Array(SPECTRUM_SIZE);
  const spectrum = analyzeSpectrum(samples, 48000);

  expect(Array.from(spectrum.data).every((level) => level === 0)).toBe(true);
  expect(Array.from(spectrum.centers).every((bin, i) => bin === i)).toBe(true);
});
