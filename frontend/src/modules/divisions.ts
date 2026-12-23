export const divisions = [32, 16, 8, 4, 2, 1].flatMap((d) => [
  { label: "1/" + d + "T", beats: 8 / (3 * d) },
  { label: "1/" + d, beats: 4 / d },
  { label: "1/" + d + ".", beats: 6 / d },
]);

export const DIVISION_BEATS = divisions.map((d) => d.beats);

export const secondsFor = (index: number, bpm: number) => (divisions[index].beats * 60) / bpm;
