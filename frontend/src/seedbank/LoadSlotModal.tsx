import {
  useCallback,
  useEffect,
  useState,
  type ChangeEvent,
  type FormEvent,
  type MouseEvent,
} from "react";
import { parseEffectTarget, serializeEffectTarget } from "../library/effectRack";
import { formatVoiceLabel, readDocVoiceCount } from "../library/polyphony";
import type { LosslessLoadOptions, StudioSlotSnapshot } from "../storage/studioSessionBridge";
import { kindSingularLabel } from "./format";
import {
  DrumPadSlotsSection,
  FxSlotsSection,
  InstrumentSlotsSection,
  PatchVoicesSection,
} from "./LoadSlotSections";
import { closeLoadSlotModal, closeMarket, type PendingSlotLoad } from "./seedbankBridge";

export interface LoadSlotModalProps {
  pending: PendingSlotLoad;
}

function isValidSlotIndex(val: number | null | undefined, max: number): val is number {
  return typeof val === "number" && Number.isInteger(val) && val >= 0 && val < max;
}

function resolveInitialChoice(pending: PendingSlotLoad, snap: StudioSlotSnapshot): string {
  if (pending.kind === "fx") {
    const key = pending.suggestedFxTarget
      ? serializeEffectTarget(pending.suggestedFxTarget)
      : snap.defaultFxKey;
    return `fx:${key}`;
  }
  if (pending.kind === "patch" && isValidSlotIndex(pending.suggestedPadIndex, snap.pads.length)) {
    return `pad:${pending.suggestedPadIndex}`;
  }
  if (isValidSlotIndex(pending.suggestedInstrumentIndex, snap.instruments.length)) {
    return `inst:${pending.suggestedInstrumentIndex}`;
  }
  return `inst:${snap.activeInstrument}`;
}

function describeChoiceAction(choice: string, snap: StudioSlotSnapshot): string {
  if (choice === "inst:new") return `Add as Inst ${snap.instruments.length + 1}`;
  if (choice.startsWith("inst:"))
    return `Load into Inst ${Number.parseInt(choice.slice(5), 10) + 1}`;
  if (choice.startsWith("pad:")) {
    const idx = Number.parseInt(choice.slice(4), 10);
    return `Load into Pad ${String(idx + 1).padStart(2, "0")}`;
  }
  if (choice.startsWith("fx:")) {
    const key = choice.slice(3);
    return key === "kitBus" ? "Load into Kit Bus" : `Load into Send ${key}`;
  }
  return "Load into Studio";
}

function buildLoadOptions(
  pending: PendingSlotLoad,
  choice: string,
  voicesOverride?: number | null
): LosslessLoadOptions {
  const base: LosslessLoadOptions = { targetKind: pending.kind, titleOverride: pending.title };
  if (pending.kind === "fx" && choice.startsWith("fx:")) {
    return { ...base, fxTarget: parseEffectTarget(choice.slice(3)) };
  }
  const poly = pending.kind === "patch" && voicesOverride ? { voicesOverride } : {};
  if (choice === "inst:new") return { ...base, ...poly, addNewInstrument: true, padIndex: null };
  if (choice.startsWith("pad:")) return { ...base, padIndex: Number.parseInt(choice.slice(4), 10) };
  if (choice.startsWith("inst:")) {
    return {
      ...base,
      ...poly,
      instrumentIndex: Number.parseInt(choice.slice(5), 10),
      padIndex: null,
    };
  }
  return base;
}

function useSlotModalState(pending: PendingSlotLoad) {
  const [snap, setSnap] = useState<StudioSlotSnapshot | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const patchVoices = pending.kind === "patch" ? readDocVoiceCount(pending.doc) : null;
  const [voicePick, setVoicePick] = useState<{ doc: object; voices: number } | null>(null);
  const selectedVoices = voicePick?.doc === pending.doc ? voicePick.voices : (patchVoices ?? 4);

  useEffect(() => {
    let cancelled = false;
    void import("../storage/studioSessionBridge")
      .then((bridge) => {
        if (cancelled) return;
        const nextSnap = bridge.readStudioSlotSnapshot();
        setSnap(nextSnap);
        setChoice(resolveInitialChoice(pending, nextSnap));
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : "Could not read Studio slots.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [pending]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeLoadSlotModal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const handlePick = useCallback((e: MouseEvent<HTMLButtonElement>) => {
    const next = e.currentTarget.dataset.choice;
    if (next) setChoice(next);
  }, []);

  const handleVoicesChange = useCallback(
    (e: ChangeEvent<HTMLSelectElement>) => {
      setVoicePick({ doc: pending.doc, voices: Number.parseInt(e.target.value, 10) });
    },
    [pending.doc]
  );

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!snap || !choice || busy) return;
      setBusy(true);
      setErrorMsg("");
      try {
        const bridge = await import("../storage/studioSessionBridge");
        const override = selectedVoices !== patchVoices ? selectedVoices : null;
        await bridge.loadDocumentLossless(pending.doc, buildLoadOptions(pending, choice, override));
        closeLoadSlotModal();
        if (pending.closeDrawerOnCommit) closeMarket();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Could not load into selected slot.");
        setBusy(false);
      }
    },
    [busy, choice, patchVoices, pending, selectedVoices, snap]
  );

  return {
    snap,
    choice,
    busy,
    errorMsg,
    patchVoices,
    selectedVoices,
    handlePick,
    handleVoicesChange,
    handleSubmit,
  };
}

function selectedInstForChoice(
  snap: StudioSlotSnapshot | null,
  choice: string
): StudioSlotSnapshot["instruments"][number] | null {
  if (!snap || !choice.startsWith("inst:") || choice === "inst:new") return null;
  const idx = Number.parseInt(choice.slice(5), 10);
  return snap.instruments.find((i) => i.index === idx) ?? null;
}

function SlotModalBody({
  pending,
  snap,
  choice,
  patchVoices,
  selectedVoices,
  onPick,
  onVoicesChange,
}: {
  pending: PendingSlotLoad;
  snap: StudioSlotSnapshot | null;
  choice: string;
  patchVoices: number | null;
  selectedVoices: number;
  onPick: (e: MouseEvent<HTMLButtonElement>) => void;
  onVoicesChange: (e: ChangeEvent<HTMLSelectElement>) => void;
}) {
  if (!snap) return <p className="mkFieldHint">Reading current Studio slots…</p>;
  const showVoices = pending.kind === "patch" && choice.startsWith("inst:");
  const targetInst = selectedInstForChoice(snap, choice);
  return (
    <>
      {pending.kind === "fx" ? (
        <FxSlotsSection snap={snap} choice={choice} onPick={onPick} />
      ) : (
        <InstrumentSlotsSection snap={snap} choice={choice} onPick={onPick} />
      )}
      {showVoices && (
        <PatchVoicesSection
          patchVoices={patchVoices}
          selectedVoices={selectedVoices}
          targetInst={targetInst}
          onChange={onVoicesChange}
        />
      )}
      {pending.kind === "patch" && (
        <DrumPadSlotsSection snap={snap} choice={choice} onPick={onPick} />
      )}
    </>
  );
}

export function LoadSlotModal({ pending }: LoadSlotModalProps) {
  const s = useSlotModalState(pending);
  const kindLabel = kindSingularLabel(pending.kind);
  const actionLabel = s.snap ? describeChoiceAction(s.choice, s.snap) : "Loading slots…";

  return (
    <div className="mkModalBackdrop" role="presentation">
      <div
        className="mkModal mkSlotModal"
        role="dialog"
        aria-modal="true"
        aria-label="Choose destination slot"
      >
        <div className="mkModalHead">
          <div className="mkSlotModalTitle">
            <span className={`mkKindBadge kind-${pending.kind}`}>{kindLabel}</span>
            <h2>Load “{pending.title}” into slot</h2>
            {s.patchVoices !== null && (
              <span className="mkStatPill">{formatVoiceLabel(s.patchVoices)}</span>
            )}
          </div>
          <button
            type="button"
            className="mkBtn mkBtnSm"
            aria-label="Cancel"
            onClick={closeLoadSlotModal}
          >
            ×
          </button>
        </div>

        <form className="mkModalForm" onSubmit={s.handleSubmit}>
          <SlotModalBody
            pending={pending}
            snap={s.snap}
            choice={s.choice}
            patchVoices={s.patchVoices}
            selectedVoices={s.selectedVoices}
            onPick={s.handlePick}
            onVoicesChange={s.handleVoicesChange}
          />
          {s.errorMsg && <div className="mkAudioBanner error">{s.errorMsg}</div>}
          <div className="mkDetailActions">
            <button type="button" className="mkBtn" onClick={closeLoadSlotModal}>
              Cancel
            </button>
            <button
              type="submit"
              className="mkBtn mkBtnPrimary"
              disabled={s.busy || !s.snap || !s.choice}
            >
              {s.busy ? "Loading…" : actionLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
