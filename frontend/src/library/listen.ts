import type { Patch, Session } from "../engine/model";
import { Ensemble } from "../engine/ensemble";
import { ensureWasmReadySyncOrPreload, preloadWasmKernel } from "../audio/wasmLoader";
import { previewBanks } from "../samples/sampleBanks";
import {
  buildDocumentAuditionPlan,
  buildPatchAuditionSession,
  type AuditionRenderPlan,
} from "./listenDocument";
import type { SoundPreviewPayload } from "./soundSearch";

let context: AudioContext | undefined;
let source: AudioBufferSourceNode | null = null;
let serial = 0;

ensureWasmReadySyncOrPreload();

export function stopPreview(): void {
  serial++;
  if (source) {
    source.onended = null;
    source.stop();
    source.disconnect();
    source = null;
  }
}

// Preserved public entry point for patch audition graph construction.
export function auditionGraph(patch: Patch, auditionNotes = ""): Session {
  return buildPatchAuditionSession(patch, auditionNotes);
}

function resolveRenderPlan(payload: SoundPreviewPayload): AuditionRenderPlan {
  const auditionNotes = payload.auditionNotes ?? "";
  if (payload.doc) return buildDocumentAuditionPlan(payload.doc, auditionNotes);
  if (payload.patch) {
    return buildDocumentAuditionPlan(
      {
        voltaflora: 1,
        kind: "patch",
        name: payload.patch.name || "Audition",
        patch: payload.patch,
      },
      auditionNotes
    );
  }
  throw Error("No previewable sound payload.");
}

export function normalizeRenderedBuffer(l: Float32Array, r: Float32Array): number {
  let peak = 0;
  for (let i = 0; i < l.length; i++) {
    peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  }
  if (!(peak > 1e-5)) throw Error("No audio from this item with the preview phrase.");
  for (let i = 0; i < l.length; i++) {
    const k = Math.min(2, 0.42 / peak) * Math.min(1, (l.length - i) / 3000, i / 40);
    l[i] *= k;
    r[i] *= k;
  }
  return peak;
}

export function renderAuditionOffline(
  plan: AuditionRenderPlan,
  sr = 24000
): { left: Float32Array; right: Float32Array; peak: number } {
  const frames = Math.round(plan.seconds * sr);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  const engine = new Ensemble(sr);
  engine.set(plan.session);
  engine.running = true;
  engine.render(left, right);
  const peak = normalizeRenderedBuffer(left, right);
  return { left, right, peak };
}

export async function listen(
  make: () => SoundPreviewPayload | Promise<SoundPreviewPayload>,
  started: () => void,
  ended: () => void
): Promise<void> {
  stopPreview();
  const token = serial;
  await preloadWasmKernel();
  context ??= new AudioContext();
  await Promise.race([
    context.resume().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 150)),
  ]);
  const payload = await make();
  if (token !== serial) return;

  const plan = resolveRenderPlan(payload);
  const release = await previewBanks(plan.session);
  try {
    if (token !== serial) return;
    const sr = 32000;
    const buffer = context.createBuffer(2, Math.round(plan.seconds * sr), sr);
    const l = buffer.getChannelData(0);
    const r = buffer.getChannelData(1);
    const e = new Ensemble(sr);
    e.set(plan.session);
    e.running = true;
    for (let i = 0; i < l.length; i += 8192) {
      if (token !== serial) return;
      e.render(l.subarray(i, i + 8192), r.subarray(i, i + 8192));
      await new Promise((done) => setTimeout(done, 0));
    }
    normalizeRenderedBuffer(l, r);
    if (token !== serial) return;
    source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => {
      source?.disconnect();
      source = null;
      ended();
    };
    source.start();
    started();
  } finally {
    release();
  }
}

export async function listenDocument(
  loadDoc: () => Record<string, unknown> | Promise<Record<string, unknown>>,
  auditionNotes = "",
  started: () => void = () => {},
  ended: () => void = () => {}
): Promise<void> {
  await listen(async () => ({ doc: await loadDoc(), auditionNotes }), started, ended);
}
