import type { Patch, Session } from "../engine/model";
import { trackName } from "../library/multiInstrument";
import { renameLanes, upgradeModuleNames } from "../modules/moduleNames";

interface DrumTarget {
  target?: string;
}

interface DrumRows {
  drums?: DrumTarget[];
}

interface InstrumentEntry {
  patch?: Patch;
  alternate?: Patch;
}

/** The parts of a document that hold module or instrument names. */
export interface NamedDocument {
  patch?: Patch;
  alternate?: Patch;
  fx?: Patch;
  instruments?: InstrumentEntry[];
  kit?: { bus?: Patch; pads?: Array<{ patch: Patch }> };
  sketch?: { loops?: Session["loops"]; drums?: DrumRows };
  drums?: DrumRows;
}

// Agent text never carried the random instrument ids, so a pointer with no
// match is resolved only when a single extra instrument leaves no doubt.
function trackIndex(target: string, tracks: string[]): number {
  if (tracks.length === 1) return 0;
  return tracks.indexOf(target);
}

function upgradeDrumTargets(rows: DrumTarget[], tracks: string[]): void {
  for (const row of rows) {
    if (!row.target?.startsWith("trk_")) continue;
    const index = trackIndex(row.target, tracks);
    if (index < 0) delete row.target;
    else row.target = trackName(index + 1);
  }
}

function upgradeKit(kit: NamedDocument["kit"]): void {
  upgradeModuleNames(kit?.bus);
  for (const pad of kit?.pads ?? []) upgradeModuleNames(pad.patch);
}

function upgradeInstruments(doc: NamedDocument): void {
  const extras = Array.isArray(doc.instruments) ? doc.instruments : [];
  for (const extra of extras) {
    upgradeModuleNames(extra.patch);
    upgradeModuleNames(extra.alternate);
  }
  const tracks = extras.map((extra) => String(extra.patch?.track));
  const drums = doc.sketch?.drums ?? doc.drums;
  upgradeDrumTargets(drums?.drums ?? [], tracks);
}

/** Replaces the random identifiers older documents contain. */
export function upgradeDocumentNames(doc: NamedDocument): void {
  const names = upgradeModuleNames(doc.patch);
  for (const loop of doc.sketch?.loops ?? []) renameLanes(loop.lanes, names);
  upgradeModuleNames(doc.alternate);
  upgradeModuleNames(doc.fx);
  upgradeInstruments(doc);
  upgradeKit(doc.kit);
}
