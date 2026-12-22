import { studioState } from "./state";
import { resolve } from "../engine/voices";
import { view, active, consoleRack, node } from "./selection";
import { laneCount } from "../engine/programs";
import { sends, mixer } from "../library/sketch";
import type { ModuleNode, Patch, Session } from "../engine/model";
import { fixed, mainPanel, sendPanel, fold, mixView } from "./mixerPanel";
import { btn, main, bevel, pad, $ } from "./dom";
import { writing } from "../views/automationUi";
import { signalRow, kitRack } from "./kitPanel";
import { bindSequences } from "../views/sequencingUi";
import { bindNoteAndBusInputs } from "./rackCards";
import { bindCompInputs, isHiddenCompChild, renderCompSubRack } from "./compCard";
import { jack, knob, moduleCard } from "./moduleCard";
import { update, checkpoint, sync } from "./history";
import { setKnob, xy } from "./patchActions";
import { paint } from "./animation";
import { draw } from "./draw";
import { cables } from "./connections";
import { refreshDepths } from "./modulation";
import { activeDisplay, requestDisplay } from "./samplePanel";
import { formatVoiceLabel } from "../library/polyphony";

function noteSubLabel(cur: Patch): string {
  if (studioState.focusPad === "sum") return "Shared";
  if (studioState.focusPad !== null) return "Pad " + pad(Number(studioState.focusPad) + 1);
  if (studioState.mode) return "Scratchpad";
  return (cur as Session).clip ? "Loop" : "Generator";
}

function renderSidePanels(
  keys: string[],
  showLocalMix: boolean,
  con: Patch,
  add: (k: string) => string,
  row: (k: string) => string
): string {
  if (!studioState.showPanels) return "";
  const sendsBtn = keys.length < 3 ? btn("send", "Send", "add", "soft", "Add effect send") : "";
  const sendBody = () =>
    keys
      .map((k: string) =>
        fold(
          k,
          "Send " + k,
          "Parallel",
          btn(
            "loadFx:" + k,
            "Load effect",
            "folder",
            "ghost loadFx",
            "Load effect into send " + k
          ) +
            btn("rmsend:" + k, "", "trash", "ghost", "Remove send " + k) +
            add(k),
          () => row(k)
        )
      )
      .join("") || '<div class="empty">Add a send to process a parallel copy of your sound.</div>';
  const sendsLabel = showLocalMix ? "Pad effect sends" : "Effect sends";
  const mixLabel = showLocalMix ? "Internal mixer" : "Mixer";
  const mixSub = showLocalMix ? "Shared" : mixer(con).channels.length + " inputs · shared";
  return (
    fold("sends", sendsLabel, keys.length + " / 3", sendsBtn, sendBody) +
    fold(
      "mix",
      mixLabel,
      mixSub,
      btn("channel", "Input", "add", "soft", "Add mixer input"),
      mixView
    )
  );
}

function bindCloudScrub(el: HTMLCanvasElement): void {
  const key = el.dataset.display + ".Position";
  const scrub = (event: PointerEvent) => {
    const [x] = xy(event, el);
    const head = activeDisplay()
      ? studioState.display.panels?.[el.dataset.display!]?.cloud?.head
      : undefined;
    setKnob(key, head == null ? 1 - x : (head - x + 1) % 1);
  };
  el.onpointerdown = (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    el.setPointerCapture(event.pointerId);
    checkpoint();
    scrub(event);
    el.onpointermove = scrub;
    el.onlostpointercapture = () => {
      el.onpointermove = el.onlostpointercapture = null;
    };
  };
}

export function rack() {
  studioState.openRibbon = null;
  studioState.poly = resolve(view());
  studioState.copies = laneCount(view());
  const cur = active();
  const con = consoleRack();
  const openCompGraph = studioState.openComp
    ? [cur, con].find((g) =>
        g.nodes.some((n: ModuleNode) => n.id === studioState.openComp && n.t === "compin")
      )
    : undefined;
  const openCompNode = openCompGraph?.nodes.find(
    (n: ModuleNode) => n.id === studioState.openComp && n.t === "compin"
  );
  if (studioState.openComp && !openCompNode) studioState.openComp = null;
  const keys = sends(con);
  const row = (key: string) => {
    const sourceGraph = key === "main" ? cur : con;
    const cards = sourceGraph.nodes.filter(
      (n: ModuleNode) =>
        !fixed.includes(n.t) && (n.section || "main") === key && !isHiddenCompChild(sourceGraph, n)
    );
    return key === "main" ? mainPanel(cards) : sendPanel(key, cards);
  };
  const add = (key: string) =>
    btn(
      "add:" + key,
      "Module",
      "add",
      "soft",
      "Add module to " + (key === "main" ? "instrument" : "send " + key)
    );
  const cfg = cur.settings;
  const armedCount =
    cur.lanes[studioState.mode].filter(writing).length +
    (con !== cur ? con.lanes[studioState.mode].filter(writing).length : 0);
  const tools = studioState.group
    ? btn("group", "Save group (" + studioState.sel.length + ")", "", "soft") +
      btn("cancel", "Cancel")
    : '<div class="rackActions">' +
      (armedCount
        ? btn("disarm", "REC " + armedCount, "", "auRec", "Disarm automation recording")
        : "") +
      btn("voice", formatVoiceLabel(cfg.voices, cfg.unison), "layers", "ghost", "Voice settings", {
        title: "Voice settings",
        fields: [
          ["Voices", cfg.voices],
          ["Unison", cfg.unison],
        ],
      }) +
      btn(
        "routes",
        "<b>" + active().mods.length + "</b>",
        "Modulation",
        "ghost",
        "Modulation routes",
        {
          title: "Modulation routes",
          tag: String(active().mods.length),
          body: "Edit the sources, depth and response curves for this rack.",
        }
      ) +
      btn(
        "cables",
        "",
        "cable",
        studioState.wire ? "lit" : "ghost",
        studioState.wire ? "Hide cables" : "Show cables"
      ) +
      btn("rackMore", "", "more", "ghost", "Rack options") +
      "</div>" +
      add("main");
  const noteActions =
    studioState.focusPad === "sum"
      ? ""
      : btn(
          "detailNotes",
          studioState.detailed ? "Basic" : "Details",
          studioState.detailed ? "collapse" : "unfold",
          studioState.detailed ? "active" : "ghost",
          studioState.detailed
            ? "Show core and connected sockets"
            : "Show shared lanes, articulation and expression"
        );
  const showLocalMix = studioState.focusPad !== null && studioState.localMix;
  const panelsHtml = renderSidePanels(keys, showLocalMix, con, add, row);
  const notesHtml = studioState.showPanels
    ? fold("notes", "Note input", noteSubLabel(cur), noteActions, signalRow)
    : "";
  const innerRack =
    openCompNode && openCompGraph
      ? renderCompSubRack(openCompNode, openCompGraph, moduleCard, { jack, knob })
      : notesHtml +
        fold("main", "Instrument", "", tools, () =>
          studioState.focusPad === null ? row("main") : kitRack(row("main"))
        ) +
        panelsHtml;
  main.innerHTML =
    '<div id="board"><div id="rack">' + bevel + innerRack + '<svg id="wires"></svg></div></div>';
  const jump = document.createElement("select");
  jump.id = "jumpTo";
  jump.className = "mobileOnly";
  jump.setAttribute("aria-label", "Jump to rack section or module");
  jump.innerHTML = '<option value="">Jump to…</option>';
  const targets = Array.from<HTMLElement>(main.querySelectorAll(".zone,article[data-id]"));
  for (const [i, el] of targets.entries()) {
    const name =
      el.querySelector(".fold,.modName")?.textContent ||
      el.querySelector("[data-move-module]")?.getAttribute("aria-label") ||
      el.dataset.id!;
    jump.add(new Option((el.matches("article") ? "　" : "") + name, String(i)));
  }
  jump.onchange = (e) => {
    e.stopPropagation();
    if (jump.value === "") return;
    const el = targets[+jump.value];
    jump.value = "";
    el.scrollIntoView({ block: "start", inline: "nearest" });
  };
  const nav = document.createElement("div");
  nav.className = "rackNav";
  nav.innerHTML =
    '<button data-do="rackScroll" aria-pressed="' +
    studioState.rackScroll +
    '">Scroll</button><button data-do="cancelWire">Cancel cable</button>';
  nav.prepend(jump);
  $("#board").prepend(nav);
  $("#rack").classList.toggle("scrollOnly", studioState.rackScroll);
  bindSequences(main, node, update, checkpoint, sync);
  bindNoteAndBusInputs(main);
  bindCompInputs(main);
  (main as HTMLElement)
    .querySelectorAll<HTMLCanvasElement>("[data-type=clouds] canvas[data-display]")
    .forEach(bindCloudScrub);
  for (const el of main.querySelectorAll(".bodySource canvas[data-display]")) {
    const n = node(el.dataset.display!);
    if (!["additive", "vector", "string", "membrane", "cavity"].includes(n.t)) continue;
    el.onpointerdown = (e: any) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      const start = xy(e, el)[0],
        k = Math.abs(start - n.p.Pluck) < Math.abs(start - n.p.Pickup) ? "Pluck" : "Pickup";
      checkpoint();
      let previous = -1;
      const move = (ev: any) => {
        const [x, y] = xy(ev, el);
        if (n.t === "additive") {
          const i = Math.min(63, Math.floor(x * 64));
          if (previous >= 0 && previous !== i)
            for (let j = previous + Math.sign(i - previous); j !== i; j += Math.sign(i - previous))
              n.spectrum[j] =
                n.spectrum[previous] +
                ((1 - y - n.spectrum[previous]) * (j - previous)) / (i - previous);
          n.spectrum[i] = 1 - y;
          previous = i;
        } else if (n.t === "vector") {
          n.p.X = x;
          n.p.Y = 1 - y;
        } else n.p[n.t === "string" ? k : "Position"] = x;
        paint();
        if (n.t !== "additive") sync();
      };
      el.onpointermove = move;
      move(e);
      el.onlostpointercapture = () => {
        el.onpointermove = el.onlostpointercapture = null;
        draw();
      };
    };
  }
  cables();
  refreshDepths();
  requestDisplay();
}
