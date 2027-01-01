import type { Session } from "../engine/model";
import { editNotes, resizeSong } from "../sequencing/patterns";
import * as pr from "./pianoRoll";
import { rollRange, sequence, patternStrip, bindSequence } from "./patternStrip";
import { importMidiToRoll } from "./patternActions";
import { drumMarkup, mountDrums, resetDrums } from "./drumEditor";
import { identity, duplicate, defaults, grids, q, qp, unit } from "../sequencing/music";
import { toggleShapedAccent } from "../sequencing/dynamics";
import { toggleOrnamentMarks } from "./pianoContours";
import { midi } from "../sequencing/midi";
import { count } from "../sequencing/rhythm";
import { safe } from "./studio";
import { clamp } from "../modules/modules";
import { saveUiViewState, type DeskPage } from "../storage/uiViewState";
import { mountAutomation } from "./automationUi";
import { instrumentAt } from "../library/multiInstrument";
import { isValidVoiceCount } from "../library/polyphony";

const opt = (k: any, title: string, v: any, list: any) =>
  `<label>${title}<select data-k="${k}">${list
    .map((item: any) => {
      const [x, name] = Array.isArray(item) ? item : [item, item];
      return `<option value="${safe(x)}" ${String(v) === String(x) ? "selected" : ""}>${safe(name)}</option>`;
    })
    .join("")}</select></label>`;
const num = (k: any, title: string, v: any, min: number, max: number, step = 1) =>
  `<label>${title}<input data-k="${k}" type="number" value="${safe(v)}" min="${min}" max="${max}" step="${step}"></label>`;
const b = (k: any, label: string, on = false) =>
  `<button data-cmd="${k}" class="${on ? "active" : ""}">${label}</button>`;
const trackList = (g: Session) => [g, ...g.layers].sort((a, b) => a.track.localeCompare(b.track));
let page = "Roll",
  snap = "1/16",
  length = "1/8",
  voice = 1;
const selection = new Set();
let clipboard: any[] = [],
  current = 0,
  trackId = "";
const noteKeys = ["pressure", "pressureEnd", "timbre", "timbreEnd", "bend", "gate", "strength"];
const info = (n: any) => n[4];
const sorted = (a: any) => a.slice().sort((x: any, y: any) => x[0] - y[0] || x[1] - y[1]);
function choose(ns: any) {
  selection.clear();
  for (const n of ns) selection.add(info(n).id);
}
export const isAutomation = () => page === "Automation";
export const currentDeskPage = () => page;
export function setDeskPage(next: string) {
  page = next;
  if (next !== "Automation") notePage = next;
}
export function showAutomation() {
  page = "Automation";
}
let autoView: any,
  dock: any,
  drumView: any,
  doc: any,
  notePage = "Roll";
let docInst: Session | null = null;
export function leaveDesk() {
  pr.leaveRoll();
  autoView?.disconnect();
  autoView = null;
  drumView?.disconnect();
  dock = drumView = doc = docInst = null;
}
export function rewindDesk() {
  dock?.rewind();
}
export function deskFrame(pos: any, playing: boolean, absolute: any, pads: any, voices: any) {
  if (!doc) return;
  autoView?.frame();
  const time = pos * doc.bars;
  if (dock.frame(time, playing) || autoView) return;
  pr.rollFrame(pos, playing && Boolean((docInst ?? doc).clip), voices);
  drumView?.frame(time, playing, absolute, pads);
}
export function deskKeys(e: any) {
  return autoView ? autoView.key(e) : dock?.key(e) || pr.rollKeys(e);
}
export function openPiano(reset = false, next = "Roll") {
  page = next === "Drums" ? "Drums" : "Roll";
  if (reset) {
    selection.clear();
    current = 0;
    pr.resetRoll(true);
    resetDrums();
  }
}
export function desk(api: any) {
  const { g, root, redraw, update, notify, download } = api;
  if (isAutomation()) {
    leaveDesk();
    doc = g;
    sequence.bar = Math.min(sequence.bar, g.bars - 1);
    root.innerHTML = `<div class="desk sketchDesk automationDesk">${pr.pianoNav(g, "", page)}<div class="auBody"></div>${api.mode ? "" : patternStrip(g, page, page, api.activeInstrument ?? 0)}</div>`;
    const nav = root.querySelector(".prNav");
    if (api.mode)
      nav
        .querySelector(".prBars")
        .replaceWith(
          Object.assign(document.createElement("strong"), { textContent: "Scratchpad · 1 bar" })
        );
    nav.onclick = (e: any) => {
      const cmd = e.target.closest("[data-cmd]")?.dataset.cmd;
      if (cmd) {
        page = cmd.split(":")[1];
        redraw();
      }
    };
    nav.onchange = (e: any) => {
      if (e.target.dataset.k === "bars") update(() => resizeSong(g, +e.target.value));
    };
    autoView = mountAutomation(api, root.querySelector(".auBody"));
    dock = api.mode
      ? { frame: () => false, rewind: () => {} }
      : bindSequence(
          api,
          {
            page,
            sel: [],
            choose: () => {},
            setCursor: () => {},
            refresh: redraw,
            openTrack: (drums: any) => (page = drums ? "Drums" : "Roll"),
          },
          () => autoView.busy()
        );
    return;
  }
  const inst = instrumentAt(g, api.activeInstrument ?? 0);
  inst.bars = g.bars;
  inst.meter = g.meter;
  if (trackId !== inst.track) {
    selection.clear();
    current = 0;
    trackId = inst.track;
  }
  const bar = count(g),
    total = bar * (g.bars || 1),
    grid = grids[snap],
    notes = sorted(identity(inst.notes[0]));
  const [start, end] = rollRange(g);
  const visible = notes.filter((n: any) => n[0] >= start && n[0] < end);
  const sel = visible.filter((n: any) => selection.has(n[4].id)),
    first = sel[0];
  const config = { ...defaults, ...inst.gen };
  current = clamp(current, start, end);
  const pitched = page === "Roll";
  const toolbar = pr.pianoNav(g, api.source, page, inst);
  const fields = () => {
    const m = first?.[4] || {};
    return `${first ? `<div class="rail">${num("value", "Velocity", Math.round(first[3] * 127), 1, 127)}${num("dur", "Ticks", Math.round(first[2] * unit), 1, unit * total)}${opt("dynamic", "Dynamic", m.dynamic || "–", ["–", "pp", "p", "mp", "mf", "f", "ff"])}${noteKeys.map((k) => num("note." + k, { pressureEnd: "End pressure", timbreEnd: "End timbre" }[k] || k[0].toUpperCase() + k.slice(1), m[k] ?? (k === "gate" ? (m.staccato ? 0.45 : Math.max(0.8, 1 - 0.09 / first[2])) : k === "strength" ? 1 : 0), k === "bend" ? -1 : 0, 1, 0.01)).join("")}</div>` : ""}`;
  };
  const editor = () =>
    pr.rollMarkup({ g: inst, config, snap, sel, mode: api.mode, voice, visible }) +
    (first
      ? '<div class="noteDetails" hidden>' +
        fields() +
        ('<div class="rail">' +
          ["Slur", "Tie", "Accent", "Staccato"]
            .map((k) => b("art:" + k, k, !!first[4][k.toLowerCase()]))
            .join("") +
          "</div>") +
        "</div>"
      : "");
  leaveDesk();
  const html = `<div class="desk sketchDesk ${pitched ? "pianoDesk" : "drumDesk"}">${toolbar}
   ${pitched ? editor() : drumMarkup(g, sequence.bar)}
   ${patternStrip(g, page, notePage, api.activeInstrument ?? 0)}</div>`;
  // Never detach the scroll viewport on a note commit. Replacing it makes the
  // browser remeasure the scrollbars, re-anchor the page and round the pitch.
  const previous = pitched && root.querySelector(".pianoDesk");
  if (previous) {
    const next = document.createElement("template");
    next.innerHTML = html;
    for (const k of [".prNav", ".prTools", ".prStatus", ".prPatterns"]) {
      previous.querySelector(k).replaceWith(next.content.querySelector(k));
    }
    previous.querySelector(".noteDetails")?.remove();
    const details = next.content.querySelector(".noteDetails");
    if (details) previous.append(details);
  } else root.innerHTML = html;
  const panel = root.querySelector(".desk");
  const write = pitched ? api.writeNotes : update;
  const edit = (fn: any) =>
    write(() => {
      inst.clip = true;
      editNotes(inst, fn, selection, g);
    });
  const pick = (ns: any) => {
    choose(ns);
    desk(api);
  };
  const fit = () => pr.resetRoll(true);
  const cursor = (x: number) => {
    const off = Math.floor(x / bar) * bar;
    return q(off + Math.min(bar, Math.round((x - off) / grid) * grid));
  };
  function articulate(n: any, action: any) {
    const m = n[4],
      k = action.toLowerCase();
    if (["tie", "slur"].includes(k)) {
      const next =
        notes.find(
          (a: any) =>
            a !== n && selection.has(a[4].id) && a[0] > n[0] && (k !== "tie" || a[1] === n[1])
        ) ||
        notes.find(
          (a: any) =>
            q(n[0] + n[2]) === a[0] &&
            (a[4].voice || 1) === (m.voice || 1) &&
            (k !== "tie" || a[1] === n[1])
        );
      if (!next && !m[k])
        return notify("Select the target note first or place an adjacent note in this voice.");
      edit(() => {
        const enable = !m[k];
        m.slur = m.tie = m.staccato = false;
        m[k] = enable;
        m.to = enable ? next[4].id : undefined;
        if (enable) n[2] = q(next[0] - n[0]);
      });
    } else
      edit(() => {
        if (k === "accent") {
          for (const note of sel) toggleShapedAccent(note);
          return;
        }
        if (k === "vibrato" || k === "trill") return toggleOrnamentMarks(sel, k);
        const enable = !m[k];
        for (const note of sel) {
          const meta = note[4];
          meta[k] = enable;
          if (k === "staccato" && enable) {
            meta.slur = meta.tie = false;
            delete meta.to;
          }
        }
      });
  }
  if (pitched)
    pr.mountRoll(
      { ...api, g: inst },
      {
        notes: visible,
        sel,
        edit,
        choose,
        pick,
        voice,
        snap,
        current,
        start,
        end,
        refresh: () => desk(api),
        setCursor: (t: any) => (current = t),
        setSnap: (v: any) => (snap = v),
      }
    );
  {
    doc = g;
    docInst = inst;
    if (page === "Drums") drumView = mountDrums(api, sequence.bar, () => desk(api));
    dock = bindSequence(
      api,
      {
        page,
        sel: page === "Drums" ? [] : sel,
        choose,
        setCursor: (t: any) => (current = t),
        refresh: () => desk(api),
        openTrack: (drums: any) => {
          page = drums ? "Drums" : notePage;
          saveUiViewState({ deskPage: page as DeskPage });
        },
      },
      () =>
        !!document.querySelector("dialog:modal") ||
        pr.rollBusy() ||
        drumView?.busy() ||
        (panel.contains(document.activeElement) && document.activeElement?.matches("input,select"))
    );
  }
  panel.onclick = async (e: any) => {
    const el = e.target.closest("[data-cmd]");
    if (!el) return;
    const [k, v] = el.dataset.cmd.split(":");
    if (k === "page") {
      page = v;
      redraw();
      return;
    }
    if (k === "art" && first) return articulate(first, v);
    if (k === "All") return pick(visible);
    if (k === "Copy") {
      clipboard = structuredClone(sel);
      return notify(sel.length + " notes copied");
    }
    if (k === "Export MIDI") {
      try {
        return download(midi(g), g.label + ".mid", "audio/midi");
      } catch (error: any) {
        return notify(error.message);
      }
    }
    if (k === "Import MIDI") return panel.querySelector("#mid").click();
    if (k === "Duplicate" || k === "Paste") {
      const src = k === "Paste" ? clipboard : sel;
      if (!src.length) return notify("Select or copy notes first.");
      const pos = k === "Paste" ? current : Math.max(...src.map((n: any) => n[0] + n[2]));
      const copies = duplicate(src, pos - Math.min(...src.map((n: any) => n[0]))).filter(
        (n: any) => n[0] < bar * 16
      );
      if (!copies.length) return notify("Maximum clip length is 16 bars.");
      return edit(() => {
        const bars = Math.max(
          g.bars,
          Math.min(16, Math.ceil(Math.max(...copies.map((n: any) => n[0] + n[2])) / bar))
        );
        if (inst.patterns) {
          g.bars = bars;
          inst.bars = bars; // editNotes expands the bank after applying the edits.
        } else resizeSong(g, bars);
        inst.notes[0].push(...copies);
        choose(copies);
      });
    }
    if (!sel.length) return;
    if (k === "Delete")
      return edit(() => {
        inst.notes[0] = notes.filter((n: any) => !sel.includes(n));
        choose([]);
      });
    if (k === "Quantize")
      return edit(() => sel.forEach((n: any) => (n[0] = clamp(cursor(n[0]), 0, total - 1 / unit))));
    if (k === "−1" || k === "+1")
      return edit(() =>
        sel.forEach((n: any) => (n[1] = qp(clamp(n[1] + (k === "+1" ? 1 : -1), 0, 127))))
      );
  };
  panel.onchange = async (e: any) => {
    const el = e.target;
    if (el.id === "mid" && el.files[0]) {
      const file = el.files[0];
      el.value = "";
      await importMidiToRoll(
        file,
        panel,
        bar,
        (ns, bars) =>
          edit(() => {
            delete inst.patterns;
            delete g.loop;
            resizeSong(g, bars);
            inst.notes[0] = ns;
            fit();
            choose([]);
          }),
        notify
      );
      return;
    }
    if (!el.dataset.k) return;
    const [k, sub] = el.dataset.k.split("."),
      v = el.type === "number" ? clamp(+el.value, +el.min, +el.max) : el.value;
    if (k === "polyphony" && isValidVoiceCount(+v))
      return update(() => (inst.settings.voices = +v));
    if (["offset", "bars", "repeats"].includes(k))
      return update(() => {
        const t = sub ? trackList(g).find((t) => t.track === sub) : g;
        if (k === "bars" && t === g) resizeSong(g, Math.round(v));
        else t[k] = Math.round(v);
        if (k === "offset") t.repeats ??= 1;
      });
    if (k === "snap") snap = v;
    if (k === "length" && !Object.hasOwn(grids, v)) return;
    if (k === "length") length = v;
    if (k === "voice") voice = +v;
    if (sel.length && ["length", "voice", "note", "dur", "value", "dynamic"].includes(k))
      return edit(() =>
        sel.forEach((n: any) => {
          if (k === "length" || k === "dur")
            n[2] = k === "length" ? q(grids[length]) : Math.round(v) / unit;
          if (k === "voice") n[4].voice = voice;
          if (k === "note") n[4][sub] = v;
          if (k === "value") n[3] = Math.round(v) / 127;
          if (k === "dynamic") {
            n[4].dynamic = v;
            if (v !== "–")
              n[3] = (
                { pp: 0.22, p: 0.36, mp: 0.5, mf: 0.67, f: 0.83, ff: 1 } as Record<string, number>
              )[v];
          }
        })
      );
    redraw();
  };
}
