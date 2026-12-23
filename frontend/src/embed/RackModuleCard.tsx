import { paths } from "../components/icons";
import { canBypass } from "../engine/bypass";
import type { Mapping, ModuleDefinition, ModuleNode, Session } from "../engine/model";
import { isBoundary, polyPort, signature } from "../engine/voices";
import { supportsAnalog } from "../modules/analog";
import { delayControlLabel, delayControlShown } from "../modules/delayLayout";
import { moduleTitle } from "../modules/moduleNames";
import { connectedDomain, types } from "../modules/modules";
import { mapping as sampleMap } from "../samples/sampleBanks";
import { RackKnob } from "./RackKnob";
import { SpectrumRangeSelect } from "./SpectrumRangeSelect";
import { getParamAccess, isAnalogEditable, isBypassEditable, resolveWireColor } from "./policy";
import type { ModuleCardHandlers, RackExercisePolicy, VisibleCardContext } from "./types";

function isSamplerControlShown(n: ModuleNode, k: string): boolean {
  if (k === "Root") return !sampleMap(n.sample);
  if (k === "Damper") return n.sample?.bank === "grand";
  if (k === "Blend") return (sampleMap(n.sample)?.layers ?? 0) > 1;
  if (k === "Crossfade") return n.p.Mode >= 0.75;
  return true;
}

function isControlShown(session: Session, n: ModuleNode, k: string): boolean {
  const id = `${n.id}.${k}`;
  if (session.mods.some((m: Mapping) => m.dest === id)) return true;
  if (n.t === "sampler") return isSamplerControlShown(n, k);
  if (n.t === "delay") return delayControlShown(n, k, connectedDomain(session, `${n.id}.In`));
  if (n.t === "cavity" && k === "Volume") return n.p.Geometry >= 0.5;
  if (n.t === "membrane" && k === "Aspect") return n.p.Shape >= 0.5;
  return true;
}

function resolveKnobLabel(session: Session, n: ModuleNode, paramKey: string, unit: string): string {
  if (n.t === "delay")
    return delayControlLabel(n, paramKey, connectedDomain(session, `${n.id}.In`));
  if (unit === "sendGain") return `Send ${paramKey.at(-1) ?? ""}`;
  if (n.t === "macro" && Array.isArray(n.names)) {
    const idx = "ABCD".indexOf(paramKey);
    const raw = idx >= 0 ? n.names[idx] : undefined;
    if (typeof raw === "string") return raw.slice(0, 7);
  }
  return paramKey;
}

function resolveVoiceBadge(n: ModuleNode, poly: Set<string>, copies: number): string {
  if (types[n.t]?.global) return "Global";
  if (isBoundary(n)) return "Reduce";
  return poly.has(n.id) ? `×${copies}` : "Shared";
}

export interface SocketViewProps {
  portId: string;
  label: string;
  isOutput: boolean;
  isPoly: boolean;
  wireColor: string;
  editable: boolean;
  chosenPort: string;
  chosenIsOutput: boolean;
  compatiblePorts: ReadonlySet<string>;
  socketFirst?: boolean;
  onSelect: (portId: string, isOutput: boolean) => void;
}

function computePatchingToken(
  chosenPort: string,
  chosenIsOutput: boolean,
  portId: string,
  isOutput: boolean,
  editable: boolean,
  compatiblePorts: ReadonlySet<string>
): string {
  if (!chosenPort) return "";
  if (chosenPort === portId) return "is-chosen";
  if (editable && compatiblePorts.has(portId)) return "compatible";
  if (chosenIsOutput === isOutput) return "";
  return "bad";
}

function SocketInner({
  socketFirst,
  socketClass,
  wireColor,
  label,
}: {
  socketFirst: boolean;
  socketClass: string;
  wireColor: string;
  label: string;
}) {
  const socketEl = <i className={socketClass} data-wire={wireColor || undefined} />;
  const labelEl = <span className="vf-jack-label">{label}</span>;
  return socketFirst ? (
    <>
      {socketEl}
      {labelEl}
    </>
  ) : (
    <>
      {labelEl}
      {socketEl}
    </>
  );
}

export function RackSocket(props: SocketViewProps) {
  const {
    portId,
    label,
    isOutput,
    isPoly,
    wireColor,
    editable,
    chosenPort,
    chosenIsOutput,
    compatiblePorts,
    socketFirst = false,
    onSelect,
  } = props;

  const patchToken = computePatchingToken(
    chosenPort,
    chosenIsOutput,
    portId,
    isOutput,
    editable,
    compatiblePorts
  );
  const sideCls = isOutput ? "out" : "in";
  const editCls = editable ? "is-editable" : "is-locked";
  const polyCls = isPoly ? " many" : "";
  const inlineCls = socketFirst ? " is-inline" : "";
  const patchCls = patchToken ? ` ${patchToken}` : "";
  const socketClass = wireColor ? "vf-socket plug" : "vf-socket";
  const ariaSide = isOutput ? "output" : "input";

  return (
    <button
      type="button"
      data-port={portId}
      data-side={sideCls}
      data-editable={editable ? "true" : "false"}
      aria-label={`${portId} ${ariaSide} socket`}
      aria-disabled={!editable}
      className={`vf-jack ${sideCls} ${editCls}${polyCls}${inlineCls}${patchCls}`}
      onClick={() => {
        if (editable) onSelect(portId, isOutput);
      }}
    >
      <SocketInner
        socketFirst={socketFirst}
        socketClass={socketClass}
        wireColor={wireColor}
        label={label}
      />
    </button>
  );
}

interface CardHeaderProps {
  node: ModuleNode;
  def: ModuleDefinition;
  badge: string;
  policy?: RackExercisePolicy;
  onToggleAnalog: (node: ModuleNode) => void;
  onToggleBypass: (node: ModuleNode) => void;
}

function HeaderActionPills({
  node,
  policy,
  onToggleAnalog,
  onToggleBypass,
}: {
  node: ModuleNode;
  policy?: RackExercisePolicy;
  onToggleAnalog: (node: ModuleNode) => void;
  onToggleBypass: (node: ModuleNode) => void;
}) {
  const analogEditable = supportsAnalog(node.t) && isAnalogEditable(policy, node.id);
  const analogOn = Boolean(node.analog?.on);
  const bypassEditable = canBypass(node.t) && isBypassEditable(policy, node.id);
  const bypassed = Boolean(node.bypass);
  const showAnalog = analogEditable || analogOn;
  const showBypass = bypassEditable || bypassed;

  return (
    <>
      {showAnalog && (
        <button
          type="button"
          className={`vf-pill${analogOn ? " is-on" : ""}`}
          aria-pressed={analogOn}
          disabled={!analogEditable}
          data-analog-toggle={node.id}
          onClick={() => onToggleAnalog(node)}
        >
          ANA
        </button>
      )}
      {showBypass && (
        <button
          type="button"
          className={`vf-pill${bypassed ? " is-warn" : ""}`}
          aria-pressed={bypassed}
          disabled={!bypassEditable}
          data-bypass-toggle={node.id}
          onClick={() => onToggleBypass(node)}
        >
          BYP
        </button>
      )}
    </>
  );
}

function resolveDisplayName(node: ModuleNode, def: ModuleDefinition): string {
  return moduleTitle(node, def.name);
}

function CardHeader({ node, def, badge, policy, onToggleAnalog, onToggleBypass }: CardHeaderProps) {
  const iconPath = paths[node.t] || paths.Scope;
  const displayName = resolveDisplayName(node, def);

  return (
    <header className="vf-card-head">
      <svg
        className="vf-card-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={iconPath} />
      </svg>
      <span className="vf-mod-name" title={def.description}>
        {displayName}
      </span>
      <div className="vf-grow" />
      <HeaderActionPills
        node={node}
        policy={policy}
        onToggleAnalog={onToggleAnalog}
        onToggleBypass={onToggleBypass}
      />
      <span className="vf-voice-tag">{badge}</span>
    </header>
  );
}

export interface RackModuleCardProps {
  node: ModuleNode;
  ctx: VisibleCardContext;
  handlers: ModuleCardHandlers;
}

function renderModuleSocket(
  nodeId: string,
  portKey: string,
  isOutput: boolean,
  ctx: VisibleCardContext,
  onSelect: (portId: string, isOutput: boolean) => void
) {
  const portId = `${nodeId}.${portKey}`;
  const edge = ctx.session.wires.find((w) => (isOutput ? w[0] === portId : w[1] === portId));
  return (
    <RackSocket
      key={portId}
      portId={portId}
      label={portKey === "Pair" ? "Stereo" : portKey}
      isOutput={isOutput}
      isPoly={polyPort(ctx.poly, edge?.[0] || portId)}
      wireColor={edge ? resolveWireColor(ctx.session, edge[0]) : ""}
      editable={ctx.editablePorts.has(portId)}
      chosenPort={ctx.chosenPort}
      chosenIsOutput={ctx.chosenIsOutput}
      compatiblePorts={ctx.compatiblePorts}
      onSelect={onSelect}
    />
  );
}

export function RackModuleCard({ node, ctx, handlers }: RackModuleCardProps) {
  const def = types[node.t];
  if (!def) return null;
  const sig = signature(node, def);
  const { session, poly, copies, policy } = ctx;
  const visibleParams = Object.keys(node.p).filter((k) => isControlShown(session, node, k));
  const badge = resolveVoiceBadge(node, poly, copies);
  const cardCls = node.bypass ? "vf-card is-bypassed" : "vf-card";
  const displayName = resolveDisplayName(node, def);

  return (
    <article data-id={node.id} data-accent={def.color} className={cardCls}>
      <CardHeader
        node={node}
        def={def}
        badge={badge}
        policy={policy}
        onToggleAnalog={handlers.onToggleAnalog}
        onToggleBypass={handlers.onToggleBypass}
      />
      <div className="vf-display">
        <canvas data-display={node.id} aria-label={`${displayName} signal display`} />
        {node.t === "spectrum" && <SpectrumRangeSelect />}
      </div>
      <div className="vf-params">
        {visibleParams.map((k) => {
          const pDef = sig.params[k];
          return pDef ? (
            <RackKnob
              key={k}
              nodeId={node.id}
              paramKey={k}
              label={resolveKnobLabel(session, node, k, pDef[3])}
              value={node.p[k]}
              def={pDef}
              access={getParamAccess(policy, `${node.id}.${k}`)}
              session={session}
              policy={policy}
              onParamChange={handlers.onParamChange}
              onModDepthChange={handlers.onModDepthChange}
            />
          ) : null;
        })}
      </div>
      <div className="vf-jacks">
        {Object.keys(sig.inputs).map((k) =>
          renderModuleSocket(node.id, k, false, ctx, handlers.onPortSelect)
        )}
        <div className="vf-grow" />
        {Object.keys(sig.outputs).map((k) =>
          renderModuleSocket(node.id, k, true, ctx, handlers.onPortSelect)
        )}
      </div>
    </article>
  );
}
