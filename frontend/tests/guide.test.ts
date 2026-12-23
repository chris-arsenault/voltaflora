import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { render } from "../src/render/render";

const guide = readFileSync("public/agent-guide.md", "utf8");
const examples = [...guide.matchAll(/```voltaflora\n(.*?)```/gs)].map((m) => m[1]);
const example = (name: string) => examples.find((text) => text.includes(`1 "${name}"`))!;
const play = (text: string) => render({ text, mode: "download" });

test("every complete example in the guide can be heard", async () => {
  expect(examples).toHaveLength(2);
  for (const text of examples) {
    const { loudness } = await play(text);
    expect(loudness?.lufs, text.split("\n")[0]).toBeGreaterThan(-35);
  }
});

test("Generate decides what generator playback plays, and Phrase changes nothing", async () => {
  const text = example("Self-playing groove");
  const heard = await play(text);
  const phrase = await play(text + 'Phrase {"seed":999,"density":5,"step":"1/4"}\n');
  expect(phrase.bytes.equals(heard.bytes)).toBe(true);
  // Without the drums and the Generate lines there is nothing left to play.
  const bass = text.replace(/Instrument 2 .*?(?=Sketch)/s, "");
  expect((await play(bass)).loudness?.lufs).toBeGreaterThan(-35);
  const unbound = bass.replace(/^Generate .*\n/gm, "");
  expect((await play(unbound)).loudness?.lufs).toBeNull();
});
