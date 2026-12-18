import type { Patch, Session } from "../engine/model";
import { confirmLoad } from "../components/loadConfirm";
import { readMidi } from "../sequencing/midi";
import { assignDrum, drumNumber } from "../sequencing/drumPatterns";
import { assignPattern, numberAt, resizeSong } from "../sequencing/patterns";
import { instrumentAt, instrumentTracks } from "../library/multiInstrument";

// Clearing a slot only removes its reference. Pattern banks are reusable.
function shorten(g: Session, bars: number, removed?: number): void {
  if (g.loop) {
    const [a, b] = g.loop.map((x: number) =>
      Math.min(bars, x - (removed != null && x > removed ? 1 : 0))
    );
    if (a >= b || (!a && b === bars)) delete g.loop;
    else g.loop = [a, b];
  }
  resizeSong(g, bars);
}

function allRowsSilentAt(g: Session, tracks: Session[], barIdx: number): boolean {
  if (drumNumber(g, barIdx)) return false;
  return tracks.every((tr) => !numberAt(tr, barIdx));
}

function padColumnsWithRests(g: Session, tracks: Session[], upToBar: number): void {
  for (let j = g.bars; j <= upToBar; j++) {
    assignDrum(g, j, 0);
    for (const tr of tracks) assignPattern(tr, j, 0, g);
  }
}

function trimTrailingSilentBars(g: Session, tracks: Session[]): void {
  let end = g.bars;
  while (end > 1 && allRowsSilentAt(g, tracks, end - 1)) end--;
  shorten(g, end);
}

export function placePattern(
  g: Session,
  i: number,
  n: number | "unique",
  beat: boolean | number = false
): void {
  if (!n && i >= g.bars) return;
  const isDrum = beat === true,
    instIdx = isDrum ? -1 : Number(beat);
  const tracks = instrumentTracks(g),
    savedClips = tracks.map((tr) => tr.clip);
  if (i >= g.bars) padColumnsWithRests(g, tracks, i);
  if (isDrum) assignDrum(g, i, n);
  else assignPattern(instrumentAt(g, instIdx), i, n, g);
  tracks.forEach((tr, idx) => {
    if (isDrum || !n || idx !== instIdx) tr.clip = savedClips[idx];
  });
  if (!n && i === g.bars - 1) trimTrailingSilentBars(g, tracks);
}

export function removeBar(g: Session, i: number): void {
  if (g.bars <= 1 || i < 0 || i >= g.bars) return;
  const tracks = instrumentTracks(g);
  const savedClips = tracks.map((tr) => tr.clip);
  for (const tr of tracks) assignPattern(tr, i, numberAt(tr, i), g);
  assignDrum(g, i, drumNumber(g, i));
  tracks.forEach((tr, idx) => {
    tr.clip = savedClips[idx];
    tr.patterns!.order.splice(i, 1);
  });
  g.drumPatterns!.order.splice(i, 1);
  shorten(g, g.bars - 1, i);
}

export async function importMidiToRoll(
  file: File,
  panel: HTMLElement,
  bar: number,
  onApply: (notes: Patch["notes"][number], bars: number) => void,
  notify: (message: string) => void
): Promise<void> {
  try {
    const ns = readMidi(await file.arrayBuffer()),
      bars = Math.ceil(Math.max(...ns.map((n) => n[0] + n[2])) / bar);
    if (bars > 16) throw Error("Choose a MIDI clip up to 16 bars.");
    if (!panel.isConnected || document.querySelector("dialog:modal")) return;
    confirmLoad({
      kind: "MIDI",
      name: file.name,
      destination: "Piano roll",
      meta: ns.length + " notes",
      description:
        "Replaces the instrument notes and patterns, clears the loop and sets the sequence length to " +
        bars +
        (bars === 1 ? " bar." : " bars."),
      apply: () => onApply(ns as Patch["notes"][number], bars),
    });
  } catch (error) {
    notify(error instanceof Error ? error.message : String(error));
  }
}
