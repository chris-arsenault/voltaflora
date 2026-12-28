import { stopPreview } from "../library/listen";
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { preloadWasmKernel } from "../audio/wasmLoader";
import { WorkletRackSession } from "../audio/workletSession";
import type { ModuleNode, Session } from "../engine/model";
import { laneCount } from "../engine/programs";
import { resolve } from "../engine/voices";
import { isAnalogFilter, resolveAnalog, supportsAnalog } from "../modules/analog";
import { collectInspectedModuleIds } from "./inspectPaint";
import { computeCompatiblePorts, paintEmbeddedRackFrame } from "./livePaint";
import {
  buildEditablePortSet,
  buildExerciseBlueprint,
  clampParamByPolicy,
  countEditableCapabilities,
} from "./policy";
import type {
  EmbeddedRackProps,
  ExerciseBlueprint,
  ModuleCardHandlers,
  RackExercisePolicy,
  VisibleCardContext,
} from "./types";
import {
  NO_CHOICE,
  resolvePortClick,
  tryConnectPair,
  tryDisconnectInput,
  type ChosenPortState,
} from "./wirePatching";

interface LoadedExerciseState {
  blueprint: ExerciseBlueprint | null;
  baseline: Session | null;
  error: string | null;
}

function toggleAnalogOnNode(target: ModuleNode): ModuleNode {
  const filter = isAnalogFilter(target.t);
  const base = resolveAnalog(target.analog, filter);
  return {
    ...target,
    analog: {
      on: !base.on,
      tol: base.tol,
      drift: base.drift,
      warmth: base.warmth,
      ...(filter ? { circuit: base.circuit } : {}),
      ...(target.t === "filter" ? { track: base.track } : {}),
    },
  };
}

function useFrameAnimationLoop(
  rootRef: RefObject<HTMLDivElement | null>,
  blueprint: ExerciseBlueprint | null,
  runtimeRef: RefObject<WorkletRackSession | null>,
  running: boolean
): void {
  useEffect(() => {
    if (rootRef.current && blueprint) {
      paintEmbeddedRackFrame(rootRef.current, blueprint.session, runtimeRef.current);
    }
  }, [blueprint, rootRef, running, runtimeRef]);

  useEffect(() => {
    let mounted = true;
    void preloadWasmKernel().then(
      () => {
        if (mounted && rootRef.current && blueprint) {
          paintEmbeddedRackFrame(rootRef.current, blueprint.session, runtimeRef.current);
        }
      },
      () => undefined
    );
    return () => {
      mounted = false;
    };
  }, [blueprint, rootRef, runtimeRef]);

  useEffect(() => {
    if (!running || !blueprint) return undefined;
    let rafId = 0;
    let lastPaint = 0;
    const tick = (now: number) => {
      rafId = requestAnimationFrame(tick);
      if (now - lastPaint < 24) return;
      lastPaint = now;
      if (rootRef.current) {
        paintEmbeddedRackFrame(rootRef.current, blueprint.session, runtimeRef.current);
      }
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [blueprint, rootRef, running, runtimeRef]);
}

function useLoadedBlueprint(props: EmbeddedRackProps) {
  const { document: docProp, agentText, policy, title, sampleBaseUrl } = props;
  const runtimeRef = useRef<WorkletRackSession | null>(null);
  const [loaded, setLoaded] = useState<LoadedExerciseState>({
    blueprint: null,
    baseline: null,
    error: null,
  });
  const [chosen, setChosen] = useState<ChosenPortState>(NO_CHOICE);
  const [running, setRunning] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    runtimeRef.current?.dispose();
    runtimeRef.current = null;

    buildExerciseBlueprint({ document: docProp, agentText, policy, title })
      .then((bp) => {
        if (!active) return;
        const baseline = structuredClone(bp.session);
        const rt = new WorkletRackSession(bp.session, {
          onClaimPlayback: stopPreview,
          sampleBaseUrl,
          onStatusChange: (isRun, err) => {
            if (!active) return;
            setRunning(isRun);
            setAudioError(err);
          },
        });
        rt.setDisplayedIds([
          ...bp.visibleIds,
          ...collectInspectedModuleIds(bp.session, policy?.inspect),
        ]);
        runtimeRef.current = rt;
        setChosen(NO_CHOICE);
        setRunning(false);
        setAudioError(null);
        setLoaded({ blueprint: bp, baseline, error: null });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoaded({
          blueprint: null,
          baseline: null,
          error: err instanceof Error ? err.message : "Could not load Voltaflora exercise.",
        });
      });

    return () => {
      active = false;
      runtimeRef.current?.dispose();
      runtimeRef.current = null;
    };
  }, [agentText, docProp, policy, sampleBaseUrl, title]);

  return { runtimeRef, loaded, setLoaded, chosen, setChosen, running, audioError };
}

function useNodeControlHandlers(
  blueprint: ExerciseBlueprint | null,
  policy: RackExercisePolicy | undefined,
  replaceSession: (next: Session, syncWorklet: boolean) => void,
  runtimeRef: RefObject<WorkletRackSession | null>
) {
  const onParamChange = useCallback(
    (nodeId: string, paramKey: string, nextValue: number) => {
      if (!blueprint) return;
      const clamped = clampParamByPolicy(policy, `${nodeId}.${paramKey}`, nextValue);
      const nextNodes = blueprint.session.nodes.map((n) =>
        n.id === nodeId ? { ...n, p: { ...n.p, [paramKey]: clamped } } : n
      );
      runtimeRef.current?.setKnob(nodeId, paramKey, clamped);
      replaceSession({ ...blueprint.session, nodes: nextNodes }, false);
    },
    [blueprint, policy, replaceSession, runtimeRef]
  );

  const onModDepthChange = useCallback(
    (modIndex: number, nextDepth: number) => {
      if (!blueprint || !blueprint.session.mods[modIndex]) return;
      const nextMods = blueprint.session.mods.map((m, idx) =>
        idx === modIndex ? { ...m, depth: nextDepth } : m
      );
      replaceSession({ ...blueprint.session, mods: nextMods }, true);
    },
    [blueprint, replaceSession]
  );

  const onToggleAnalog = useCallback(
    (node: ModuleNode) => {
      if (!blueprint || !supportsAnalog(node.t)) return;
      const nextNodes = blueprint.session.nodes.map((n) =>
        n.id === node.id ? toggleAnalogOnNode(n) : n
      );
      replaceSession({ ...blueprint.session, nodes: nextNodes }, true);
    },
    [blueprint, replaceSession]
  );

  const onToggleBypass = useCallback(
    (node: ModuleNode) => {
      if (!blueprint) return;
      const nextNodes = blueprint.session.nodes.map((n) =>
        n.id === node.id ? { ...n, bypass: !n.bypass } : n
      );
      replaceSession({ ...blueprint.session, nodes: nextNodes }, true);
    },
    [blueprint, replaceSession]
  );

  return { onParamChange, onModDepthChange, onToggleAnalog, onToggleBypass };
}

function usePortPatchHandlers(
  blueprint: ExerciseBlueprint | null,
  editablePorts: ReadonlySet<string>,
  chosen: ChosenPortState,
  setChosen: (next: ChosenPortState) => void,
  replaceSession: (next: Session, syncWorklet: boolean) => void
) {
  const onPortSelect = useCallback(
    (portId: string, isOutput: boolean) => {
      if (!blueprint) return;
      const res = resolvePortClick(blueprint.session, editablePorts, chosen, portId, isOutput);
      setChosen(res.nextChosen);
      if (res.nextSession) replaceSession(res.nextSession, true);
    },
    [blueprint, chosen, editablePorts, replaceSession, setChosen]
  );

  const onArmPort = useCallback(
    (portId: string, isOutput: boolean) => {
      if (editablePorts.has(portId)) setChosen({ port: portId, isOutput });
    },
    [editablePorts, setChosen]
  );

  const onConnectPorts = useCallback(
    (sourcePort: string, destPort: string) => {
      if (!blueprint) return;
      const next = tryConnectPair(blueprint.session, editablePorts, sourcePort, destPort);
      setChosen(NO_CHOICE);
      if (next) replaceSession(next, true);
    },
    [blueprint, editablePorts, replaceSession, setChosen]
  );

  const onDisconnectInput = useCallback(
    (destPort: string, armSource: boolean): string => {
      if (!blueprint) return "";
      const res = tryDisconnectInput(blueprint.session, editablePorts, destPort);
      if (!res) return "";
      replaceSession(res.nextSession, true);
      setChosen(armSource ? { port: res.removedSource, isOutput: true } : NO_CHOICE);
      return res.removedSource;
    },
    [blueprint, editablePorts, replaceSession, setChosen]
  );

  const onCancelPortChoice = useCallback(() => setChosen(NO_CHOICE), [setChosen]);

  return { onPortSelect, onArmPort, onConnectPorts, onDisconnectInput, onCancelPortChoice };
}

export interface EmbeddedRackController {
  blueprint: ExerciseBlueprint | null;
  error: string | null;
  audioError: string | null;
  running: boolean;
  revision: number;
  visibleNodes: ModuleNode[];
  cardContext: VisibleCardContext | null;
  editableCount: number;
  handlers: ModuleCardHandlers;
  togglePlay: () => void;
  resetExercise: () => void;
  repaint: () => void;
}

function useVisibleCardView(
  blueprint: ExerciseBlueprint | null,
  baseline: Session | null,
  chosen: ChosenPortState,
  policy: RackExercisePolicy | undefined
) {
  const editablePorts = useMemo(() => {
    if (!blueprint) return new Set<string>();
    return buildEditablePortSet(blueprint, baseline?.wires ?? blueprint.session.wires, policy);
  }, [baseline, blueprint, policy]);

  const visibleNodes = useMemo(() => {
    if (!blueprint) return [];
    const byId = new Map(blueprint.session.nodes.map((n) => [n.id, n]));
    return blueprint.visibleIds
      .map((id) => byId.get(id))
      .filter((n): n is ModuleNode => Boolean(n));
  }, [blueprint]);

  const cardContext: VisibleCardContext | null = useMemo(() => {
    if (!blueprint) return null;
    const compatiblePorts = chosen.port
      ? computeCompatiblePorts(
          blueprint,
          blueprint.session,
          chosen.port,
          chosen.isOutput,
          editablePorts
        )
      : new Set<string>();
    return {
      session: blueprint.session,
      poly: resolve(blueprint.session),
      copies: laneCount(blueprint.session),
      chosenPort: chosen.port,
      chosenIsOutput: chosen.isOutput,
      compatiblePorts,
      editablePorts,
      policy,
    };
  }, [blueprint, chosen, editablePorts, policy]);

  const editableCount = useMemo(
    () => countEditableCapabilities(policy, visibleNodes),
    [policy, visibleNodes]
  );

  return { editablePorts, visibleNodes, cardContext, editableCount };
}

export function useEmbeddedRack(
  props: EmbeddedRackProps,
  rootRef: RefObject<HTMLDivElement | null>
): EmbeddedRackController {
  const { runtimeRef, loaded, setLoaded, chosen, setChosen, running, audioError } =
    useLoadedBlueprint(props);
  const [revision, setRevision] = useState(0);
  const blueprint = loaded.blueprint;

  useFrameAnimationLoop(rootRef, blueprint, runtimeRef, running);

  const replaceSession = useCallback(
    (nextSession: Session, syncWorklet: boolean) => {
      if (syncWorklet) runtimeRef.current?.setSession(nextSession);
      setLoaded((prev) =>
        prev.blueprint ? { ...prev, blueprint: { ...prev.blueprint, session: nextSession } } : prev
      );
      setRevision((r) => r + 1);
    },
    [runtimeRef, setLoaded]
  );

  const { editablePorts, visibleNodes, cardContext, editableCount } = useVisibleCardView(
    blueprint,
    loaded.baseline,
    chosen,
    props.policy
  );

  const ctrlH = useNodeControlHandlers(blueprint, props.policy, replaceSession, runtimeRef);
  const patchH = usePortPatchHandlers(blueprint, editablePorts, chosen, setChosen, replaceSession);
  const handlers: ModuleCardHandlers = useMemo(() => ({ ...ctrlH, ...patchH }), [ctrlH, patchH]);

  const togglePlay = useCallback(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    if (rt.running) rt.stop(false);
    else void rt.play(false);
  }, [runtimeRef]);

  const resetExercise = useCallback(() => {
    if (!loaded.baseline || !loaded.blueprint) return;
    const restored = structuredClone(loaded.baseline);
    setChosen(NO_CHOICE);
    const rt = runtimeRef.current;
    if (rt) {
      rt.setSession(restored);
      if (rt.running) void rt.play(true);
      else rt.stop(true);
    }
    setLoaded((prev) =>
      prev.blueprint ? { ...prev, blueprint: { ...prev.blueprint, session: restored } } : prev
    );
    setRevision((r) => r + 1);
  }, [loaded.baseline, loaded.blueprint, runtimeRef, setChosen, setLoaded]);

  return {
    blueprint,
    error: loaded.error,
    audioError,
    running,
    revision,
    visibleNodes,
    cardContext,
    editableCount,
    handlers,
    togglePlay,
    resetExercise,
    repaint: () => {
      if (rootRef.current && blueprint)
        paintEmbeddedRackFrame(rootRef.current, blueprint.session, runtimeRef.current);
    },
  };
}
