import {
  useCallback,
  useEffect,
  useRef,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { arc, root } from "../components/knobGeometry";
import type { Mapping, Parameter, Session } from "../engine/model";
import { formatParamValue } from "../modules/formatValue";
import { actual, clamp, norm } from "../modules/modules";
import { divisions as delayTimes } from "../modules/divisions";
import { labels as toneLabels } from "../modules/tone";
import { isModEditable, resolveWireColor } from "./policy";
import type { ParamAccess, RackExercisePolicy } from "./types";

const TICK_INDICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

function rangeSpanArc(min: number, max: number, radius: number): string {
  if (max - min <= 1e-4) return "";
  const large = max - min > 2 / 3 ? 1 : 0;
  return `M${root(min, radius)}A${radius} ${radius} 0 ${large} 1 ${root(max, radius)}`;
}

function modArcPath(base: number, depth: number, radius: number): string {
  const end = clamp(base + depth, 0, 1);
  return rangeSpanArc(Math.min(base, end), Math.max(base, end), radius);
}

interface ChoiceOption {
  index: number;
  label: string;
}

function buildChoiceOptions(def: Parameter, access: ParamAccess): ChoiceOption[] | null {
  const unit = def[3];
  const names = toneLabels[unit] ?? (unit === "division" ? delayTimes.map((d) => d.label) : null);
  if (!names) return null;
  const out: ChoiceOption[] = [];
  for (let i = 0; i < names.length; i++) {
    const nVal = norm(def, i);
    if (nVal >= access.min - 1e-4 && nVal <= access.max + 1e-4) {
      out.push({ index: i, label: names[i] });
    }
  }
  return out.length > 0 ? out : null;
}

interface MatchedMod {
  index: number;
  mod: Mapping;
  color: string;
  editable: boolean;
}

function collectParamMods(
  session: Session,
  paramId: string,
  policy: RackExercisePolicy | undefined
): MatchedMod[] {
  const out: MatchedMod[] = [];
  session.mods.forEach((mod, index) => {
    if (mod.dest === paramId) {
      out.push({
        index,
        mod,
        color: resolveWireColor(session, mod.src),
        editable: isModEditable(policy, mod),
      });
    }
  });
  return out;
}

function keyDeltaForKnob(
  key: string,
  shiftKey: boolean,
  access: ParamAccess,
  cur: number
): number | null {
  const step = shiftKey ? 0.005 : 0.025;
  const deltas: Record<string, number> = {
    ArrowUp: cur + step,
    ArrowRight: cur + step,
    ArrowDown: cur - step,
    ArrowLeft: cur - step,
    PageUp: cur + 0.1,
    PageDown: cur - 0.1,
    Home: access.min,
    End: access.max,
  };
  return Object.hasOwn(deltas, key) ? deltas[key] : null;
}

function startWindowVerticalDrag(
  startY: number,
  onMove: (deltaY: number, shiftKey: boolean) => void
): void {
  const move = (ev: globalThis.PointerEvent) => {
    onMove(startY - ev.clientY, ev.shiftKey);
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", stop);
    window.removeEventListener("pointercancel", stop);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", stop);
  window.addEventListener("pointercancel", stop);
}

interface KnobDialSvgProps {
  paramId: string;
  value: number;
  access: ParamAccess;
  mods: readonly MatchedMod[];
}

function KnobDialSvg({ paramId, value, access, mods }: KnobDialSvgProps) {
  const hasClamp = access.editable && (access.min > 0.001 || access.max < 0.999);
  return (
    <svg viewBox="0 0 56 54" aria-hidden="true">
      {TICK_INDICES.map((i) => (
        <path
          key={i}
          d={`M${root(i / 12, 26)}L${root(i / 12, 27.5)}`}
          stroke="#8d9798"
          strokeWidth="0.9"
        />
      ))}
      <path d={arc(1)} stroke="#101415" fill="none" strokeWidth="3" />
      {hasClamp && (
        <path
          d={rangeSpanArc(access.min, access.max, 25)}
          className="vf-clamp-arc"
          fill="none"
          strokeWidth="1.5"
        />
      )}
      <path
        d={arc(value)}
        className="vf-value-arc"
        fill="none"
        strokeLinecap="round"
        strokeWidth="2.5"
      />
      {mods.map((m, idx) => {
        const dPath = modArcPath(value, m.mod.depth, 20.6 + idx * 2);
        return dPath ? (
          <path
            key={m.index}
            d={dPath}
            data-wire={m.color}
            className="vf-mod-arc"
            fill="none"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        ) : null;
      })}
      <circle cx="28" cy="29.5" r="19" fill="#0b0d0e" />
      <circle cx="28" cy="28" r="18" className="vf-knob-rim" />
      <circle cx="28" cy="28" r="15.2" className="vf-knob-face" />
      <path
        d={`M${root(value, 7.5)}L${root(value, 15.2)}`}
        className="vf-knob-needle"
        strokeLinecap="round"
        strokeWidth="2.4"
      />
      {mods.length > 0 && (
        <circle className="vf-meter-dot" cx="28" cy="7" r="1.9" data-meter={paramId} />
      )}
    </svg>
  );
}

function useKnobDomEvents(
  controlRef: RefObject<HTMLDivElement | null>,
  def: Parameter,
  access: ParamAccess,
  value: number,
  nodeId: string,
  paramKey: string,
  onParamChange: (nodeId: string, paramKey: string, nextValue: number) => void
): void {
  useEffect(() => {
    const el = controlRef.current;
    if (!el || !access.editable) return undefined;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const step = ev.shiftKey ? 0.004 : 0.02;
      const next = clamp(value + (ev.deltaY < 0 ? step : -step), access.min, access.max);
      if (Math.abs(next - value) > 1e-6) onParamChange(nodeId, paramKey, next);
    };
    const onDblClick = () => {
      const resetVal = clamp(norm(def, def[2]), access.min, access.max);
      if (Math.abs(resetVal - value) > 1e-6) onParamChange(nodeId, paramKey, resetVal);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("dblclick", onDblClick);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("dblclick", onDblClick);
    };
  }, [
    access.editable,
    access.max,
    access.min,
    controlRef,
    def,
    nodeId,
    onParamChange,
    paramKey,
    value,
  ]);
}

export interface RackKnobProps {
  nodeId: string;
  paramKey: string;
  label: string;
  value: number;
  def: Parameter;
  access: ParamAccess;
  session: Session;
  policy?: RackExercisePolicy;
  onParamChange: (nodeId: string, paramKey: string, nextValue: number) => void;
  onModDepthChange: (modIndex: number, nextDepth: number) => void;
}

function KnobHeader({
  paramId,
  label,
  mods,
  editableMod,
  onModDepthChange,
}: {
  paramId: string;
  label: string;
  mods: readonly MatchedMod[];
  editableMod: MatchedMod | undefined;
  onModDepthChange: (modIndex: number, nextDepth: number) => void;
}) {
  const onPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (!editableMod || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startDepth = editableMod.mod.depth;
    const modIndex = editableMod.index;
    startWindowVerticalDrag(e.clientY, (dy, shift) => {
      onModDepthChange(modIndex, clamp(startDepth + dy / (shift ? 600 : 130), -1, 1));
    });
  };

  return (
    <span className="vf-control-label">
      {label}
      {mods.length > 0 && !editableMod && <em>{mods.length}</em>}
      {editableMod && (
        <button
          type="button"
          className="vf-mod-btn"
          aria-label={`${paramId} modulation depth`}
          data-mod-handle={paramId}
          onPointerDown={onPointerDown}
        >
          {Math.round(editableMod.mod.depth * 100)}%
        </button>
      )}
    </span>
  );
}

function KnobValueFooter({
  nodeId,
  label,
  value,
  def,
  choices,
  onCommit,
}: {
  nodeId: string;
  label: string;
  value: number;
  def: Parameter;
  choices: readonly ChoiceOption[] | null;
  onCommit: (raw: number) => void;
}) {
  if (!choices) {
    return <b className="vf-control-val">{formatParamValue(def, value)}</b>;
  }
  const onChange = (e: ChangeEvent<HTMLSelectElement>) => {
    onCommit(norm(def, Number(e.target.value)));
  };
  return (
    <select
      className="vf-choice"
      aria-label={`${nodeId} ${label} choice`}
      value={actual(def, value)}
      onChange={onChange}
    >
      {choices.map((opt) => (
        <option key={opt.index} value={opt.index}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

export function RackKnob(props: RackKnobProps) {
  const { nodeId, paramKey, label, value, def, access, session, policy, onParamChange } = props;
  const paramId = `${nodeId}.${paramKey}`;
  const controlRef = useRef<HTMLDivElement>(null);
  const mods = collectParamMods(session, paramId, policy);
  const editableMod = mods.find((m) => m.editable);
  const choices = access.editable ? buildChoiceOptions(def, access) : null;

  useKnobDomEvents(controlRef, def, access, value, nodeId, paramKey, onParamChange);

  const commit = useCallback(
    (raw: number) => {
      if (!access.editable) return;
      const next = clamp(raw, access.min, access.max);
      if (Math.abs(next - value) > 1e-6) onParamChange(nodeId, paramKey, next);
    },
    [access.editable, access.max, access.min, nodeId, onParamChange, paramKey, value]
  );

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!access.editable || e.button !== 0 || (e.target as HTMLElement).closest("select,button")) {
      return;
    }
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    const startVal = value;
    startWindowVerticalDrag(e.clientY, (dy, shift) => commit(startVal + dy / (shift ? 720 : 145)));
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!access.editable) return;
    const next = keyDeltaForKnob(e.key, e.shiftKey, access, value);
    if (next !== null) {
      e.preventDefault();
      commit(next);
    }
  };

  const cls = `vf-control ${access.editable ? "is-editable" : "is-locked"}${mods.length > 0 ? " is-linked" : ""}`;

  return (
    <div
      ref={controlRef}
      role="slider"
      tabIndex={access.editable ? 0 : -1}
      aria-label={`${nodeId} ${label}`}
      aria-valuemin={actual(def, access.min)}
      aria-valuemax={actual(def, access.max)}
      aria-valuenow={actual(def, value)}
      aria-disabled={!access.editable}
      data-knob={paramId}
      className={cls}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <KnobHeader
        paramId={paramId}
        label={label}
        mods={mods}
        editableMod={editableMod}
        onModDepthChange={props.onModDepthChange}
      />
      <KnobDialSvg paramId={paramId} value={value} access={access} mods={mods} />
      <KnobValueFooter
        nodeId={nodeId}
        label={label}
        value={value}
        def={def}
        choices={choices}
        onCommit={commit}
      />
    </div>
  );
}
