import type { LoadDetail } from "./loadBreakdown";
export {
  sampleLoadBreakdown,
  type DiagnosticEngine,
  type DiagnosticPadSlot,
  type DiagnosticPart,
  type DiagnosticVoice,
  type LoadDetail,
  type SectionHighlight,
} from "./loadBreakdown";

export type AudioFaultKind = "processorerror" | "suspended";

export interface AudioHealthSnapshot {
  severity: "ok" | "warn" | "overload" | "error";
  badgeLabel: string;
  valueText: string;
  overloaded: boolean;
  clockRatio: number | null;
  fault: AudioFaultKind | null;
  toastMessage: string | null;
  clearToast: boolean;
  help: {
    title: string;
    tag?: string;
    body: string;
    fields: Array<[string, string]>;
  };
}

export interface AudioHealthInput {
  load: number | null;
  detail?: LoadDetail | null;
  running: boolean;
  hasWorklet: boolean;
  ctxState: string | null;
  ctxTime: number | null;
  wallTimeMs: number;
  hidden: boolean;
}

function pctText(value: number): string {
  return Math.round(value) + "%";
}

export function formatAttributionText(load: number, detail?: LoadDetail | null): string {
  if (!detail) return "Heaviest: audio rack (" + pctText(load) + ").";
  const instPct = load * detail.instrumentsShare;
  const kitPct = load * detail.kitShare;
  const instName = detail.topInstrument?.name || "Instruments";
  const padSuffix = detail.topPad ? ", " + detail.topPad.name.trim() : "";
  if (detail.kitShare < 0.08) {
    return "Heaviest: " + instName + " (" + pctText(instPct) + ").";
  }
  if (kitPct >= instPct) {
    return (
      "Heaviest: Drum kit (" +
      pctText(kitPct) +
      padSuffix +
      ") · " +
      instName +
      " (" +
      pctText(instPct) +
      ")."
    );
  }
  return (
    "Heaviest: " +
    instName +
    " (" +
    pctText(instPct) +
    ") · Drum kit (" +
    pctText(kitPct) +
    padSuffix +
    ")."
  );
}

function buildHealthFields(
  load: number | null,
  detail: LoadDetail | null | undefined,
  statusText: string,
  clockRatio: number | null
): Array<[string, string]> {
  const fields: Array<[string, string]> = [["Status", statusText]];
  if (clockRatio != null) fields.push(["Audio clock", clockRatio.toFixed(2) + "× real time"]);
  if (load != null && detail) {
    const instPct = pctText(load * detail.instrumentsShare);
    const instExtra =
      detail.topInstrument && detail.topInstrument.index > 0
        ? " (" + detail.topInstrument.name + ")"
        : "";
    fields.push(["Instruments", instPct + " CPU" + instExtra]);
    if (detail.totalPads > 0) {
      const kitPct = pctText(load * detail.kitShare);
      const padNote = detail.topPad ? " · " + detail.topPad.name : "";
      fields.push([
        "Drum kit",
        kitPct + " CPU" + padNote + " (" + detail.activePads + "/" + detail.totalPads + " active)",
      ]);
    }
    fields.push(["Active voices", detail.activeVoices + " / " + detail.totalVoices]);
  }
  return fields;
}

function formatFaultValue(isCrash: boolean, load: number | null): string {
  if (isCrash) return "ERR";
  return load == null ? "—" : pctText(load);
}

function formatHealthyStatus(running: boolean, severity: "ok" | "warn"): string {
  if (!running) return "Idle";
  return severity === "warn" ? "High load · near real-time limit" : "Real-time OK";
}

function canMeasureLiveClock(
  input: AudioHealthInput
): input is AudioHealthInput & { ctxTime: number } {
  return Boolean(
    input.running && !input.hidden && input.ctxState === "running" && input.ctxTime != null
  );
}

const DEFAULT_CPU_BODY =
  "Time spent in the synth’s audio processor as a percentage of the time available to render each block. Averaged over 650 ms. At 100% playback can break up.";

export class AudioHealthMonitor {
  private prevCtxTime: number | null = null;
  private prevWallMs: number | null = null;
  private lagStreak = 0;
  private overloadSinceMs: number | null = null;
  private overloaded = false;
  private fault: AudioFaultKind | null = null;
  private faultDetail = "";
  private lastToastAt = -Infinity;
  private activeToastText: string | null = null;

  reportFault(kind: AudioFaultKind, message: string): void {
    this.fault = kind;
    this.faultDetail = message;
  }

  clearFault(kind?: AudioFaultKind): void {
    if (!kind || this.fault === kind) {
      this.fault = null;
      this.faultDetail = "";
    }
  }

  getActiveToast(): string | null {
    return this.activeToastText;
  }

  private measureClock(input: AudioHealthInput): number | null {
    if (!canMeasureLiveClock(input)) {
      this.prevCtxTime = null;
      this.prevWallMs = null;
      this.lagStreak = 0;
      return null;
    }
    if (this.prevWallMs == null || this.prevCtxTime == null) {
      this.prevWallMs = input.wallTimeMs;
      this.prevCtxTime = input.ctxTime;
      return null;
    }
    const dtWall = (input.wallTimeMs - this.prevWallMs) / 1000;
    if (dtWall < 0.3) return null;
    const ratio = Math.min(1.5, Math.max(0, input.ctxTime - this.prevCtxTime) / dtWall);
    this.prevWallMs = input.wallTimeMs;
    this.prevCtxTime = input.ctxTime;
    const lagging = ratio < 0.85 && (input.load ?? 0) >= 85;
    this.lagStreak = lagging ? this.lagStreak + 1 : 0;
    return ratio;
  }

  private hasSustainedCpuOverload(num: number, wallTimeMs: number): boolean {
    if (num < 100) {
      this.overloadSinceMs = null;
      return false;
    }
    this.overloadSinceMs ??= wallTimeMs;
    return wallTimeMs - this.overloadSinceMs >= 900;
  }

  private updateOverloadFlag(load: number | null, running: boolean, wallTimeMs: number): boolean {
    if (!running) {
      this.overloadSinceMs = null;
      this.overloaded = false;
      return false;
    }
    const num = load ?? 0;
    const entering = this.hasSustainedCpuOverload(num, wallTimeMs) || this.lagStreak >= 2;
    if (entering && !this.overloaded) {
      this.overloaded = true;
      return true;
    }
    if (this.overloaded && num < 92 && this.lagStreak === 0) {
      this.overloaded = false;
    }
    return false;
  }

  update(input: AudioHealthInput): AudioHealthSnapshot {
    if (this.fault === "suspended" && input.ctxState === "running") {
      this.clearFault("suspended");
    }
    const clockRatio = this.measureClock(input);
    const load = input.hasWorklet ? input.load : 0;
    const enteredOverload = this.updateOverloadFlag(load, input.running, input.wallTimeMs);

    if (this.fault) {
      return this.buildFaultSnapshot(load, input.detail, clockRatio, input.wallTimeMs);
    }
    if (this.overloaded) {
      return this.buildOverloadSnapshot(
        load ?? 100,
        input.detail,
        clockRatio,
        enteredOverload,
        input.wallTimeMs
      );
    }
    return this.buildHealthySnapshot(load, input.detail, input.running, clockRatio);
  }

  private buildFaultSnapshot(
    load: number | null,
    detail: LoadDetail | null | undefined,
    clockRatio: number | null,
    wallTimeMs: number
  ): AudioHealthSnapshot {
    const isCrash = this.fault === "processorerror";
    const badgeLabel = isCrash ? "AUDIO ERR" : "AUDIO OFF";
    const valueText = formatFaultValue(isCrash, load);
    let toastMessage: string | null = null;
    if (this.activeToastText !== this.faultDetail && wallTimeMs - this.lastToastAt >= 1500) {
      toastMessage = this.faultDetail;
      this.activeToastText = toastMessage;
      this.lastToastAt = wallTimeMs;
    }
    return {
      severity: "error",
      badgeLabel,
      valueText,
      overloaded: true,
      clockRatio,
      fault: this.fault,
      toastMessage,
      clearToast: false,
      help: {
        title: isCrash ? "Audio processor stopped" : "Audio output suspended",
        tag: badgeLabel,
        body: this.faultDetail,
        fields: buildHealthFields(load, detail, this.faultDetail, clockRatio),
      },
    };
  }

  private buildOverloadSnapshot(
    load: number,
    detail: LoadDetail | null | undefined,
    clockRatio: number | null,
    entered: boolean,
    wallTimeMs: number
  ): AudioHealthSnapshot {
    const attribution = formatAttributionText(load, detail);
    const reason =
      load >= 100
        ? "Audio overload (" + pctText(load) + " CPU) — real-time output is starving."
        : "Audio underrun — real-time clock is lagging (" + (clockRatio ?? 0.8).toFixed(2) + "×).";
    const message = reason + " " + attribution;
    let toastMessage: string | null = null;
    if (entered && wallTimeMs - this.lastToastAt >= 8000) {
      toastMessage = message;
      this.activeToastText = message;
      this.lastToastAt = wallTimeMs;
    }
    return {
      severity: "overload",
      badgeLabel: "OVERLOAD",
      valueText: pctText(load),
      overloaded: true,
      clockRatio,
      fault: null,
      toastMessage,
      clearToast: false,
      help: {
        title: "Audio render overload",
        tag: "OVERLOAD",
        body: message + " Enable Voice sleep, reduce Voices, or bypass heavy reverb/delay modules.",
        fields: buildHealthFields(load, detail, "Overloaded · dropping audio", clockRatio),
      },
    };
  }

  private buildHealthySnapshot(
    load: number | null,
    detail: LoadDetail | null | undefined,
    running: boolean,
    clockRatio: number | null
  ): AudioHealthSnapshot {
    const clearToast = this.activeToastText !== null;
    this.activeToastText = null;
    const num = load ?? 0;
    const severity = num >= 80 ? "warn" : "ok";
    const status = formatHealthyStatus(running, severity);
    return {
      severity,
      badgeLabel: "CPU",
      valueText: load == null ? "—" : pctText(load),
      overloaded: false,
      clockRatio,
      fault: null,
      toastMessage: null,
      clearToast,
      help: {
        title: "Audio render load",
        body: DEFAULT_CPU_BODY,
        fields: running ? buildHealthFields(load, detail, status, clockRatio) : [],
      },
    };
  }
}
