import { readFile } from "node:fs/promises";
import { MPEGDecoder } from "mpg123-decoder";
import { EXPORT_RATE, arrangementFrames, exportFrames } from "../audio/exportFrames";
import { type Loudness, measureLoudness, normalizingGainDb } from "../audio/loudness";
import { blankRack, prepare } from "../documents/documents";
import { readDocument } from "../documents/recipe";
import { type AudioSource, renderMp3 } from "../editor/renderMp3";
import { Ensemble } from "../engine/ensemble";
import { buildDocumentAuditionPlan } from "../library/listenDocument";
import { banks, installBank, neededBanks } from "../samples/sampleBanks";

export interface RenderRequest {
  text: string;
  auditionNotes?: string;
  mode: "preview" | "download";
  normalize?: boolean;
}

export interface Rendered {
  bytes: Buffer;
  seconds: number;
  /** Loudness of the finished file. Previews are not measured. */
  loudness?: Loudness & { gainDb: number };
}

async function loadSample(key: string) {
  if (!Object.hasOwn(banks, key)) throw Error("Unknown sample bank");
  const bytes = await readFile(new URL(`./audio/${key}-1.mp3`, import.meta.url));
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const { channelData, sampleRate, samplesDecoded, errors } = decoder.decode(bytes);
    if (!samplesDecoded || errors.length) throw Error("Could not decode sample bank " + key);
    const [left, right = left] = channelData;
    installBank(key, { left, right, rate: sampleRate });
  } finally {
    decoder.free();
  }
}

export function planRender({ text, mode, auditionNotes }: RenderRequest) {
  const doc = readDocument(text);
  // A project must play its own arrangement, even when the first bars are rests.
  if (doc.kind === "project") {
    const session = prepare(blankRack(), doc).g;
    const frames =
      mode === "preview"
        ? Math.min(10 * EXPORT_RATE, arrangementFrames(session))
        : exportFrames(session);
    return { session, frames };
  }
  const { session, seconds } = buildDocumentAuditionPlan(doc, auditionNotes);
  const arrangement = ["sketch", "notes", "drums"].includes(doc.kind);
  const frames =
    mode === "download" && arrangement ? exportFrames(session) : Math.round(seconds * EXPORT_RATE);
  return { session, frames };
}

const BLOCK = 8192;

/** Renders everything first, because the gain depends on the whole piece. */
function measured(engine: Ensemble, frames: number, normalize: boolean) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let at = 0; at < frames; at += BLOCK) {
    engine.render(left.subarray(at, at + BLOCK), right.subarray(at, at + BLOCK));
  }
  const before = measureLoudness([left, right], engine.sr);
  const gainDb = normalize ? normalizingGainDb(before) : 0;
  const gain = 10 ** (gainDb / 20);
  const shifted = (db: number | null) => (db === null ? null : db + gainDb);
  let position = 0;
  const source: AudioSource = {
    sr: engine.sr,
    render(l, r) {
      for (let i = 0; i < l.length; i++, position++) {
        l[i] = left[position] * gain;
        r[i] = right[position] * gain;
      }
    },
  };
  const loudness = { lufs: shifted(before.lufs), truePeakDb: shifted(before.truePeakDb), gainDb };
  return { source, loudness };
}

export async function render(request: RenderRequest): Promise<Rendered> {
  const { session, frames } = planRender(request);
  const keys = [...neededBanks(session)];
  for (const key of keys) await loadSample(key);
  const engine = new Ensemble(EXPORT_RATE);
  engine.set(session);
  engine.running = true;
  const { source, loudness } =
    request.mode === "download"
      ? measured(engine, frames, Boolean(request.normalize))
      : { source: engine, loudness: undefined };
  const mp3 = await renderMp3(source, frames);
  return {
    bytes: Buffer.from(await mp3.arrayBuffer()),
    seconds: frames / EXPORT_RATE,
    loudness,
  };
}
