import type { Session } from "../engine/model";
import { resolveInspectLabel } from "./inspectPaint";
import { SpectrumRangeSelect } from "./SpectrumRangeSelect";

export interface InspectStripProps {
  targets: readonly string[];
  session: Session;
}

export function InspectStrip({ targets, session }: InspectStripProps) {
  if (targets.length === 0) return null;
  return (
    <div className="vf-inspect-strip" data-testid="vf-inspect-strip">
      {targets.map((target) => {
        const label = resolveInspectLabel(session, target);
        return (
          <div key={target} className="vf-inspect-card">
            <div className="vf-inspect-head">
              <span>{label}</span>
            </div>
            <div className="vf-inspect-canvas-wrap">
              <canvas data-inspect-target={target} aria-label={`${label} live display`} />
              {(target === "spectrum" ||
                target === "master-spectrum" ||
                session.nodes.some((node) => node.id === target && node.t === "spectrum")) && (
                <SpectrumRangeSelect />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
