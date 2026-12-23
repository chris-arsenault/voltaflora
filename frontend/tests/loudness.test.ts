import { expect, test } from "vitest";
import { measureLoudness, normalizingGainDb } from "../src/audio/loudness";

const sine = (rate: number, hz: number, db: number, seconds = 5, phase = 0) =>
  Float32Array.from(
    { length: rate * seconds },
    (_, i) => 10 ** (db / 20) * Math.sin((2 * Math.PI * hz * i) / rate + phase)
  );

test("a stereo 1 kHz tone reads as its level, as EBU Tech 3341 requires", () => {
  for (const rate of [44100, 48000]) {
    for (const db of [-23, -33]) {
      const tone = sine(rate, 1000, db);
      expect(measureLoudness([tone, tone], rate).lufs).toBeCloseTo(db, 1);
    }
  }
});

test("silence around the music does not lower its loudness", () => {
  const tone = new Float32Array(48000 * 15);
  tone.set(sine(48000, 1000, -23), 48000 * 5);
  expect(Math.abs(measureLoudness([tone, tone], 48000).lufs! + 23)).toBeLessThan(0.3);
});

test("the true peak includes the wave between samples", () => {
  // Every sample of this tone lies 3 dB below its crest.
  const tone = sine(48000, 12000, -6, 1, Math.PI / 4);
  expect(Math.abs(measureLoudness([tone, tone], 48000).truePeakDb! + 6)).toBeLessThan(0.4);
});

test("normalizing reaches the target, stops at the peak ceiling and leaves silence alone", () => {
  expect(normalizingGainDb({ lufs: -30, truePeakDb: -20 })).toBe(16);
  expect(normalizingGainDb({ lufs: -30, truePeakDb: -11 })).toBe(10);
  expect(normalizingGainDb({ lufs: -8, truePeakDb: 0 })).toBe(-6);
  const silent = new Float32Array(44100);
  expect(normalizingGainDb(measureLoudness([silent, silent], 44100))).toBe(0);
});
