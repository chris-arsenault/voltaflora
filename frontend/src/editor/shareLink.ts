import type { ModuleNode, Patch, Session } from "../engine/model";
import { confirmLoad } from "../components/loadConfirm";
import { documentOf, labels, partOf, prepare } from "../documents/documents";
import { decodeShareHash, encodeShareUrl, isShareHash } from "../documents/shareCodec";
import { loadTarget } from "../views/fileDesk";
import { safe } from "../views/studio";
import { modal, toast } from "./dom";
import { loadDocument } from "./files";
import { clampActiveInstrument } from "./selection";
import { instrumentAt } from "../library/multiInstrument";
import { studioState } from "./state";

const BUILTIN_NODES = new Set(["kit", "strips", "summer", "sendin", "sendout", "instout"]);

function plural(n: number, unit: string): string {
  return n + " " + unit + (n === 1 ? "" : "s");
}

function summarizeTarget(session: Session, kind: string): string {
  if (kind === "kit") return plural(session.kit.pads.length, "pad");
  if (kind === "patch") {
    const userModules = session.nodes.filter((n: ModuleNode) => !BUILTIN_NODES.has(n.t)).length;
    return plural(userModules, "module") + " · " + plural(session.settings.voices, "voice");
  }
  const events =
    kind === "drums"
      ? plural(session.drums.length, "lane")
      : plural(session.notes[0].length, "note");
  return events + " · " + plural(session.bars, "bar") + " · " + session.meter.join("/");
}

function availableTargets(doc: Record<string, unknown>): string[] {
  if (doc.kind === "project") {
    return Object.keys(labels).filter((k) => k !== "kit" || Boolean(doc.kit));
  }
  if (doc.kind === "sketch") return ["sketch", "notes", "drums"];
  return [doc.kind as string];
}

function lacksGeneratorGate(next: Session): boolean {
  if (next.clip || next.generator?.gate || next.generator?.event) return false;
  const list = next.generators as Array<Record<string, unknown>> | undefined;
  return !list?.some((v) => Boolean(v?.gate || v?.event));
}

function extraImportNotes(
  current: Session,
  next: Session,
  part: Record<string, unknown>,
  target: string
): string[] {
  const extra: string[] = [];
  if (target === "notes" || target === "drums") {
    const meter = part.meter as number[] | undefined;
    if (meter && meter.join("/") !== current.meter.join("/")) {
      extra.push(
        "The link uses " +
          meter.join("/") +
          ". This row will play in " +
          current.meter.join("/") +
          "."
      );
    }
    if (current.bars !== next.bars) {
      extra.push("The sequence will extend to " + next.bars + " bars.");
    }
  }
  if (target === "project" && lacksGeneratorGate(next)) {
    extra.push("The generator has no gate source. Switch to Clip to hear the notes.");
  }
  return extra;
}

function clearShareHash(): void {
  if (!isShareHash(window.location.hash)) return;
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
}

export function stageSharedDocument(doc: Record<string, unknown>): void {
  const existing = document.querySelector<HTMLDialogElement>(".loadConfirm[open]");
  if (existing) existing.close();

  const kinds = availableTargets(doc);
  const current = studioState.g;
  const alternate = studioState.alternate as Patch | null;
  const bank = studioState.bank;
  const activeSlot = clampActiveInstrument();

  function stage(target: string) {
    const slot = target === "patch" || target === "notes" ? activeSlot : null;
    const part = partOf(doc, target, slot ?? 0) as Record<string, unknown>;
    const pending = prepare(current, part, alternate, bank, null, slot);
    const where = loadTarget(current, target, null, bank, slot ?? 0);
    const extra = extraImportNotes(current, pending.g, part, target);
    const prefix = doc.kind === target ? "" : "From " + (doc.name as string) + " · ";
    const targetGraph = slot !== null ? instrumentAt(pending.g, slot) : pending.g;
    return {
      ...where,
      kind: labels[target],
      name: part.name as string,
      meta: prefix + summarizeTarget(targetGraph, target),
      description: [where.description, ...extra].join(" "),
      apply: () => loadDocument(pending, target),
    };
  }

  const initialTarget = doc.kind as string;
  confirmLoad(
    stage(initialTarget),
    kinds.map((k) => ({ label: labels[k], stage: () => stage(k) }))
  );
  const confirmDialog = document.querySelector<HTMLDialogElement>(".loadConfirm[open]");
  confirmDialog?.addEventListener("close", clearShareHash, { once: true });
}

function showClipboardFallback(url: string, label: string): void {
  modal(
    "Share " + label.toLowerCase(),
    `<label class="fileLabel">Copy this link to share<input id="shareUrlBox" readonly value="${safe(url)}"></label><p class="fileWarn">Contains the complete ${safe(label.toLowerCase())} in the URL fragment.</p>`
  );
  const input = document.querySelector<HTMLInputElement>("#shareUrlBox");
  input?.focus();
  input?.select();
}

export async function copyShareUrl(
  doc: Record<string, unknown>,
  baseHref = window.location.href
): Promise<{ url: string; copied: boolean }> {
  const url = await encodeShareUrl(doc, baseHref);
  try {
    await navigator.clipboard.writeText(url);
    return { url, copied: true };
  } catch {
    return { url, copied: false };
  }
}

export async function shareCurrentProject(): Promise<void> {
  try {
    const doc = documentOf(
      studioState.g,
      "project",
      undefined,
      studioState.alternate as Patch | null,
      studioState.bank
    );
    prepare(studioState.g, doc, studioState.alternate as Patch | null, studioState.bank, null);
    const { url, copied } = await copyShareUrl(doc);
    if (copied) toast("Project link copied · " + url.length + " chars");
    else showClipboardFallback(url, "Project");
  } catch (error) {
    toast(error instanceof Error ? error.message : "Could not create share link.");
  }
}

export async function openShareHashFromLocation(): Promise<void> {
  const hash = window.location.hash;
  if (!isShareHash(hash)) return;
  try {
    const doc = await decodeShareHash(hash);
    stageSharedDocument(doc);
  } catch (error) {
    clearShareHash();
    toast(error instanceof Error ? error.message : "Invalid share link.");
  }
}

export function installShareHashRouter(): void {
  void openShareHashFromLocation();
  window.addEventListener("hashchange", () => {
    void openShareHashFromLocation();
  });
}
