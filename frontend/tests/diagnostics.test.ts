import assert from "node:assert/strict";
import { test } from "vitest";
import {
  AudioHealthMonitor,
  formatAttributionText,
  type LoadDetail,
} from "../src/audio/diagnostics";
import { prepare } from "../src/documents/documents";
import { readDocument } from "../src/documents/recipe";
import { canSkipPadTrack } from "../src/engine/padSleep";
import { ensureKit } from "../src/library/kit";
import { bloom } from "./fixtures/presets";
import { Rack } from "./workletHarness";

const SAMPLE_DETAIL: LoadDetail = {
  instrumentsShare: 0.62,
  kitShare: 0.38,
  topInstrument: { index: 0, name: "Main", share: 0.62 },
  topPad: { index: 7, name: "Pad 8 Zap", share: 0.24 },
  activeVoices: 3,
  totalVoices: 17,
  activePads: 2,
  totalPads: 8,
};

function stepRunningMonitor(
  monitor: AudioHealthMonitor,
  load: number,
  ctxTime: number,
  wallTimeMs: number
) {
  return monitor.update({
    load,
    detail: SAMPLE_DETAIL,
    running: true,
    hasWorklet: true,
    ctxState: "running",
    ctxTime,
    wallTimeMs,
    hidden: false,
  });
}

test("audio health monitor attributes CPU overload, clock underrun, and worklet faults without toast spam", () => {
  const monitor = new AudioHealthMonitor();

  const healthy = stepRunningMonitor(monitor, 58, 1.0, 1000);
  assert.equal(healthy.overloaded, false);
  assert.equal(healthy.badgeLabel, "CPU");
  assert.equal(healthy.valueText, "58%");
  assert.equal(healthy.toastMessage, null);
  assert.ok(healthy.help.fields.some(([k, v]) => k === "Instruments" && v.includes("36% CPU")));
  assert.ok(healthy.help.fields.some(([k, v]) => k === "Drum kit" && v.includes("Pad 8 Zap")));

  const spike = stepRunningMonitor(monitor, 112, 1.5, 1500);
  assert.equal(spike.overloaded, false);

  const overloaded = stepRunningMonitor(monitor, 112, 2.5, 2500);
  assert.equal(overloaded.overloaded, true);
  assert.equal(overloaded.badgeLabel, "OVERLOAD");
  assert.equal(overloaded.valueText, "112%");
  assert.ok(overloaded.toastMessage?.includes("112% CPU"));
  assert.ok(overloaded.toastMessage?.includes("Main (69%)"));
  assert.ok(overloaded.toastMessage?.includes("Drum kit (43%, Pad 8 Zap)"));

  const repeated = stepRunningMonitor(monitor, 115, 3.0, 3000);
  assert.equal(repeated.overloaded, true);
  assert.equal(repeated.toastMessage, null);

  const recovered = stepRunningMonitor(monitor, 64, 3.5, 3500);
  assert.equal(recovered.overloaded, false);
  assert.equal(recovered.badgeLabel, "CPU");
  assert.equal(recovered.clearToast, true);

  const kitHeavy = formatAttributionText(120, {
    ...SAMPLE_DETAIL,
    instrumentsShare: 0.3,
    kitShare: 0.7,
  });
  assert.ok(kitHeavy.startsWith("Heaviest: Drum kit (84%, Pad 8 Zap) · Main (36%)."));
});

test("audio health monitor detects sustained real-time clock underruns and processor crashes", () => {
  const monitor = new AudioHealthMonitor();
  monitor.update({
    load: 90,
    detail: SAMPLE_DETAIL,
    running: true,
    hasWorklet: true,
    ctxState: "running",
    ctxTime: 1.0,
    wallTimeMs: 10000,
    hidden: false,
  });
  const firstLag = monitor.update({
    load: 91,
    detail: SAMPLE_DETAIL,
    running: true,
    hasWorklet: true,
    ctxState: "running",
    ctxTime: 1.2,
    wallTimeMs: 10500,
    hidden: false,
  });
  assert.equal(firstLag.overloaded, false);

  const secondLag = monitor.update({
    load: 91,
    detail: SAMPLE_DETAIL,
    running: true,
    hasWorklet: true,
    ctxState: "running",
    ctxTime: 1.4,
    wallTimeMs: 11000,
    hidden: false,
  });
  assert.equal(secondLag.overloaded, true);
  assert.ok(secondLag.toastMessage?.includes("Audio underrun"));

  monitor.reportFault(
    "processorerror",
    "Audio processor crashed — output stopped. Press Play to restart the audio engine."
  );
  const crashed = monitor.update({
    load: null,
    detail: null,
    running: false,
    hasWorklet: false,
    ctxState: null,
    ctxTime: null,
    wallTimeMs: 13000,
    hidden: false,
  });
  assert.equal(crashed.severity, "error");
  assert.equal(crashed.badgeLabel, "AUDIO ERR");
  assert.equal(crashed.valueText, "ERR");
  assert.ok(crashed.toastMessage?.includes("Audio processor crashed"));

  monitor.clearFault("processorerror");
  const cleared = monitor.update({
    load: 0,
    detail: null,
    running: false,
    hasWorklet: false,
    ctxState: null,
    ctxTime: null,
    wallTimeMs: 13500,
    hidden: false,
  });
  assert.equal(cleared.overloaded, false);
  assert.equal(cleared.badgeLabel, "CPU");
});

const DENSE_PROJECT_TEXT = `Voltaflora project 1 "Sleep And Attribution"
Master volume 0.6

Patch "Dense Main"
Voices 1
Add stepseq as seq
Configure seq.seq {"rate":"1/16","loop":true,"length":8,"pitch":[0,7,12,3,0,5,7,10],"gate":[1,1,0,1,1,0,1,2]}
Add formant as throat
Set throat.Vowel to 0.4
Add distortion as pd
Set pd.Bend to 0.4
Add filter as ladder
Set ladder.Mode to Ladder
Set ladder.Cutoff to 600 Hz
Add vca as amp
Set amp.Level to 0.6
Connect seq.Pitch to throat.Pitch
Connect seq.Pitch to pd.Pitch
Connect throat.Out to ladder.In
Connect ladder.Out to amp.In
Connect amp.Out to instrument
Automate amp.Level Step [[0,0.4],[0.5,0.7],[1,0.4]]

Sketch "Dense Sequence"
Bars 2
Meter 4/4
Tempo 132
Playback clip
Play C3 at 0 for 16 velocity 0.8
Pad 1 plays kick on 1/16
Hits 1 at 0 8
Pad 2 plays snare on 1/16
Pad 3 plays hat on 1/16

Kit "Modular Pads"

Pad 1 {"name":"Kick","level":1,"pan":0,"gate":100,"choke":0}
Add kick as body
Set body.Decay to 180 ms
Set body.Sweep to 24
Add metal as tick
Set tick.Decay to 14 ms
Add mix as sum
Connect note.Trigger to body.Trigger
Connect note.Pitch to body.Pitch
Connect note.Velocity to body.Velocity
Connect note.Trigger to tick.Trigger
Connect note.Velocity to tick.Velocity
Connect body.Out to sum.A
Connect tick.Out to sum.B
Connect sum.Out to instrument

Pad 2 {"name":"Silent Snare","level":0.8,"pan":0,"gate":100,"choke":0}
Add snare as body
Set body.Decay to 120 ms
Add delay as echo
Configure echo.sync true
Configure echo.mode "Split"
Set echo.Division to 6
Set echo.DivisionR to 7
Set echo.Feedback to 0.35
Set echo.Type to BBD
Connect note.Trigger to body.Trigger
Connect note.Pitch to body.Pitch
Connect note.Velocity to body.Velocity
Connect body.Out to echo.In
Connect echo.Pair to instrument

Pad 3 {"name":"Drone Pad","level":0.2,"pan":0,"gate":100,"choke":0}
Add osc as drone
Add vca as gain
Set gain.Level to 0.25
Connect drone.Out to gain.In
Connect gain.Out to instrument

Kit bus "Bus"
Add reverb as room
Set room.Decay to 0.5 s
Set room.Mix to 0.1
Connect kit.Pair to room.In
Connect room.Out to instrument
`;

test("dense project preserves 4-voice pad gain, auto-sleeps silent pads while keeping drone pads live, and reports loadDetail", () => {
  const doc = readDocument(DENSE_PROJECT_TEXT);
  assert.equal(doc.kind, "project");
  assert.equal(doc.kit.pads[0].patch.settings.voices, 4);
  assert.equal(doc.kit.bus.settings.voices, 1);

  const base = bloom();
  ensureKit(base);
  const { g } = prepare(base, doc);

  const proc = new Rack();
  const reports: unknown[][] = [];
  proc.port.postMessage = (report: unknown[]) => {
    reports.push(report);
  };
  proc.port.onmessage({ data: { g } });
  proc.port.onmessage({ data: { mode: 0, run: true, reset: true } });

  const out = [[new Float32Array(128), new Float32Array(128)]];
  let maxPeak = 0;
  for (let block = 0; block < 24; block++) {
    proc.process([], out);
    for (let i = 0; i < 128; i++) {
      assert.ok(Number.isFinite(out[0][0][i]) && Number.isFinite(out[0][1][i]));
      maxPeak = Math.max(maxPeak, Math.abs(out[0][0][i]), Math.abs(out[0][1][i]));
    }
  }
  assert.ok(maxPeak > 0.05);

  const pad1 = proc.engine.kit[0].part;
  const pad2 = proc.engine.kit[1].part;
  const pad3 = proc.engine.kit[2].part;
  assert.equal(pad2.canTrackSleep, true);
  assert.equal(canSkipPadTrack(pad2, false), true);
  assert.equal(pad3.canTrackSleep, false);
  assert.equal(canSkipPadTrack(pad3, false), false);
  assert.equal(pad1.everActive, true);

  const lastReport = reports.at(-1) as Record<number, { loadDetail?: LoadDetail }> | undefined;
  const detail = lastReport?.[13]?.loadDetail;
  assert.ok(detail);
  assert.ok(detail.instrumentsShare > 0 && detail.instrumentsShare <= 1);
  assert.ok(detail.kitShare >= 0 && detail.kitShare <= 1);
  assert.equal(detail.totalPads, 3);
});
