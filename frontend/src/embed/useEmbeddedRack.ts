import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { preloadWasmKernel } from "../audio/wasmLoader";
import { WorkletRackSession } from "../audio/workletSession";
import type { ModuleNode, Session } from "../engine/model";
import { laneCount } from "../engine/programs";
import { resolve } from "../engine/voices";
import { isAnalogFilter, resolveAnalog, supportsAnalog } from "../modules/analog";
import { collectInspectedModuleIds } from "./inspectPaint";
import { candidatePatchValid, computeCompatibleInputs, paintEmbeddedRackFrame } from "./livePaint";
import {
  buildExerciseBlueprint,
  clampParamByPolicy,
  countEditableCapabilities,
  isPortEditable,
} from "./policy";
import type {
  EmbeddedRackProps,
  ExerciseBlueprint,
  ModuleCardHandlers,
  RackExercisePolicy,
  VisibleCardContext,
} from "./types";

interface LoadedExerciseState {
  blueprint: ExerciseBlueprint | null;
  baseline: Session | null;
  error: string | null;
}

function nextSessionForInputClick(
  bp: ExerciseBlueprint,
  chosenPort: string,
  portId: string,
  policy: RackExercisePolicy | undefined
): { nextSession: Session | null; nextChosen: string } {
  const session = bp.session;
  if (chosenPort) {
    const compat = computeCompatibleInputs(bp, session, chosenPort, policy);
    if (!compat.has(portId)) return { nextSession: null, nextChosen: "" };
    const nextWires = session.wires
      .filter(([, dst]) => dst !== portId)
      .concat([[chosenPort, portId]]);
    return { nextSession: { ...session, wires: nextWires }, nextChosen: "" };
  }
  const existing = session.wires.find(([, dst]) => dst === portId);
  if (!existing || !isPortEditable(policy, existing[0])) {
    return { nextSession: null, nextChosen: "" };
  }
  const remaining = session.wires.filter(([, dst]) => dst !== portId);
  if (!candidatePatchValid(session, remaining)) {
    return { nextSession: null, nextChosen: "" };
  }
  return { nextSession: { ...session, wires: remaining }, nextChosen: existing[0] };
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
  const {
    bundle,
    componentSha256,
    document: docProp,
    agentText,
    policy,
    title,
    sampleBaseUrl,
  } = props;
  const runtimeRef = useRef<WorkletRackSession | null>(null);
  const [loaded, setLoaded] = useState<LoadedExerciseState>({
    blueprint: null,
    baseline: null,
    error: null,
  });
  const [chosenPort, setChosenPort] = useState("");
  const [running, setRunning] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    runtimeRef.current?.dispose();
    runtimeRef.current = null;

    buildExerciseBlueprint({ bundle, componentSha256, document: docProp, agentText, policy, title })
      .then((bp) => {
        if (!active) return;
        const baseline = structuredClone(bp.session);
        const rt = new WorkletRackSession(bp.session, {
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
        setChosenPort("");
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
  }, [agentText, bundle, componentSha256, docProp, policy, sampleBaseUrl, title]);

  return { runtimeRef, loaded, setLoaded, chosenPort, setChosenPort, running, audioError };
}

function useMutationHandlers(
  blueprint: ExerciseBlueprint | null,
  policy: RackExercisePolicy | undefined,
  chosenPort: string,
  setChosenPort: (updater: string | ((prev: string) => string)) => void,
  replaceSession: (next: Session, syncWorklet: boolean) => void,
  runtimeRef: RefObject<WorkletRackSession | null>
): ModuleCardHandlers {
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

  const onPortSelect = useCallback(
    (portId: string, isOutput: boolean) => {
      if (!blueprint || !isPortEditable(policy, portId)) return;
      if (isOutput) {
        setChosenPort((prev) => (prev === portId ? "" : portId));
        return;
      }
      const res = nextSessionForInputClick(blueprint, chosenPort, portId, policy);
      setChosenPort(res.nextChosen);
      if (res.nextSession) replaceSession(res.nextSession, true);
    },
    [blueprint, chosenPort, policy, replaceSession, setChosenPort]
  );

  return useMemo(
    () => ({ onParamChange, onModDepthChange, onToggleAnalog, onToggleBypass, onPortSelect }),
    [onModDepthChange, onParamChange, onPortSelect, onToggleAnalog, onToggleBypass]
  );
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
}

function useVisibleCardView(
  blueprint: ExerciseBlueprint | null,
  chosenPort: string,
  policy: RackExercisePolicy | undefined
) {
  const visibleNodes = useMemo(() => {
    if (!blueprint) return [];
    const byId = new Map(blueprint.session.nodes.map((n) => [n.id, n]));
    return blueprint.visibleIds
      .map((id) => byId.get(id))
      .filter((n): n is ModuleNode => Boolean(n));
  }, [blueprint]);

  const cardContext: VisibleCardContext | null = useMemo(() => {
    if (!blueprint) return null;
    const compatiblePorts = chosenPort
      ? computeCompatibleInputs(blueprint, blueprint.session, chosenPort, policy)
      : new Set<string>();
    return {
      session: blueprint.session,
      poly: resolve(blueprint.session),
      copies: laneCount(blueprint.session),
      chosenPort,
      compatiblePorts,
      policy,
    };
  }, [blueprint, chosenPort, policy]);

  const editableCount = useMemo(
    () => countEditableCapabilities(policy, visibleNodes),
    [policy, visibleNodes]
  );

  return { visibleNodes, cardContext, editableCount };
}

export function useEmbeddedRack(
  props: EmbeddedRackProps,
  rootRef: RefObject<HTMLDivElement | null>
): EmbeddedRackController {
  const { runtimeRef, loaded, setLoaded, chosenPort, setChosenPort, running, audioError } =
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

  const handlers = useMutationHandlers(
    blueprint,
    props.policy,
    chosenPort,
    setChosenPort,
    replaceSession,
    runtimeRef
  );

  const togglePlay = useCallback(() => {
    const rt = runtimeRef.current;
    if (!rt) return;
    if (rt.running) rt.stop(false);
    else void rt.play(false);
  }, [runtimeRef]);

  const resetExercise = useCallback(() => {
    if (!loaded.baseline || !loaded.blueprint) return;
    const restored = structuredClone(loaded.baseline);
    setChosenPort("");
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
  }, [loaded.baseline, loaded.blueprint, runtimeRef, setChosenPort, setLoaded]);

  const { visibleNodes, cardContext, editableCount } = useVisibleCardView(
    blueprint,
    chosenPort,
    props.policy
  );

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
  };
}
