import { readFile } from "node:fs/promises";
import { MPEGDecoder } from "mpg123-decoder";
import { EXPORT_RATE, arrangementFrames, exportFrames } from "../audio/exportFrames";
import { blankRack, prepare } from "../documents/documents";
import { readDocument } from "../documents/recipe";
import { renderMp3 } from "../editor/renderMp3";
import { Ensemble } from "../engine/ensemble";
import { buildDocumentAuditionPlan } from "../library/listenDocument";
import { banks, installBank, neededBanks } from "../samples/sampleBanks";

export interface RenderRequest {
  text: string;
  auditionNotes?: string;
  mode: "preview" | "download";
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

export async function render(request: RenderRequest) {
  const { session, frames } = planRender(request);
  const keys = [...neededBanks(session)];
  for (const key of keys) await loadSample(key);
  const engine = new Ensemble(EXPORT_RATE);
  engine.set(session);
  engine.running = true;
  const mp3 = await renderMp3(engine, frames);
  return { bytes: Buffer.from(await mp3.arrayBuffer()), seconds: frames / EXPORT_RATE };
}
