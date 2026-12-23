import { readFileSync } from "node:fs";
import { MPEGDecoder } from "mpg123-decoder";
import { expect, test } from "vitest";
import { planRender, render } from "../src/render/render";
import { EXPORT_RATE } from "../src/audio/exportFrames";

const project = readFileSync("public/example.project.md", "utf8")
  .split("```voltaflora")[1]
  .split("```")[0];

test("project previews are bounded and full exports follow Studio repeats and loop selection", () => {
  const text = project.replace("Tempo 110", "Tempo 120\nRepeats 4");
  expect(planRender({ text, mode: "preview" }).frames).toBe(10 * EXPORT_RATE);
  expect(planRender({ text, mode: "download" }).frames).toBe(16 * EXPORT_RATE);
  const loop = text.replace("Repeats 4", "Loop bars 2 to 2");
  expect(planRender({ text: loop, mode: "download" }).frames).toBe(2 * EXPORT_RATE);
});

test("the five-minute limit applies to downloads while long projects can still preview", () => {
  const text = project.replace("Tempo 110", "Tempo 40\nRepeats 16\nOffset 32");
  expect(planRender({ text, mode: "preview" }).frames).toBe(10 * EXPORT_RATE);
  expect(() => planRender({ text, mode: "download" })).toThrow(/five minutes/);
});

test("a rendered project decodes as audible stereo MP3", async () => {
  const { bytes, seconds, loudness } = await render({ text: project, mode: "download" });
  expect(loudness?.gainDb).toBe(0);
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const decoded = decoder.decode(bytes);
    expect(decoded.errors).toEqual([]);
    expect(decoded.sampleRate).toBe(EXPORT_RATE);
    expect(decoded.channelData).toHaveLength(2);
    expect(Math.abs(decoded.samplesDecoded / EXPORT_RATE - seconds)).toBeLessThan(0.1);
    for (const channel of decoded.channelData) {
      expect(channel.some((v) => Math.abs(v) > 0.01)).toBe(true);
    }
  } finally {
    decoder.free();
  }
});
