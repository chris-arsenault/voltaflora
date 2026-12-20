import type { Session, ModuleNode } from "../engine/model";
import { browser, type SoundBrowserHandle } from "../components/soundBrowser";
import { stopPreview } from "../library/listen";
import type { Sound } from "../library/soundSearch";
import { confirmLoad } from "../components/loadConfirm";
import { padPatch } from "../library/kit";
import {
  labels,
  documentOf,
  extractEffectsFromDocument,
  fromLegacy,
  partOf,
  parseJSON,
  nameOf,
  nameKey,
  blankRack,
  prepare,
} from "../documents/documents";
import {
  defaultEffectTarget,
  emptyEffectRack,
  extractEffectRack,
  parseEffectTarget,
  type EffectTarget,
} from "../library/effectRack";
import type { ShareDocumentKind } from "../documents/documentKinds";
import type { CatalogItemSummary } from "../catalog/types";
import {
  buildFxTargetSelectHtml,
  fetchCloudEntriesForKind,
  loadTargetForFx,
  populateCloudCategorySelect,
  populateCloudTagPicker,
  renderCloudSaveSection,
  renderOwnedItemsHtml,
  runCloudDeskCommand,
  syncCloudStar,
  type DeskEntry,
} from "../catalog/fileDeskCloud";
import { documentToAgentText, encodeGzippedAgentText } from "../documents/agentGzip";
import { readDocument, describe } from "../documents/recipe";
import { safe } from "./studio";
import {
  extractInstrument,
  getVariationSlot,
  instrumentAt,
  instrumentCount,
} from "../library/multiInstrument";

const info: Record<string, any> = {
  patch:
    "Instrument synthesis rack, voice settings, modulation and rack automation. Keeps compositional sends, mixer, notes and drums.",
  fx: "Effect rack modules, cables, modulation and automation. Replaces only the selected send or kit bus.",
  sketch:
    "Piano roll rows, drums, patterns, scratchpad and timing. Keeps your instruments and mixer.",
  notes:
    "Replaces the selected instrument's piano roll notes. Keeps drums, racks and current meter.",
  kit: "Pad patches, samples, balance, choke groups and kit bus. Keeps your beat patterns.",
  drums: "Drum lanes and beat patterns. Keeps the notes, racks and current meter.",
  project:
    "Replaces the entire session, including all instruments, variations, sequence, scratchpad and master volume.",
};
import { storageKey, soundKey, projectKey, backup, reviewBackup } from "../documents/libraryBackup";
const saved = (k: any) => parseJSON(localStorage.getItem(k) || "[]");
export const put = (items: any, d: any) => [
  d,
  ...items.filter((v: any) => v.kind !== d.kind || v.name !== d.name),
];
const filename = (s: string) =>
  s
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "_")
    .trim()
    .slice(0, 96) || "Voltaflora";
function available(d: any): string[] {
  if (d.kind === "project") {
    return Object.keys(labels).filter((k) => {
      if (k === "kit") return Boolean(d.kit);
      if (k === "fx") return extractEffectsFromDocument(d).length > 0;
      return true;
    });
  }
  if (d.kind === "kit") {
    return extractEffectsFromDocument(d).length > 0 ? ["kit", "fx"] : ["kit"];
  }
  if (d.kind === "sketch") return ["sketch", "notes", "drums"];
  return [d.kind];
}
const button = (k: any, title: string, cls = "") =>
  '<button data-f="' + k + '" class="' + cls + '">' + title + "</button>";
const tab = (k: any, title: string, on: any) =>
  '<button data-f="' + k + '" aria-pressed="' + on + '">' + title + "</button>";
const chapters: Record<string, string> = { open: "Open", save: "Save", text: "Agent text" };
function buildSlotSelectHtml(g: Session, currentSlot: number): string {
  const options: string[] = [];
  const total = instrumentCount(g);
  for (let idx = 0; idx < total; idx++) {
    const selected = idx === currentSlot ? "selected" : "";
    const title = "Inst " + (idx + 1) + " · " + safe(instrumentAt(g, idx).name);
    options.push('<option value="' + idx + '" ' + selected + ">" + title + "</option>");
  }
  return (
    '<select id="fileInstSlot" aria-label="Target instrument">' + options.join("") + "</select>"
  );
}

function stageMetricTarget(next: Session, padIdx: number | null | undefined, slot: number | null) {
  if (padIdx != null) return next.kit.pads[padIdx].patch;
  if (slot != null) return instrumentAt(next, slot);
  return next;
}

function projectSliceNotice(doc: { kind?: string; kit?: unknown }, target: string): string {
  if (doc.kind !== "project" || target === "project") return "";
  const suffix = doc.kit ? " and drum kit." : ".";
  return (
    "Imports only the " +
    labels[target].toLowerCase() +
    " from this project; choose Project above to load its full sequence" +
    suffix
  );
}

function resolveReviewTarget(
  docKind: string,
  currentKind: string,
  kinds: string[],
  isPatchOnly: boolean,
  preferDocKind: boolean
): string {
  if (preferDocKind && !isPatchOnly) return docKind;
  return kinds.includes(currentKind) ? currentKind : docKind;
}

function renderDestinationBar(
  g: Session,
  kind: string,
  mode: string,
  where: ReturnType<typeof loadTarget>,
  pad: unknown,
  targetInst: number,
  fxTarget: EffectTarget
): string {
  if (kind === "fx") {
    const dirLabel = mode === "save" ? "Source" : "Target";
    return (
      '<div class="patchDestination" data-accent="' +
      where.accent +
      '"><span>' +
      dirLabel +
      "</span><strong>Effect rack</strong>" +
      buildFxTargetSelectHtml(fxTarget) +
      "</div>"
    );
  }
  const showSlotSelect = !pad && instrumentCount(g) > 1 && (kind === "patch" || kind === "notes");
  if (kind !== "patch" && !showSlotSelect) return '<p class="fileInfo">' + info[kind] + "</p>";
  const slotHtml = showSlotSelect
    ? buildSlotSelectHtml(g, targetInst)
    : "<b>" + safe(where.replaces) + "</b>";
  const dirLabel = mode === "save" ? "Source" : "Target";
  return (
    '<div class="patchDestination" data-accent="' +
    where.accent +
    '"><span>' +
    dirLabel +
    "</span><strong>" +
    safe(where.destination) +
    "</strong>" +
    slotHtml +
    "</div>"
  );
}

function instrumentSlotLabel(g: Session, slot: number, bank: string, isNotes = false): string {
  const multi = instrumentCount(g) > 1;
  if (isNotes) return multi ? "Piano roll · Inst " + (slot + 1) : "Piano roll";
  const prefix = multi ? "Instrument " + (slot + 1) : "Main instrument";
  return prefix + " · Bank " + bank;
}

function resolveAccent(k: string): string {
  if (k === "project") return "project";
  return ["drums", "kit"].includes(k) ? "drum" : "main";
}

function buildPadLoadTarget(g: Session, padIndex: number) {
  const number = String(padIndex + 1).padStart(2, "0");
  return {
    destination: "Drum pad " + number,
    replaces: g.kit.pads[padIndex].patch.name,
    description:
      "Only this pad’s patch changes. Its mix controls, beat and the instruments stay intact.",
    accent: "drum",
    action: "Load into pad " + number,
  };
}

export function loadTarget(
  g: Session,
  k: any,
  padIndex: any,
  bank = "A",
  instrumentIndex = 0,
  fxTarget?: EffectTarget | null
) {
  if (k === "fx" && fxTarget) return loadTargetForFx(g, fxTarget);
  if (k === "patch" && Number.isInteger(padIndex)) return buildPadLoadTarget(g, padIndex);
  const slot = Math.max(0, Math.min(instrumentIndex, instrumentCount(g) - 1));
  const slotBank = getVariationSlot(g, slot, { bank, alternate: null }).bank;
  const targetTrack = k === "patch" || k === "notes" ? instrumentAt(g, slot) : g;
  const multi = instrumentCount(g) > 1;
  const destination = (
    {
      patch: instrumentSlotLabel(g, slot, slotBank, false),
      fx: "Effect rack",
      kit: "Drum rack",
      sketch: "Sequence",
      notes: instrumentSlotLabel(g, slot, slotBank, true),
      drums: "Drum sequencer",
      project: "Entire project",
    } as Record<string, string>
  )[k];
  const patchAction = multi ? "Load into Inst " + (slot + 1) : "Load into Main";
  const action = ({ project: "Replace project", patch: patchAction } as Record<string, string>)[k];
  return {
    destination,
    replaces: nameOf(targetTrack, k),
    description: info[k],
    action,
    accent: resolveAccent(k),
  };
}
const metric = (g: Session, k: any) => {
  const plural = (n: any, unit: string) => n + " " + unit + (n === 1 ? "" : "s");
  if (k === "kit") return plural(g.kit.pads.length, "pad");
  if (k === "fx")
    return plural(
      g.nodes.filter(
        (n: ModuleNode) =>
          !["kit", "strips", "summer", "sendin", "sendout", "instout", "fxin", "fxout"].includes(
            n.t
          )
      ).length,
      "module"
    );
  if (k === "patch")
    return (
      plural(
        g.nodes.filter(
          (n: ModuleNode) =>
            !["kit", "strips", "summer", "sendin", "sendout", "instout", "fxin", "fxout"].includes(
              n.t
            )
        ).length,
        "module"
      ) +
      " · " +
      plural(g.settings.voices, "voice")
    );
  return (
    (k === "drums" ? plural(g.drums.length, "lane") : plural(g.notes[0].length, "note")) +
    " · " +
    plural(g.bars, "bar") +
    " · " +
    g.meter.join("/")
  );
};
export function files(api: any, mode = "open", kind = "patch") {
  const { g, alternate, bank, dialog, modal, download, example, commit, renamed, wav } = api;
  const { padIndex = null, patchOnly } = api;
  let targetInst = Math.max(0, Math.min(api.instrumentIndex ?? 0, instrumentCount(g) - 1));
  let targetFx: EffectTarget = (api.fxTarget as EffectTarget | null) ?? defaultEffectTarget(g);
  const pad = Number.isInteger(padIndex) ? g.kit.pads[padIndex] : null;
  let items: any[] = [],
    draft = "",
    draftKind: any,
    entries: any[] = [],
    cloudEntries: DeskEntry[] = [],
    ownedCloudItems: CatalogItemSummary[] = [],
    cloudLoadedKind = "";
  const $ = (q: any) => dialog.querySelector(q);
  const slotForKind = (k: string) => (!pad && (k === "patch" || k === "notes") ? targetInst : null);
  const fxForKind = (k: string) => (k === "fx" ? targetFx : null);
  const source = () => {
    if (kind === "patch") return pad ? pad.patch : extractInstrument(g, targetInst);
    if (kind === "fx") return extractEffectRack(g, targetFx);
    if (kind === "notes") return instrumentAt(g, targetInst);
    return g;
  };
  const doc = () =>
    kind === "patch" && !pad
      ? documentOf(source() as Session, kind, chosenName())
      : documentOf(g, kind, chosenName(), alternate, bank, targetInst, fxForKind(kind));
  function chosenName() {
    const fallback = kind === "fx" ? nameOf(g, "fx", targetFx) : nameOf(source() as Session, kind);
    const n = ($("#fileName")?.value ?? fallback).trim();
    if (!n) throw Error("Enter a name first.");
    return n;
  }
  function report(message: string, error = false) {
    const box = $(".fileStatus");
    if (!box) return;
    box.textContent = message;
    box.classList.toggle("error", error);
  }
  const textSource = () =>
    kind === "patch" && !pad
      ? describe(source() as Session, "patch", nameOf(source() as Session, "patch"))
      : describe(
          g,
          kind,
          nameOf(source() as Session, kind, fxForKind(kind)),
          alternate,
          bank,
          targetInst,
          fxForKind(kind)
        );
  function exportText(src: any, n: any, k: any) {
    download(src, filename(n) + "." + k + ".txt", "text/plain;charset=utf-8");
  }
  async function copyLink() {
    const d = doc();
    prepare(
      g,
      d,
      alternate,
      bank,
      kind === "patch" ? padIndex : null,
      slotForKind(kind),
      fxForKind(kind)
    );
    const packed = await encodeGzippedAgentText(documentToAgentText(d as Record<string, unknown>));
    try {
      await navigator.clipboard.writeText(packed);
      report(labels[kind] + " gzipped text copied (" + packed.length + " chars).");
    } catch {
      report(packed);
    }
  }
  function buildEntries() {
    entries = [];
    function savedItem(group: any, name: string, desc: any, get: any) {
      entries.push({
        group,
        name,
        desc,
        pick: () => review(get()),
        preview: kind === "patch" ? () => ({ patch: partOf(get(), "patch").patch }) : null,
      });
    }
    for (const d of items)
      if (d.kind === kind)
        savedItem("My browser", d.name, "Saved " + labels[kind].toLowerCase(), () => d);
    for (const ce of cloudEntries) entries.push(ce);
    if (kind === "patch") {
      for (const p of saved(soundKey))
        savedItem("My browser", p.label || p.name, "Stored instrument", () =>
          partOf(fromLegacy(p), "patch")
        );
      if (pad)
        for (const [type, name, desc] of [
          ["sampler", "Sampler", "One shot, gated or looped"],
          ["kick", "Kick synth", "Pitched bass drum"],
          ["snare", "Snare synth", "Body and noise"],
          ["metal", "Metal", "Metallic percussion"],
          ["osc", "Pluck", "Oscillator and envelope"],
          ["empty", "Empty", "Start with a blank pad"],
        ]) {
          const get = () => padPatch(type, g.drums[padIndex]?.sound ?? 0);
          entries.push({
            name,
            desc,
            group: "Pad presets",
            preview: type === "empty" ? null : () => ({ patch: get(), style: "Hit" }),
            pick: () => {
              const patch = get();
              review({ voltaflora: 1, kind: "patch", name: patch.name, patch }, name);
            },
          });
        }
      entries.push({
        name: "Empty rack",
        desc: "Start with an empty instrument rack",
        group: "Blank",
        preview: null,
        pick: () => review(documentOf(blankRack(), "patch", "Empty rack")),
      });
    }
    if (kind === "fx") {
      entries.push({
        name: "Empty effect",
        desc: "Clear the selected effect rack",
        group: "Blank",
        preview: null,
        pick: () =>
          review({
            voltaflora: 1,
            kind: "fx",
            name: "Empty effect",
            fx: emptyEffectRack("Empty effect"),
          }),
      });
    }
    for (const d of items)
      if (d.kind !== kind && available(d).includes(kind))
        savedItem("From files", d.name, "From " + labels[d.kind].toLowerCase(), () => d);
    for (const v of saved(projectKey))
      savedItem("From files", v.name, "Earlier project", () => fromLegacy(v));
  }
  function shelf() {
    buildEntries();
    return `<div class="fileActions">${button("import", "Import file", "primary")}${button("paste", "Paste text")}<small>.txt or .json</small></div><div class="fileLibrary"></div>`;
  }
  function savePanel() {
    const initialTitle = kind === "fx" ? nameOf(g, "fx", targetFx) : nameOf(source(), kind);
    return `<label class="fileLabel">${labels[kind]} name<input id="fileName" maxlength="96" value="${safe(initialTitle)}"></label>
   <div class="fileActions">${button("store", "Save in browser", "primary")}${button("link", "Copy link")}${button("txt", "Download text")}${button("json", "Download JSON")}</div>
   <p class="fileWarn"></p><div class="cloudSaveHost">${renderCloudSaveSection(kind, ownedCloudItems)}</div><div class="fileBottom">${button("wav", "Render loop to WAV", "ghost")}${button("backup", "Back up library")}<div class="grow"></div></div>`;
  }
  function textPanel() {
    if (draftKind !== kind) {
      draft = textSource();
      draftKind = kind;
    }
    return `<div class="fileActions"><a class="fileLink" href="/agent-guide.md" target="_blank" rel="noopener">Agent guide</a><a class="fileLink" href="/agent-reference.md" target="_blank" rel="noopener">Reference</a>${button("sample", "Example patch")}${patchOnly ? "" : button("song", "Example project")}<div class="grow"></div>${button("reset", "Current " + kind, "ghost")}</div>
   <textarea aria-label="Voltaflora text" spellcheck="false" placeholder='Voltaflora patch 1 "My sound"'>${safe(draft)}</textarea>
   <div class="fileActions">${button("review", "Review import", "primary")}${button("copy", "Copy text")}${button("draft", "Download draft")}<div class="grow"></div></div>`;
  }
  async function loadDraft(target: "patch" | "project") {
    for (const control of dialog.querySelectorAll("textarea, .fileActions button"))
      control.disabled = true;
    try {
      const text = await example(target);
      if (!dialog.open || $(".fileContent") !== container) return;
      kind = draftKind = target;
      draft = text;
      render();
    } catch (error) {
      if (dialog.open && $(".fileContent") === container) render();
      throw error;
    }
  }
  function review(doc: any, presetName?: any, preferDocKind = false) {
    const kinds = available(doc);
    if (patchOnly && !kinds.includes("patch"))
      throw Error(
        "Choose a patch or a project containing a patch. Use Files to load a " + doc.kind + "."
      );
    function stage(target: any) {
      const slot = slotForKind(target);
      const fxDest = fxForKind(target);
      const d = partOf(doc, target, slot ?? 0);
      const pending = prepare(
        g,
        d,
        alternate,
        bank,
        target === "patch" ? padIndex : null,
        slot,
        fxDest
      );
      const next = pending.g;
      const where = loadTarget(g, target, pending.padIndex, bank, slot ?? 0, fxDest);
      const extra = [];
      const sliceNotice = patchOnly ? "" : projectSliceNotice(doc, target);
      if (sliceNotice) extra.push(sliceNotice);
      if (["notes", "drums"].includes(target)) {
        if (d.meter && d.meter.join("/") !== g.meter.join("/"))
          extra.push(
            "The file uses " +
              d.meter.join("/") +
              ". This row will play in " +
              g.meter.join("/") +
              "."
          );
        if (g.bars !== next.bars) extra.push("The sequence will extend to " + next.bars + " bars.");
      }
      if (
        target === "project" &&
        !next.clip &&
        !next.generator?.gate &&
        !next.generator?.event &&
        !next.generators?.some((v: any) => v?.gate || v?.event)
      )
        extra.push("The generator has no gate source. Switch to Clip to hear the notes.");
      const source = doc.kind === target ? "" : "From " + doc.name + " · ";
      const metricGraph =
        target === "fx" ? (d.fx as Session) : stageMetricTarget(next, pending.padIndex, slot);
      return {
        ...where,
        kind: labels[target],
        name: presetName && presetName !== d.name ? presetName + " / " + d.name : d.name,
        meta: source + metric(metricGraph, target),
        description: [where.description, ...extra].join(" "),
        apply: () => commit(pending, target),
      };
    }
    const target = resolveReviewTarget(doc.kind, kind, kinds, Boolean(patchOnly), preferDocKind);
    confirmLoad(
      stage(target),
      patchOnly ? [] : kinds.map((k) => ({ label: labels[k], stage: () => stage(k) }))
    );
  }
  function updateWarning() {
    if (!$("#fileName")) return;
    const exists = items.some((d) => d.kind === kind && d.name === $("#fileName").value.trim());
    $(".fileWarn").textContent = exists
      ? "This will replace the saved " + labels[kind].toLowerCase() + " with this name."
      : "Local saves stay in this browser. Download a file to share it.";
    $("[data-f=store]").textContent = exists ? "Replace in browser" : "Save in browser";
  }
  let disposeBrowser: SoundBrowserHandle<Sound> | undefined;
  function browserOptions() {
    return {
      items: entries,
      scope: "files/" + kind,
      title: kind === "patch" ? "patches" : labels[kind].toLowerCase(),
      initial: pad ? "Pad presets" : "All",
      onPick: (item: Sound) => (item as DeskEntry).pick(),
      onToggleStar: (item: Sound, starred: boolean) =>
        syncCloudStar(item, starred, (msg) => report(msg, true)),
    };
  }
  function syncCloudUiInPlace() {
    if (mode === "open" && disposeBrowser) {
      buildEntries();
      disposeBrowser.update(browserOptions());
      return;
    }
    if (mode === "save") {
      const ownedHost = $(".cloudOwnedHost");
      if (ownedHost) {
        ownedHost.innerHTML = renderOwnedItemsHtml(ownedCloudItems);
        void populateCloudCategorySelect(
          $("#cloudCategory") as HTMLSelectElement | null,
          kind as ShareDocumentKind
        );
        void populateCloudTagPicker($("#cloudTagsHost") as HTMLElement | null);
        return;
      }
      const host = $(".cloudSaveHost");
      if (host) {
        host.innerHTML = renderCloudSaveSection(kind, ownedCloudItems);
        void populateCloudCategorySelect(
          $("#cloudCategory") as HTMLSelectElement | null,
          kind as ShareDocumentKind
        );
        void populateCloudTagPicker($("#cloudTagsHost") as HTMLElement | null);
      }
    }
  }
  async function refreshCloudForCurrentKind() {
    const requestedKind = kind as ShareDocumentKind;
    try {
      const fetched = await fetchCloudEntriesForKind(
        requestedKind,
        (loadedDoc, title) => review(loadedDoc, title),
        (msg) => report(msg, true)
      );
      if (!dialog.open || $(".fileContent") !== container || kind !== requestedKind) return;
      cloudEntries = fetched.entries;
      ownedCloudItems = fetched.owned;
      cloudLoadedKind = requestedKind;
      syncCloudUiInPlace();
    } catch {
      cloudLoadedKind = requestedKind;
    }
  }
  function renderHeaderHtml(): string {
    if (patchOnly) return "";
    const tabs = Object.entries(chapters)
      .map(([key, title]) => tab(key, title, key === mode))
      .join("");
    const kindsHtml = Object.keys(labels)
      .map((k) => tab("type:" + k, labels[k], kind === k))
      .join("");
    return `<div class="fileTabs">${tabs}</div><div class="fileKinds">${kindsHtml}</div>`;
  }
  function renderModeBodyHtml(): string {
    if (mode === "open") return shelf();
    if (mode === "save") return savePanel();
    return textPanel();
  }
  function ensureCloudLoaded(): void {
    if (cloudLoadedKind === kind) return;
    cloudEntries = [];
    ownedCloudItems = [];
    cloudLoadedKind = kind;
    void refreshCloudForCurrentKind();
  }
  function render() {
    disposeBrowser?.();
    disposeBrowser = undefined;
    stopPreview();
    ensureCloudLoaded();
    const where = loadTarget(g, kind, padIndex, bank, targetInst, fxForKind(kind));
    const backBtn = patchOnly && mode === "text" ? button("back", "Back to patches") : "";
    $(".fileContent").innerHTML = `${renderHeaderHtml()}
    ${renderDestinationBar(g, kind, mode, where, pad, targetInst, targetFx)}
    ${backBtn}${renderModeBodyHtml()}
    <input type="file" hidden accept=".txt,.json,.vf,.voltaflora,text/plain,application/json" id="vfImport">
    <div role="status" class="fileStatus"></div>`;
    if (mode === "open") disposeBrowser = browser($(".fileLibrary"), browserOptions());
    updateWarning();
  }
  async function openFile(f: any) {
    if (!f) return;
    if (f.size > 64000000) throw Error("Choose a file smaller than 64 MB.");
    const value = await f.text();
    if (!dialog.open || $(".fileContent") !== container) return;
    try {
      if (value.trimStart().startsWith("{") && parseJSON(value)?.voltafloraLibrary !== undefined) {
        if (patchOnly) throw Error("Restore the library from Files.");
        const pending = reviewBackup(localStorage, g, value);
        return confirmLoad({
          kind: "Library",
          name: f.name,
          destination: "This browser",
          action: "Merge library",
          meta: pending.files + " new saves · " + pending.favorites + " new favorites",
          description:
            "Keeps your current project and existing saves. Working copies become named projects. Conflicting names get a numbered suffix.",
          apply() {
            pending.apply();
            items = saved(storageKey);
            mode = "open";
            render();
            report("Library restored.");
          },
        });
      }
      review(readDocument(value), undefined, true);
    } catch (e: any) {
      mode = "text";
      draft = value;
      draftKind = kind;
      render();
      throw e;
    }
  }
  function applySavedName(savedName: string): void {
    if (kind === "kit") g.kit.kitName = savedName;
    else if (kind === "fx") {
      if (targetFx.kind === "kitBus" && g.kit?.bus) g.kit.bus.name = savedName;
    } else if (kind === "patch" && !pad) {
      const inst = instrumentAt(g, targetInst);
      inst.name = inst.label = savedName;
    } else if (kind === "notes") {
      instrumentAt(g, targetInst).notesName = savedName;
    } else {
      source()[nameKey(kind)] = savedName;
    }
  }
  function saveToBrowserStorage() {
    const d = doc();
    prepare(
      g,
      d,
      alternate,
      bank,
      kind === "patch" ? padIndex : null,
      slotForKind(kind),
      fxForKind(kind)
    );
    localStorage.setItem(storageKey, JSON.stringify(put(saved(storageKey), d)));
    applySavedName(d.name);
    dialog.close();
    renamed(labels[kind] + " saved");
  }
  async function copyDraftToClipboard(): Promise<void> {
    try {
      await navigator.clipboard.writeText(draft);
      report("Copied.");
    } catch {
      $("textarea").select();
      report("Text selected. Press Ctrl+C or ⌘C to copy.");
    }
  }
  function downloadCurrentText(): void {
    const n = chosenName();
    const txt =
      kind === "patch" && !pad
        ? describe(source() as Session, "patch", n)
        : describe(g, kind, n, alternate, bank, targetInst, fxForKind(kind));
    exportText(txt, n, kind);
  }
  function exportDraftText(): void {
    const d = readDocument(draft);
    prepare(
      g,
      d,
      alternate,
      bank,
      d.kind === "patch" ? padIndex : null,
      slotForKind(d.kind),
      fxForKind(d.kind)
    );
    exportText(draft, d.name, d.kind);
  }
  function downloadJsonDoc(): void {
    download(
      JSON.stringify(doc(), null, 2),
      filename(chosenName()) + "." + kind + ".json",
      "application/json"
    );
  }
  function downloadBackup(): void {
    download(
      backup(localStorage, documentOf(g, "project", undefined, alternate, bank)),
      "Voltaflora-library.json",
      "application/json"
    );
  }
  async function run(key: string) {
    const parts = key.split(":");
    const [cmd, arg] = parts;
    const cloudCtx = {
      dialog,
      buildDoc: doc,
      chosenName,
      ownedItems: ownedCloudItems,
      report,
      refreshCloud: refreshCloudForCurrentKind,
    };
    if (await runCloudDeskCommand(cmd, parts.slice(1), cloudCtx)) return;
    if (cmd === "type") {
      kind = arg;
      return render();
    }
    if (Object.hasOwn(chapters, cmd)) {
      mode = cmd;
      return render();
    }
    switch (cmd) {
      case "import":
        return $("#vfImport").click();
      case "paste":
        mode = "text";
        draftKind = kind;
        draft = "";
        render();
        $("textarea").focus();
        return;
      case "reset":
        draft = textSource();
        render();
        return;
      case "sample":
      case "song":
        return loadDraft(cmd === "sample" ? "patch" : "project");
      case "copy":
        return copyDraftToClipboard();
      case "draft":
        return exportDraftText();
      case "review":
        return review(readDocument(draft), undefined, true);
      case "back":
        mode = "open";
        return render();
      case "store":
        return saveToBrowserStorage();
      case "link":
        return copyLink();
      case "txt":
        return downloadCurrentText();
      case "json":
        return downloadJsonDoc();
      case "backup":
        return downloadBackup();
      case "wav":
        dialog.close();
        return wav();
    }
  }
  modal(patchOnly ? "Load patch" : "Voltaflora files", '<div class="fileContent"></div>');
  const container = $(".fileContent");
  dialog.classList.add("fileDesk");
  const fail = (e: any) =>
    report(
      e.name === "QuotaExceededError"
        ? "Browser storage is full. Download a file instead."
        : e.message,
      true
    );
  try {
    items = saved(storageKey);
    render();
  } catch (e: any) {
    mode = "text";
    render();
    fail(e);
  }
  dialog.onclick = (e: any) => {
    const target = e.target.closest("[data-f]");
    if (!target) return;
    e.stopPropagation();
    run(target.dataset.f).catch(fail);
  };
  dialog.oninput = (e: any) => {
    if (e.target.matches("textarea")) {
      draft = e.target.value;
      report("");
    }
    if (e.target.id === "fileName") updateWarning();
  };
  dialog.onchange = (e: any) => {
    if (e.target.id === "fileInstSlot") {
      targetInst = +e.target.value;
      draftKind = null;
      render();
      return;
    }
    if (e.target.id === "fileFxTarget") {
      targetFx = parseEffectTarget(e.target.value);
      draftKind = null;
      render();
      return;
    }
    if (e.target.id === "vfImport") {
      e.stopPropagation();
      openFile(e.target.files[0]).catch(fail);
      e.target.value = "";
    }
  };
  dialog.ondragover = (e: any) => {
    e.preventDefault();
    dialog.classList.add("fileDrag");
  };
  dialog.ondragleave = () => dialog.classList.remove("fileDrag");
  dialog.ondrop = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    dialog.classList.remove("fileDrag");
    openFile(e.dataTransfer.files[0]).catch(fail);
  };
  dialog.onclose = () => {
    dialog.classList.remove("fileDesk", "fileDrag");
    dialog.ondragover =
      dialog.ondragleave =
      dialog.ondrop =
      dialog.oninput =
      dialog.onchange =
      dialog.onclick =
        null;
  };
}
