import type { ChangeEvent, MouseEvent } from "react";
import { formatVoiceLabel, formatVoiceOption, VOICE_COUNTS } from "../library/polyphony";
import type { StudioSlotSnapshot } from "../storage/studioSessionBridge";

function formatInstSubtitle(inst: StudioSlotSnapshot["instruments"][number]): string {
  const parts = [`Replaces ${inst.name}`, formatVoiceLabel(inst.voices)];
  if (inst.maxChord > 1) parts.push(`${inst.maxChord}-note chords`);
  return parts.join(" · ");
}

export function InstrumentSlotsSection({
  snap,
  choice,
  onPick,
}: {
  snap: StudioSlotSnapshot;
  choice: string;
  onPick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <div className="mkSlotGroup">
      <p className="mkFacetTitle">Instruments (1–4)</p>
      <div className="mkSlotGrid">
        {snap.instruments.map((inst) => {
          const val = `inst:${inst.index}`;
          return (
            <button
              key={val}
              type="button"
              className="mkSlotOption"
              data-choice={val}
              aria-pressed={choice === val}
              onClick={onPick}
            >
              <strong>Inst {inst.index + 1}</strong>
              <span>{formatInstSubtitle(inst)}</span>
            </button>
          );
        })}
        {snap.canAddInstrument && (
          <button
            type="button"
            className="mkSlotOption mkSlotOptionNew"
            data-choice="inst:new"
            aria-pressed={choice === "inst:new"}
            onClick={onPick}
          >
            <strong>+ New Instrument (Inst {snap.instruments.length + 1})</strong>
            <span>Adds a fresh instrument rack without replacing existing sounds</span>
          </button>
        )}
      </div>
    </div>
  );
}

export function DrumPadSlotsSection({
  snap,
  choice,
  onPick,
}: {
  snap: StudioSlotSnapshot;
  choice: string;
  onPick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  if (snap.pads.length === 0) return null;
  return (
    <div className="mkSlotGroup">
      <p className="mkFacetTitle">Drum Pads</p>
      <div className="mkSlotPadGrid">
        {snap.pads.map((p) => {
          const val = `pad:${p.index}`;
          const num = String(p.index + 1).padStart(2, "0");
          return (
            <button
              key={val}
              type="button"
              className="mkSlotOption mkSlotPadOption"
              data-choice={val}
              aria-pressed={choice === val}
              onClick={onPick}
            >
              <strong>Pad {num}</strong>
              <span>{p.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function FxSlotsSection({
  snap,
  choice,
  onPick,
}: {
  snap: StudioSlotSnapshot;
  choice: string;
  onPick: (e: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <div className="mkSlotGroup">
      <p className="mkFacetTitle">Effect Rack Destination</p>
      <div className="mkSlotGrid">
        {snap.effects.map((fx) => {
          const val = `fx:${fx.key}`;
          return (
            <button
              key={val}
              type="button"
              className="mkSlotOption"
              data-choice={val}
              aria-pressed={choice === val}
              onClick={onPick}
            >
              <strong>{fx.label}</strong>
              <span>{fx.isEmpty ? "Empty" : `Replaces ${fx.currentName}`}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function PatchVoicesSection({
  patchVoices,
  selectedVoices,
  targetInst,
  onChange,
}: {
  patchVoices: number | null;
  selectedVoices: number;
  targetInst: StudioSlotSnapshot["instruments"][number] | null;
  onChange: (e: ChangeEvent<HTMLSelectElement>) => void;
}) {
  const chordWarn = targetInst && targetInst.maxChord > selectedVoices;
  return (
    <div className="mkSlotGroup mkSlotVoicesGroup">
      <div className="mkSlotVoicesRow">
        <label className="mkSlotVoicesLabel" htmlFor="mkSlotVoicesSelect">
          <span>Polyphony (Voices)</span>
          {patchVoices !== null && <small>Patch default: {formatVoiceLabel(patchVoices)}</small>}
        </label>
        <select
          id="mkSlotVoicesSelect"
          className="mkSelect mkSlotVoicesSelect"
          value={selectedVoices}
          onChange={onChange}
        >
          {VOICE_COUNTS.map((n) => (
            <option key={n} value={n}>
              {formatVoiceOption(n)}
            </option>
          ))}
        </select>
      </div>
      {chordWarn && (
        <p className="mkSlotVoicesWarn">
          Inst {targetInst.index + 1} has {targetInst.maxChord}-note chords — increase Voices to
          hear all notes together.
        </p>
      )}
    </div>
  );
}
