import type { Session } from "../engine/model";
import { nameOf } from "../documents/documents";
import { formatEffectTarget, type EffectTarget } from "../library/effectRack";
import { getVariationSlot, instrumentAt, instrumentCount } from "../library/multiInstrument";
const info: Record<string, string> = {
  patch:
    "Instrument synthesis rack, voice settings, modulation and rack automation. Keeps compositional sends, mixer, notes and drums.",
  fx: "Effect rack modules, cables, modulation and automation. Replaces only the selected send or kit bus.",
  sketch:
    "Piano roll rows, drums, patterns, scratchpad and timing. Keeps your instruments and mixer.",
  notes:
    "Replaces the selected instrument's piano roll notes. Keeps drums, racks and current meter.",
  kit: "Pad patches, samples, balance, choke groups and kit bus. Keeps your beat patterns.",
  drums: "Drum lanes and beat patterns. Keeps the notes, racks and current meter.",
  project:
    "Replaces the entire session, including all instruments, variations, sequence, scratchpad and master volume.",
};
type Entry = { kind: string; name: string };
export const put = (items: Entry[], d: Entry) => [
  d,
  ...items.filter((v) => v.kind !== d.kind || v.name !== d.name),
];
function loadTargetForFx(g: Session, fxTarget: EffectTarget) {
  const dest = formatEffectTarget(fxTarget);
  return {
    destination: dest,
    replaces: nameOf(g, "fx", fxTarget),
    description:
      "Effect rack modules, cables, modulation and automation. Replaces only " + dest + ".",
    action: "Load into " + dest,
    accent: fxTarget.kind === "kitBus" ? "drum" : "main",
  };
}

function instrumentSlotLabel(g: Session, slot: number, bank: string, isNotes = false): string {
  const multi = instrumentCount(g) > 1;
  if (isNotes) return multi ? "Piano roll · Inst " + (slot + 1) : "Piano roll";
  const prefix = multi ? "Instrument " + (slot + 1) : "Main instrument";
  return prefix + " · Bank " + bank;
}

function resolveAccent(k: string): string {
  if (k === "project") return "project";
  return ["drums", "kit"].includes(k) ? "drum" : "main";
}

function buildPadLoadTarget(g: Session, padIndex: number) {
  const number = String(padIndex + 1).padStart(2, "0");
  return {
    destination: "Drum pad " + number,
    replaces: g.kit.pads[padIndex].patch.name,
    description:
      "Only this pad’s patch changes. Its mix controls, beat and the instruments stay intact.",
    accent: "drum",
    action: "Load into pad " + number,
  };
}

export function loadTarget(
  g: Session,
  k: string,
  padIndex: number | null | undefined,
  bank = "A",
  instrumentIndex = 0,
  fxTarget?: EffectTarget | null
) {
  if (k === "fx" && fxTarget) return loadTargetForFx(g, fxTarget);
  if (k === "patch" && typeof padIndex === "number") return buildPadLoadTarget(g, padIndex);
  const slot = Math.max(0, Math.min(instrumentIndex, instrumentCount(g) - 1));
  const slotBank = getVariationSlot(g, slot, { bank, alternate: null }).bank;
  const targetTrack = k === "patch" || k === "notes" ? instrumentAt(g, slot) : g;
  const multi = instrumentCount(g) > 1;
  const destination = (
    {
      patch: instrumentSlotLabel(g, slot, slotBank, false),
      fx: "Effect rack",
      kit: "Drum rack",
      sketch: "Sequence",
      notes: instrumentSlotLabel(g, slot, slotBank, true),
      drums: "Drum sequencer",
      project: "Entire project",
    } as Record<string, string>
  )[k];
  const patchAction = multi ? "Load into Inst " + (slot + 1) : "Load into Main";
  const action = ({ project: "Replace project", patch: patchAction } as Record<string, string>)[k];
  return {
    destination,
    replaces: nameOf(targetTrack, k),
    description: info[k],
    action,
    accent: resolveAccent(k),
  };
}
