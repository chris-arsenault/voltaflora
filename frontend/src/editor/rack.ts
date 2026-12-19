import { studioState } from "./state";
import { resolve } from "../engine/voices";
import { view, active, consoleRack, node } from "./selection";
import { laneCount } from "../engine/ensemble";
import { sends, mixer } from "../library/sketch";
import type { ModuleNode, Session } from "../engine/model";
import { fixed, mainPanel, sendPanel, fold, mixView } from "./mixerPanel";
import { btn, main, bevel, pad, $ } from "./dom";
import { writing } from "../views/automationUi";
import { signalRow, kitRack } from "./kitPanel";
import { bindSequences } from "../views/sequencingUi";
import { bindNoteAndBusInputs } from "./rackCards";
import { update, checkpoint, sync } from "./history";
import { xy } from "./patchActions";
import { paint } from "./animation";
import { draw } from "./draw";
import { cables } from "./connections";
import { refreshDepths } from "./modulation";
import { requestDisplay } from "./samplePanel";

export function rack() {
  studioState.openRibbon = null;
  studioState.poly = resolve(view());
  studioState.copies = laneCount(view(), studioState.mode);
  const cur = active();
  const con = consoleRack();
  const keys = sends(con);
  const row = (key: string) => {
    const sourceGraph = key === "main" ? cur : con;
    const cards = sourceGraph.nodes.filter(
      (n: ModuleNode) => !fixed.includes(n.t) && (n.section || "main") === key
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
      btn(
        "voice",
        String(cfg.voices) + (cfg.unison > 1 ? " × " + cfg.unison : ""),
        "layers",
        "ghost",
        "Voice settings",
        {
          title: "Voice settings",
          fields: [
            ["Voices", cfg.voices],
            ["Unison", cfg.unison],
          ],
        }
      ) +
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
  const sendsBtn = keys.length < 3 ? btn("send", "Send", "add", "soft", "Add effect send") : "";
  main.innerHTML =
    '<div id="board"><div id="rack">' +
    bevel +
    fold(
      "notes",
      "Note input",
      studioState.focusPad === null
        ? studioState.mode
          ? "Scratchpad"
          : (cur as Session).clip
            ? "Loop"
            : "Generator"
        : studioState.focusPad === "sum"
          ? "Shared"
          : "Pad " + pad(Number(studioState.focusPad) + 1),
      noteActions,
      signalRow
    ) +
    fold("main", "Instrument", "", tools, () =>
      studioState.focusPad === null ? row("main") : kitRack(row("main"))
    ) +
    (studioState.focusPad !== null && !studioState.localMix
      ? ""
      : fold(
          "sends",
          "Effect sends",
          keys.length + " / 3",
          sendsBtn,
          () =>
            keys
              .map((k: any) =>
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
              .join("") ||
            '<div class="empty">Add a send to process a parallel copy of your sound.</div>'
        ) +
        fold(
          "mix",
          studioState.focusPad === null ? "Mixer" : "Internal mixer",
          studioState.focusPad === null
            ? mixer(con).channels.length + " inputs · shared"
            : "Shared",
          btn("channel", "Input", "add", "soft", "Add mixer input"),
          mixView
        )) +
    '<svg id="wires"></svg></div></div>';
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
