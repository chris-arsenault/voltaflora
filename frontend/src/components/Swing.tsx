import { useEffect, useReducer, useRef } from "react";
import { defaultFeel, feels, groove } from "../sequencing/groove";
import type { WorkspaceProps } from "../views/Workspace";

function Illustration({ feel }: { feel: string }) {
  const step = feels[feel].step;
  const clock = groove({ swing: { feel, amount: 100 }, meter: [4, 4] })!;
  return (
    <svg viewBox="0 0 128 18" aria-hidden="true">
      {Array.from({ length: 8 / step }, (_, i) => {
        const x = i * step * 15.8 + 2,
          y = clock.time(i * step) * 15.8 + 2;
        return (
          <g key={i}>
            <path d={`M${x} 2v14`} stroke="#53615e" />
            <path d={`M${y} ${i % 2 ? 6 : 2}V16`} stroke="currentColor" strokeWidth="2.5" />
          </g>
        );
      })}
    </svg>
  );
}

function useSwingBox() {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (box.current?.open && !box.current.contains(e.target as Node)) box.current.open = false;
    }
    document.addEventListener("pointerdown", outside);
    function escape(e: KeyboardEvent) {
      if (e.key === "Escape" && box.current?.open) {
        e.stopPropagation();
        box.current.open = false;
      }
    }
    const element = box.current;
    element?.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      element?.removeEventListener("keydown", escape);
    };
  }, []);
  return box;
}
export function Swing({
  session,
  checkpoint,
  changeSwing,
}: Pick<WorkspaceProps, "session" | "checkpoint" | "changeSwing">) {
  const box = useSwingBox();
  const changing = useRef(false);
  const [, redraw] = useReducer((n) => n + 1, 0);
  const { feel, amount } = session.swing ?? { feel: defaultFeel, amount: 0 };
  function apply(next: string, value: number) {
    if (!changing.current) checkpoint();
    changeSwing(next, value);
    redraw();
  }
  return (
    <details className="swingBox" ref={box}>
      <summary title={"Global swing · " + feel}>
        <svg viewBox="0 0 20 20" aria-hidden="true">
          <path d="M2 15V5m5 10V9m4 6V5m6 10V9" />
        </svg>
        Swing <output>{amount}%</output>
      </summary>
      <div className="swingPop">
        <div>
          <strong>Global swing</strong>
          <button data-straight onClick={() => apply(defaultFeel, 0)}>
            Reset
          </button>
        </div>
        <label>
          Amount{" "}
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            aria-label="Swing amount"
            value={amount}
            onChange={(e) => {
              apply(feel, +e.target.value);
              changing.current = true;
            }}
            onBlur={() => {
              changing.current = false;
            }}
            onPointerUp={(e) => {
              changing.current = false;
              e.currentTarget.blur();
            }}
            onKeyUp={() => {
              changing.current = false;
            }}
          />
          <output>{amount}%</output>
        </label>
        <div className="swingFeels">
          {Object.keys(feels).map((name) => (
            <button
              key={name}
              data-feel={name}
              aria-pressed={feel === name}
              onClick={() => apply(name, amount || 50)}
            >
              {name}
              <Illustration feel={name} />
            </button>
          ))}
        </div>
        <p>
          Moves the offbeats in both rows. At 100%, the regular swing patterns have a triplet feel.
        </p>
      </div>
    </details>
  );
}
