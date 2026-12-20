import { useCallback, useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { parseEffectTarget, serializeEffectTarget } from "../library/effectRack";
import type { LosslessLoadOptions, StudioSlotSnapshot } from "../storage/studioSessionBridge";
import { kindSingularLabel } from "./format";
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
  if (choice === "inst:new") {
    return `Add as Inst ${snap.instruments.length + 1}`;
  }
  if (choice.startsWith("inst:")) {
    const idx = Number.parseInt(choice.slice(5), 10);
    return `Load into Inst ${idx + 1}`;
  }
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

function buildLoadOptions(pending: PendingSlotLoad, choice: string): LosslessLoadOptions {
  const base: LosslessLoadOptions = {
    targetKind: pending.kind,
    titleOverride: pending.title,
  };
  if (pending.kind === "fx" && choice.startsWith("fx:")) {
    return { ...base, fxTarget: parseEffectTarget(choice.slice(3)) };
  }
  if (choice === "inst:new") {
    return { ...base, addNewInstrument: true, padIndex: null };
  }
  if (choice.startsWith("pad:")) {
    return { ...base, padIndex: Number.parseInt(choice.slice(4), 10) };
  }
  if (choice.startsWith("inst:")) {
    return { ...base, instrumentIndex: Number.parseInt(choice.slice(5), 10), padIndex: null };
  }
  return base;
}

function InstrumentSlotsSection({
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
              <span>Replaces {inst.name}</span>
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

function DrumPadSlotsSection({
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

function FxSlotsSection({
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

function useSlotModalState(pending: PendingSlotLoad) {
  const [snap, setSnap] = useState<StudioSlotSnapshot | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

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

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!snap || !choice || busy) return;
      setBusy(true);
      setErrorMsg("");
      try {
        const bridge = await import("../storage/studioSessionBridge");
        await bridge.loadDocumentLossless(pending.doc, buildLoadOptions(pending, choice));
        closeLoadSlotModal();
        if (pending.closeDrawerOnCommit) closeMarket();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Could not load into selected slot.");
        setBusy(false);
      }
    },
    [busy, choice, pending, snap]
  );

  return { snap, choice, busy, errorMsg, handlePick, handleSubmit };
}

export function LoadSlotModal({ pending }: LoadSlotModalProps) {
  const { snap, choice, busy, errorMsg, handlePick, handleSubmit } = useSlotModalState(pending);
  const kindLabel = kindSingularLabel(pending.kind);
  const actionLabel = snap ? describeChoiceAction(choice, snap) : "Loading slots…";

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

        <form className="mkModalForm" onSubmit={handleSubmit}>
          {!snap ? (
            <p className="mkFieldHint">Reading current Studio slots…</p>
          ) : (
            <>
              {pending.kind === "fx" ? (
                <FxSlotsSection snap={snap} choice={choice} onPick={handlePick} />
              ) : (
                <InstrumentSlotsSection snap={snap} choice={choice} onPick={handlePick} />
              )}
              {pending.kind === "patch" && (
                <DrumPadSlotsSection snap={snap} choice={choice} onPick={handlePick} />
              )}
            </>
          )}

          {errorMsg && <div className="mkAudioBanner error">{errorMsg}</div>}

          <div className="mkDetailActions">
            <button type="button" className="mkBtn" onClick={closeLoadSlotModal}>
              Cancel
            </button>
            <button
              type="submit"
              className="mkBtn mkBtnPrimary"
              disabled={busy || !snap || !choice}
            >
              {busy ? "Loading…" : actionLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
