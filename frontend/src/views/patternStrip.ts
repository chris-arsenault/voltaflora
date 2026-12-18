import type { Session } from "../engine/model";
import { help } from "../components/hints";
import { count } from "../sequencing/rhythm";
import { clamp } from "../engine/values";
import { assignPattern, numberAt, slots, resizeSong } from "../sequencing/patterns";
import { drumNumber, assignDrum } from "../sequencing/drumPatterns";

// Clearing a slot only removes its reference. Pattern banks are reusable.
function shorten(g: any, bars: any, removed?: any) {
  if (g.loop) {
    const [a, b] = g.loop.map((x: any) =>
      Math.min(bars, x - (removed != null && x > removed ? 1 : 0))
    );
    if (a >= b || (!a && b === bars)) delete g.loop;
    else g.loop = [a, b];
  }
  resizeSong(g, bars);
}
export function placePattern(g: Session, i: any, n: any, beat: any) {
  if (!n && i >= g.bars) return;
  const clip = g.clip;
  if (i >= g.bars) {
    // A new column has a rest on the other row. Repeat is the explicit
    // operation that copies both rows.
    const start = g.bars;
    for (let j = start; j <= i; j++) {
      assignDrum(g, j, 0);
      assignPattern(g, j, 0);
    }
  }
  if (beat) assignDrum(g, i, n);
  else assignPattern(g, i, n);
  if (beat || !n) g.clip = clip;
  if (!n && i === g.bars - 1) {
    let end = g.bars;
    while (end > 1 && !numberAt(g, end - 1) && !drumNumber(g, end - 1)) end--;
    shorten(g, end);
  }
}
export function removeBar(g: Session, i: number) {
  if (g.bars <= 1 || i < 0 || i >= g.bars) return;
  // Materialize implicit sequences before shifting either row.
  const clip = g.clip;
  assignPattern(g, i, numberAt(g, i));
  assignDrum(g, i, drumNumber(g, i));
  g.clip = clip;
  g.patterns.order.splice(i, 1);
  g.drumPatterns.order.splice(i, 1);
  shorten(g, g.bars - 1, i);
}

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
export function patternStrip(g: Session, page: any, notePage = page) {
  const { bar, follow } = sequence,
    focus = sequence.focus && page !== "Automation",
    drums = page === "Drums";
  const p = drums ? drumNumber(g, bar) : numberAt(g, bar);
  const full = !drums && !focus,
    editor = "roll";
  const track = drums ? "drum" : "instrument",
    where = "Bar " + (bar + 1);
  const copy = p ? "Duplicate" : "New pattern";
  const view = full ? "Single bar" : "Full " + editor;
  const row = (name: string, isDrum: any) =>
    '<div class="patternCells ' +
    (isDrum ? "drums" : "") +
    '">' +
    indices
      .map((i) => {
        const n = i >= g.bars ? 0 : isDrum ? drumNumber(g, i) : numberAt(g, i);
        const title =
          name +
          " · bar " +
          (i + 1) +
          (i >= g.bars ? " · extend" : n ? " · pattern " + n : " · rest");
        const active = drums === isDrum && (drums || focus);
        const current = bar === i && active;
        return (
          '<button class="patternCell ' +
          (i >= g.bars ? "unused" : !n ? "rest" : p === n && active ? "linked" : "") +
          '" data-bar="' +
          i +
          '" data-drums="' +
          Number(isDrum) +
          '" title="' +
          title +
          ' · Shift-click to clear" aria-label="' +
          title +
          '" aria-pressed="' +
          current +
          '"><b>' +
          (i < g.bars ? n : "·") +
          "</b>" +
          (current
            ? '<i title="Next pattern" data-dir="1">▴</i><i title="Previous pattern" data-dir="-1">▾</i>'
            : "") +
          "</button>"
        );
      })
      .join("") +
    "</div>";
  const choices = [0, ...indices.map((i) => i + 1)]
    .map(
      (n) =>
        '<option value="' +
        n +
        '" ' +
        (n === p ? "selected" : "") +
        ">" +
        (n ? "Pattern " + n : "0 · Rest") +
        "</option>"
    )
    .join("");
  return `<div class="prPatterns">
   <div class="seqLabel"><span>Patterns</span><button data-seq="notes" aria-label="Open instrument pattern" aria-pressed="${!drums && page !== "Automation"}">Instrument</button><button data-seq="drums" aria-label="Open drum pattern" aria-pressed="${drums}">Drums</button><small>Loop</small></div>
   <div class="patternWindow"><div class="sequence">
     <div class="seqNumbers">${indices.map((i) => (i < g.bars && g.bars > 1 ? `<button data-remove="${i}" title="Remove bar ${i + 1} from both rows" aria-label="Remove bar ${i + 1} from both rows">${i + 1}</button>` : "<span>" + (i + 1) + "</span>")).join("")}</div>
     ${row("Instrument", false)}${row("Drums", true)}
     <div class="patternLoop" title="Drag ends to set the loop. Double-click to reset."><div style="${loopStyle(playbackSequence(g).loop || [0, g.bars])}"><i data-handle="left"></i><i data-handle="right"></i></div></div>
     <div class="patternNeedle" hidden></div>
   </div>
   </div><div class="seqTools">
    <div class="seqPick"><small>${where}</small><select aria-label="Pattern for bar ${bar + 1}" title="Assign ${track} pattern to bar ${bar + 1}">${choices}</select><button data-seq="clear" ${help({ title: "Clear pattern", body: "Leave a rest in this cell. The pattern stays available for reuse.", gestures: [["Shift-click", "Clear any cell"]] })} aria-label="Clear selected pattern" ${p ? "" : "disabled"}>${glyph("clear")}</button></div>
    <button aria-label="${copy}" data-seq="unique" ${help({ title: copy + " · " + where, body: p ? "Give this " + track + " pattern a new number in this bar. Edits to the copy leave other bars unchanged." : "Start a blank " + track + " pattern here." })}>${glyph("copy")}${copy}</button>
    <button data-seq="loop" aria-pressed="${sequence.isolate}" ${help({ title: sequence.isolate ? "Restore sequence loop" : "Loop one bar", body: sequence.isolate ? "Bar " + (bar + 1) + " repeats both rows. Select another bar to move the loop, or turn this off to restore your previous range." : "Repeat the selected bar of instrument and drums together. In full view, loop the bar at the playhead." })}>${glyph("loop")}Loop bar</button>
    <button aria-label="${view}" data-seq="all" ${help({ title: view, body: full ? "Focus the " + editor + " on bar " + (bar + 1) + "." : "Show every instrument bar together in the piano roll. The playback loop stays the same." })}>${glyph(full ? "bar" : "full")}${view}</button>
    <button data-seq="follow" aria-pressed="${follow}" ${help({ title: "Follow playback", body: "In single-bar view, open each bar as it plays. Turn off to keep editing the same bar." })}>${glyph("follow")}Follow</button>
   </div>
 </div>`;
}

export function bindSequence(api: any, state: any, busy: any) {
  const { g, root, writeNotes, seek, mode } = api,
    { refresh, setCursor, choose } = state;
  const drums = state.page === "Drums",
    focused = () => drums || (state.page !== "Automation" && sequence.focus);
  const strip = root.querySelector(".prPatterns"),
    cells = strip.querySelectorAll("[data-bar]");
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
  function select(i: any, beat = drums) {
    if (i >= g.bars) return assign(i, (beat ? drumNumber : numberAt)(g, sequence.bar) || 1, beat);
    state.openTrack(beat);
    focus(i);
    refresh();
  }
  function assign(i: any, n: any, beat = drums) {
    writeNotes(() => {
      placePattern(g, i, n, beat);
      i = Math.min(i, g.bars - 1);
      state.openTrack(beat);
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
    const n = (drums ? drumNumber : numberAt)(g, sequence.bar);
    assign(sequence.bar, (n + dir + slots + 1) % (slots + 1));
  }
  strip.onclick = (e: any) => {
    const remove = e.target.closest("[data-remove]");
    if (remove)
      return writeNotes(() => {
        const i = +remove.dataset.remove;
        removeBar(g, i);
        focus(Math.min(i, g.bars - 1));
      });
    const cell = e.target.closest("[data-bar]");
    if (cell) {
      if (e.shiftKey) return assign(+cell.dataset.bar, 0, !!+cell.dataset.drums);
      const dir = +e.target.dataset.dir;
      if (dir) return change(dir);
      return select(+cell.dataset.bar, !!+cell.dataset.drums);
    }
    switch (e.target.closest("[data-seq]")?.dataset.seq) {
      case "clear":
        assign(sequence.bar, 0);
        break;
      case "notes":
        select(sequence.bar, false);
        break;
      case "drums":
        select(sequence.bar, true);
        break;
      case "all":
        if (!drums && !sequence.focus) return select(sequence.bar, false);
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
        for (const n of [0, slots])
          if (previous >= 0) cells[n + previous]?.classList.remove("playing");
        previous = playing ? i : -1;
        for (const n of [0, slots])
          if (previous >= 0) cells[n + previous]?.classList.add("playing");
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
