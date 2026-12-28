import type { Control } from "../audio/protocol";
import { WorkletRackSession } from "../audio/workletSession";
import { blankRack, prepare } from "../documents/documents";
import { readDocument } from "../documents/recipe";
import type { ModuleNode, Session } from "./model";

export interface SynthOptions {
  /** Voltaflora 1 project or patch text. No audition phrase is added. */
  document: string;
  sampleBaseUrl?: string;
  onStatusChange?: (running: boolean, error: string | null) => void;
}

export interface Synth {
  play(): Promise<void>;
  stop(): void;
  dispose(): void;
  /** Normalized knob position. Use "module.Param" or "2/module.Param" for instrument two. */
  set(address: string, value: number): void;
  setMany(values: Readonly<Record<string, number>>): void;
}

function controls(session: Session) {
  const targets = new Map<string, { index: number; node: ModuleNode; key: string }>();
  [session, ...session.layers].forEach((track, index) => {
    const prefix = index ? `${index + 1}/` : "";
    const automated = new Set(track.lanes[0].filter((lane) => lane.on).map((lane) => lane.dest));
    for (const node of track.nodes) {
      for (const key of Object.keys(node.p)) {
        const dest = `${node.id}.${key}`;
        if (!automated.has(dest)) targets.set(prefix + dest, { index, node, key });
      }
    }
  });
  return targets;
}

/** One fixed rack. Only live knob changes cross the worklet port during playback. */
export function createSynth({ document, sampleBaseUrl, onStatusChange }: SynthOptions): Synth {
  const doc = readDocument(document);
  if (doc.kind !== "project" && doc.kind !== "patch")
    throw Error("Expected a Voltaflora project or patch.");
  const session: Session = prepare(blankRack(), doc).g;
  const targets = controls(session);
  const runtime = new WorkletRackSession(session, {
    audioOnly: true,
    sampleBaseUrl,
    onStatusChange,
  });
  let disposed = false;

  function setMany(values: Readonly<Record<string, number>>) {
    if (disposed) throw Error("Synth disposed.");
    // Validate the entire frame before changing even one knob.
    const changes: Control[] = [];
    for (const [address, value] of Object.entries(values)) {
      const target = targets.get(address);
      if (!target) throw Error("Unknown or automated knob: " + address);
      if (!Number.isFinite(value)) throw Error("Invalid knob value: " + address);
      const { index, node, key } = target;
      const position = Math.max(0, Math.min(1, value));
      if (node.p[key] !== position) changes.push([index, "control", node.id, key, position]);
    }
    if (!changes.length) return;
    for (const [index, , id, key, position] of changes) {
      const track = index ? session.layers[index - 1] : session;
      track.nodes.find((node) => node.id === id)!.p[key] = position;
    }
    runtime.setControls(changes);
  }

  return {
    async play() {
      if (disposed) throw Error("Synth disposed.");
      await runtime.play();
    },
    stop: () => runtime.stop(),
    dispose() {
      disposed = true;
      runtime.dispose();
    },
    set: (address, value) => setMany({ [address]: value }),
    setMany,
  };
}
