import type { Session } from "../engine/model";
import { help } from "../components/hints";
import { count } from "../sequencing/rhythm";
import { clamp } from "../engine/values";
import { numberAt, slots } from "../sequencing/patterns";
import { drumNumber } from "../sequencing/drumPatterns";
import {
  instrumentAt,
  instrumentCount,
  instrumentTracks,
  MAX_INSTRUMENTS,
} from "../library/multiInstrument";
import { safe } from "./studio";
import { placePattern, removeBar } from "./patternActions";

export { placePattern, removeBar };

const ROW_PALETTES = [
  "--ink:#99ebbe;--tile:#273a33;--edge:#3d554a",
  "--ink:#86ccff;--tile:#233341;--edge:#395268",
  "--ink:#d6a7ff;--tile:#312840;--edge:#4c3c63",
  "--ink:#ffd089;--tile:#3d3324;--edge:#5c4b34",
];

const defaultSequence = () => ({
  bar: 0,
  focus: !!globalThis.matchMedia?.("(max-width:740px)").matches,
  follow: true,
  isolate: false,
});
export const sequence = defaultSequence();
export function resetSequence() {
  Object.assign(sequence, defaultSequence());
}
// Audition is a transport override. Keep the authored loop in the project,
// including its undo history, autosave, and offline exports.
export function playbackSequence(g: Session) {
  if (!sequence.isolate) return g;
  const bar = clamp(sequence.bar, 0, g.bars - 1);
  return { ...g, loop: [bar, bar + 1] };
}
export function rollRange(g: Session) {
  sequence.bar = clamp(sequence.bar, 0, g.bars - 1);
  const len = count(g);
  return sequence.focus ? [sequence.bar * len, (sequence.bar + 1) * len] : [0, len * g.bars];
}
const indices = Array.from({ length: slots }, (_, i) => i);
const loopStyle = ([a, b]: any) =>
  "left:" + (a * 100) / slots + "%;width:" + ((b - a) * 100) / slots + "%";
const glyphs: Record<string, any> = {
  copy: "M8 8h13v13H8zM16 5V3H3v13h2",
  loop: "M16 2l4 4-4 4M20 6H7a4 4 0 0 0-4 4v2m5 10-4-4 4-4M4 18h13a4 4 0 0 0 4-4v-2",
  full: "M3 5h18v14H3zM9 5v14m6-14v14",
  bar: "M3 5h18v14H3zM9 5v14m6-14v14M12 8v8",
  follow: "M3 12h13m-5-5 5 5-5 5M20 4v16",
  clear: "M6 6l12 12M18 6L6 18",
};
const glyph = (key: string) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24"><path d="${glyphs[key]}"/></svg>`;

function patternCellState(inRange: boolean, n: number, linked: boolean): string {
  if (!inRange) return "unused";
  if (!n) return "rest";
  return linked ? "linked" : "";
}

function renderPatternCell(
  g: Session,
  rowTrack: Session | null,
  name: string,
  rowIdx: number,
  isRowActive: boolean,
  selectedPattern: number,
  i: number
): string {
  const isDrum = rowTrack === null,
    inRange = i < g.bars;
  const n = !inRange ? 0 : isDrum ? drumNumber(g, i) : numberAt(rowTrack, i);
  const suffix = !inRange ? " · extend" : n ? " · pattern " + n : " · rest";
  const title = safe(name) + " · bar " + (i + 1) + suffix;
  const current = sequence.bar === i && isRowActive;
  const state = patternCellState(inRange, n, selectedPattern === n && isRowActive);
  const arrows = current
    ? '<i title="Next pattern" data-dir="1">▴</i><i title="Previous pattern" data-dir="-1">▾</i>'
    : "";
  return `<button class="patternCell ${state}" data-bar="${i}" data-drums="${Number(isDrum)}" data-inst="${rowIdx}" title="${title} · Shift-click to clear" aria-label="${title}" aria-pressed="${current}"><b>${inRange ? n : "·"}</b>${arrows}</button>`;
}

function renderPatternRow(
  g: Session,
  rowTrack: Session | null,
  name: string,
  rowIdx: number,
  isRowActive: boolean,
  selectedPattern: number
): string {
  const isDrum = rowTrack === null;
  const palette = isDrum ? "" : ` style="${ROW_PALETTES[rowIdx] ?? ROW_PALETTES[0]}"`;
  const cellsHtml = indices
    .map((i) => renderPatternCell(g, rowTrack, name, rowIdx, isRowActive, selectedPattern, i))
    .join("");
  return `<div class="patternCells ${isDrum ? "drums" : ""}"${palette}>${cellsHtml}</div>`;
}

function renderRowLabel(tr: Session, idx: number, multi: boolean, selected: boolean): string {
  const label = multi ? "Inst " + (idx + 1) : "Instrument";
  const palette = ROW_PALETTES[idx] ?? ROW_PALETTES[0];
  const muteBtns =
    `<button type="button" class="seqFlag ${tr.muted ? "active" : ""}" data-do="muteInst:${idx}" title="Mute ${safe(tr.name)}" aria-label="Mute ${safe(tr.name)}" aria-pressed="${Boolean(tr.muted)}">M</button>` +
    `<button type="button" class="seqFlag ${tr.solo ? "active" : ""}" data-do="soloInst:${idx}" title="Solo ${safe(tr.name)}" aria-label="Solo ${safe(tr.name)}" aria-pressed="${Boolean(tr.solo)}">S</button>`;
  return `<div class="seqRowHead" style="${palette}"><button data-seq="notes" data-inst="${idx}" title="${safe(tr.name)}" aria-label="Open ${safe(label)} pattern" aria-pressed="${selected}">${label}</button>${muteBtns}</div>`;
}

export function patternStrip(g: Session, page: any, _notePage = page, activeInst = 0) {
  const tracks = instrumentTracks(g);
  const count = tracks.length;
  const multi = count > 1;
  const clampedInst = Math.max(0, Math.min(activeInst, count - 1));
  const curTrack = tracks[clampedInst];
  const { bar, follow } = sequence,
    focus = sequence.focus && page !== "Automation",
    drums = page === "Drums";
  const p = drums ? drumNumber(g, bar) : numberAt(curTrack, bar);
  const full = !drums && !focus,
    editor = "roll";
  const trackKind = drums ? "drum" : "instrument",
    where = "Bar " + (bar + 1);
  const copy = p ? "Duplicate" : "New pattern";
  const view = full ? "Single bar" : "Full " + editor;
  const addBtn =
    count < MAX_INSTRUMENTS
      ? `<button type="button" class="seqAddInst" data-do="addInst" title="Add instrument (${count}/${MAX_INSTRUMENTS})" aria-label="Add instrument">+</button>`
      : "";
  const instLabels = tracks
    .map((tr, idx) =>
      renderRowLabel(tr, idx, multi, !drums && page !== "Automation" && idx === clampedInst)
    )
    .join("");
  const instRows = tracks
    .map((tr, idx) =>
      renderPatternRow(
        g,
        tr,
        multi ? "Inst " + (idx + 1) : "Instrument",
        idx,
        !drums && focus && idx === clampedInst,
        p
      )
    )
    .join("");
  const drumRow = renderPatternRow(g, null, "Drums", -1, drums, p);
  const choices = [0, ...indices.map((i) => i + 1)]
    .map(
      (n) =>
        `<option value="${n}" ${n === p ? "selected" : ""}>${n ? "Pattern " + n : "0 · Rest"}</option>`
    )
    .join("");
  return `<div class="prPatterns ${multi ? "multiRows" : ""}" style="--seq-rows:${count + 1}">
   <div class="seqLabel"><span class="seqHeader">Patterns${addBtn}</span>${instLabels}<button data-seq="drums" aria-label="Open drum pattern" aria-pressed="${drums}">Drums</button><small>Loop</small></div>
   <div class="patternWindow"><div class="sequence">
     <div class="seqNumbers">${indices.map((i) => (i < g.bars && g.bars > 1 ? `<button data-remove="${i}" title="Remove bar ${i + 1} from all rows" aria-label="Remove bar ${i + 1} from all rows">${i + 1}</button>` : "<span>" + (i + 1) + "</span>")).join("")}</div>
     ${instRows}${drumRow}
     <div class="patternLoop" title="Drag ends to set the loop. Double-click to reset."><div style="${loopStyle(playbackSequence(g).loop || [0, g.bars])}"><i data-handle="left"></i><i data-handle="right"></i></div></div>
     <div class="patternNeedle" hidden></div>
   </div>
   </div><div class="seqTools">
    <div class="seqPick"><small>${where}</small><select aria-label="Pattern for bar ${bar + 1}" title="Assign ${trackKind} pattern to bar ${bar + 1}">${choices}</select><button data-seq="clear" ${help({ title: "Clear pattern", body: "Leave a rest in this cell. The pattern stays available for reuse.", gestures: [["Shift-click", "Clear any cell"]] })} aria-label="Clear selected pattern" ${p ? "" : "disabled"}>${glyph("clear")}</button></div>
    <button aria-label="${copy}" data-seq="unique" ${help({ title: copy + " · " + where, body: p ? "Give this " + trackKind + " pattern a new number in this bar. Edits to the copy leave other bars unchanged." : "Start a blank " + trackKind + " pattern here." })}>${glyph("copy")}${copy}</button>
    <button data-seq="loop" aria-pressed="${sequence.isolate}" ${help({ title: sequence.isolate ? "Restore sequence loop" : "Loop one bar", body: sequence.isolate ? "Bar " + (bar + 1) + " repeats all rows. Select another bar to move the loop, or turn this off to restore your previous range." : "Repeat the selected bar of instruments and drums together. In full view, loop the bar at the playhead." })}>${glyph("loop")}Loop bar</button>
    <button aria-label="${view}" data-seq="all" ${help({ title: view, body: full ? "Focus the " + editor + " on bar " + (bar + 1) + "." : "Show every instrument bar together in the piano roll. The playback loop stays the same." })}>${glyph(full ? "bar" : "full")}${view}</button>
    <button data-seq="follow" aria-pressed="${follow}" ${help({ title: "Follow playback", body: "In single-bar view, open each bar as it plays. Turn off to keep editing the same bar." })}>${glyph("follow")}Follow</button>
   </div>
 </div>`;
}

export function bindSequence(api: any, state: any, busy: any) {
  const { g, root, writeNotes, seek, mode } = api,
    { refresh, setCursor, choose } = state;
  const activeInst = () => Math.max(0, Math.min(api.activeInstrument ?? 0, instrumentCount(g) - 1));
  const currentRowTarget = (): boolean | number => (state.page === "Drums" ? true : activeInst());
  const rowNumberAt = (target: boolean | number, barIdx: number): number =>
    target === true ? drumNumber(g, barIdx) : numberAt(instrumentAt(g, Number(target)), barIdx);
  const drums = state.page === "Drums",
    focused = () => drums || (state.page !== "Automation" && sequence.focus);
  const strip = root.querySelector(".prPatterns"),
    cells = strip.querySelectorAll("[data-bar]");
  const totalRows = instrumentCount(g) + 1;
  const track = strip.querySelector(".patternLoop"),
    region = track.firstElementChild;
  const needle = strip.querySelector(".patternNeedle");
  const windowEl = strip.querySelector(".patternWindow");
  const activeBar = strip.querySelector('[data-bar="' + sequence.bar + '"]');
  if (activeBar && windowEl.scrollWidth > windowEl.clientWidth)
    windowEl.scrollLeft =
      activeBar.offsetLeft - windowEl.clientWidth / 2 + activeBar.offsetWidth / 2;
  let previous = -1,
    drag: any;
  const focus = (i: number, jump = true) => {
    sequence.bar = i;
    sequence.focus = true;
    setCursor(i * count(g));
    choose([]);
    if (jump && sequence.isolate) api.syncLoop();
    else if (jump && !mode && (!api.isPlaying() || sequence.follow)) seek(i / g.bars);
  };
  function switchRow(target: boolean | number) {
    const isDrum = target === true;
    if (!isDrum && api.setActiveInstrument) api.setActiveInstrument(Number(target));
    state.openTrack(isDrum);
  }
  function select(i: any, target: boolean | number = currentRowTarget()) {
    if (i >= g.bars) return assign(i, rowNumberAt(target, sequence.bar) || 1, target);
    switchRow(target);
    focus(i);
    refresh();
  }
  function assign(i: any, n: any, target: boolean | number = currentRowTarget()) {
    writeNotes(() => {
      placePattern(g, i, n, target);
      i = Math.min(i, g.bars - 1);
      switchRow(target);
      focus(i);
    });
  }
  function toggleLoop() {
    if (!sequence.isolate && !focused() && !mode) {
      sequence.bar = clamp(Math.floor(api.playPosition() * g.bars), 0, g.bars - 1);
    }
    sequence.isolate = !sequence.isolate;
    api.syncLoop();
    refresh();
  }
  function change(dir: any) {
    const n = rowNumberAt(currentRowTarget(), sequence.bar);
    assign(sequence.bar, (n + dir + slots + 1) % (slots + 1));
  }
  strip.onclick = (e: any) => {
    if (e.target.closest("[data-do]")) return;
    const remove = e.target.closest("[data-remove]");
    if (remove)
      return writeNotes(() => {
        const i = +remove.dataset.remove;
        removeBar(g, i);
        focus(Math.min(i, g.bars - 1));
      });
    const cell = e.target.closest("[data-bar]");
    if (cell) {
      const target: boolean | number = +cell.dataset.drums ? true : +cell.dataset.inst;
      if (e.shiftKey) return assign(+cell.dataset.bar, 0, target);
      const dir = +e.target.dataset.dir;
      if (dir) return change(dir);
      return select(+cell.dataset.bar, target);
    }
    const seqBtn = e.target.closest("[data-seq]");
    switch (seqBtn?.dataset.seq) {
      case "clear":
        assign(sequence.bar, 0);
        break;
      case "notes":
        select(sequence.bar, +(seqBtn.dataset.inst ?? activeInst()));
        break;
      case "drums":
        select(sequence.bar, true);
        break;
      case "all":
        if (!drums && !sequence.focus) return select(sequence.bar, activeInst());
        state.openTrack(false);
        sequence.focus = false;
        refresh();
        break;
      case "follow":
        sequence.follow = !sequence.follow;
        refresh();
        break;
      case "loop":
        toggleLoop();
        break;
      case "unique":
        assign(sequence.bar, "unique");
        break;
    }
  };
  strip.onchange = (e: any) => assign(sequence.bar, +e.target.value);
  function markPlayingColumn(col: number, add: boolean) {
    if (col < 0) return;
    for (let r = 0; r < totalRows; r++) cells[r * slots + col]?.classList.toggle("playing", add);
  }
  function setLoop([a, b]: any) {
    sequence.isolate = false;
    writeNotes(() => {
      if (!a && b === g.bars) delete g.loop;
      else g.loop = [a, b];
      if (focused() && (sequence.bar < a || sequence.bar >= b)) focus(a, false);
    });
  }
  track.ondblclick = () => setLoop([0, g.bars]);
  track.onpointerdown = (e: any) => {
    if (e.button || drag) return;
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    const x = e.clientX,
      step = track.getBoundingClientRect().width / slots;
    const [a, b] = playbackSequence(g).loop || [0, g.bars];
    drag = { x, step, a, b, handle: e.target.dataset.handle, next: [a, b] };
  };
  track.onpointermove = (e: any) => {
    if (!drag) return;
    const { a, b, x, step, handle } = drag,
      delta = Math.round((e.clientX - x) / step);
    const move = clamp(delta, -a, g.bars - b);
    drag.next =
      handle === "left"
        ? [clamp(a + delta, 0, b - 1), b]
        : handle === "right"
          ? [a, clamp(b + delta, a + 1, g.bars)]
          : [a + move, b + move];
    region.style.cssText = loopStyle(drag.next);
    region.title = "Loop bars " + (drag.next[0] + 1) + "–" + drag.next[1];
  };
  track.onpointerup = track.onpointercancel = (e: any) => {
    if (!drag) return;
    const { a, b, next } = drag;
    drag = null;
    if (e.type === "pointercancel") region.style.cssText = loopStyle([a, b]);
    else if (next[0] !== a || next[1] !== b) setLoop(next);
  };
  return {
    rewind() {
      if (focused() && sequence.follow) {
        focus(playbackSequence(g).loop?.[0] ?? 0, false);
        refresh();
      }
    },
    key(e: any) {
      if (e.metaKey || e.ctrlKey || e.altKey || !focused() || busy()) return false;
      if (/^\d$/.test(e.key)) {
        assign(sequence.bar, +e.key);
        return true;
      }
      if (!state.sel.length && ["Backspace", "Delete"].includes(e.key)) {
        if (!e.repeat) assign(sequence.bar, 0);
        return true;
      }
      if (!state.sel.length && e.key.startsWith("Arrow")) {
        if (/Up|Down/.test(e.key)) change(e.key === "ArrowUp" ? 1 : -1);
        else select(clamp(sequence.bar + (e.key === "ArrowLeft" ? -1 : 1), 0, g.bars - 1));
        return true;
      }
      return false;
    },
    frame(t: number, playing: boolean) {
      const i = Math.floor(t);
      needle.hidden = !playing;
      needle.style.left = (100 * t) / slots + "%";
      if (previous !== (playing ? i : -1)) {
        markPlayingColumn(previous, false);
        previous = playing ? i : -1;
        markPlayingColumn(previous, true);
      }
      if (
        playing &&
        !sequence.isolate &&
        focused() &&
        sequence.follow &&
        i !== sequence.bar &&
        i < g.bars &&
        !drag &&
        !busy()
      ) {
        focus(i, false);
        refresh();
        return true;
      }
    },
  };
}
