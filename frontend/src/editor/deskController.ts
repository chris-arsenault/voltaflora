import { studioState } from "./state";
import { duration } from "../sequencing/music";
import { update, sync, checkpoint } from "./history";
import { composer, foot } from "./scratchpad";
import { hasLocalMix } from "../library/sketch";
import { active, clampActiveInstrument, val, selectRack, nice } from "./selection";
import { focusInstrumentIndex, instrumentFocus } from "../audio/protocol";
import { instrumentAt } from "../library/multiInstrument";
import { draw } from "./draw";
import { icon, main, toast, btn } from "./dom";
import { previewPitch, seekClip, ensureAudio } from "./playback";
import { download } from "./files";
import { Ensemble } from "../engine/ensemble";
import { playheads } from "../audio/playheads";
import { paint } from "./animation";

export function clipPos() {
  return studioState.mode
    ? studioState.phase
    : (((((studioState.g.offset || studioState.g.repeats
        ? (studioState.elapsed % duration(studioState.g)) - (studioState.g.offset || 0)
        : studioState.elapsed) %
        studioState.g.bars) +
        studioState.g.bars) %
        studioState.g.bars) +
        studioState.phase) /
        studioState.g.bars;
}

export function writeNotes(fn: any) {
  const cur = instrumentAt(studioState.g, clampActiveInstrument());
  const clip = cur.clip;
  return update(fn, () => {
    sync();
    composer();
    if (cur.clip !== clip) foot();
  });
}

function resolveAutoRack(curInst: number) {
  if (studioState.mode || studioState.focusPad === null) {
    return instrumentAt(studioState.g, curInst);
  }
  if (studioState.focusPad === "sum") return studioState.g.kit.bus;
  return typeof studioState.focusPad === "number"
    ? studioState.g.kit.pads[studioState.focusPad].patch
    : studioState.g;
}

export function deskApi() {
  return {
    get g() {
      return studioState.g;
    },
    get activeInstrument() {
      return clampActiveInstrument();
    },
    setActiveInstrument: (idx: number) => {
      studioState.activeInstrument = idx;
      studioState.focusPad = null;
      studioState.localMix = false;
    },
    get autoRack() {
      return resolveAutoRack(clampActiveInstrument());
    },
    get focus() {
      const curInst = clampActiveInstrument();
      return studioState.mode
        ? instrumentFocus(curInst)
        : (studioState.focusPad ?? instrumentFocus(curInst));
    },
    switchRack: (k: any) => {
      const instIdx = k === "main" ? 0 : focusInstrumentIndex(k);
      if (instIdx !== null) {
        studioState.activeInstrument = instIdx;
        studioState.focusPad = null;
      } else {
        studioState.focusPad = k === "sum" ? "sum" : +k;
      }
      studioState.localMix = studioState.focusPad !== null && hasLocalMix(active());
      draw();
    },
    icon,
    format: val,
    checkpoint,
    openPad: selectRack,
    root: main,
    get mode() {
      return studioState.mode;
    },
    isPlaying: () => studioState.run,
    playPosition: clipPos,
    syncLoop: sync,
    preview: previewPitch,
    seek: seekClip,
    redraw: draw,
    update,
    writeNotes,
    notify: toast,
    nice,
    download,
    get source() {
      return instrumentAt(studioState.g, clampActiveInstrument()).clip
        ? ""
        : btn(
            "source",
            "Use piano roll",
            "",
            "active",
            "Switch this legacy patch to piano roll notes"
          );
    },
    renderPad,
  };
}

export async function renderPad(i: any, lock: Record<string, any> = {}) {
  try {
    await ensureAudio();
  } catch (e: any) {
    return toast(e.message);
  }
  if (!studioState.ctx || !studioState.work) return;
  const data = structuredClone(studioState.g);
  while (data.drums.length <= i) data.drums.push({ sound: 0, division: "1/16", hits: [] });
  const row = data.drums[i];
  if (!row) return;
  delete data.drumPatterns;
  delete data.loop;
  delete data.swing;
  data.drums.forEach((a, j) => {
    a.hits = j === i ? [0] : [];
    a.muted = i !== j;
    a.solo = false;
    a.steps = j === i ? { 0: { ...lock, chance: 100, shift: 0 } } : {};
    delete a.span;
  });
  for (const t of [data, ...data.layers]) {
    t.clip = true;
    t.solo = false;
    t.muted = false;
    t.notes = [[], []];
    t.offset = 0;
  }
  data.wires = data.wires.filter(([, dest]) => dest !== "strips.Main");
  const e = new Ensemble(studioState.ctx.sampleRate),
    buf = studioState.ctx.createBuffer(
      2,
      Math.ceil(studioState.ctx.sampleRate * 0.8),
      studioState.ctx.sampleRate
    );
  e.set(data);
  e.running = true;
  const block = Math.ceil(studioState.ctx.sampleRate / 60),
    positions = [],
    l = buf.getChannelData(0),
    r = buf.getChannelData(1);
  for (let j = 0; j < l.length; j += block) {
    e.render(l.subarray(j, j + block), r.subarray(j, j + block));
    positions.push(playheads(e.kit[i].part));
  }
  const audition = { positions, i, block, start: studioState.ctx.currentTime };
  studioState.auditions.push(audition);
  const source = studioState.ctx.createBufferSource();
  source.buffer = buf;
  source.connect(studioState.work);
  source.onended = () => {
    studioState.auditions = studioState.auditions.filter((a) => a !== audition);
    if (studioState.tab === "Rack") paint();
  };
  source.start();
}
