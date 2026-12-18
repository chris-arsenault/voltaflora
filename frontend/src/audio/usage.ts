import type { AudioHealthSnapshot } from "./diagnostics";

// Elapsed worklet time, averaged over audio frames. The audio clock itself
// advances by a fixed quantum and cannot measure time spent rendering.
const now = globalThis.performance?.now?.bind(globalThis.performance) ?? globalThis.Date?.now;
export class RenderLoad {
  constructor(private readonly clock: (() => number) | null = now) {}
  start: number | null = null;
  elapsed = 0;
  frames = 0;
  value: number | null = null;
  begin() {
    this.start = this.clock?.() ?? null;
  }
  end(frames: number, sr: number) {
    if (this.start == null || !this.clock) return;
    this.elapsed += Math.max(0, this.clock() - this.start);
    this.frames += frames;
    if (this.frames >= sr * 0.65) {
      this.value = (this.elapsed * sr) / (10 * this.frames);
      this.frames = this.elapsed = 0;
    }
  }
}

function inkColor(fraction: number): string {
  if (fraction >= 0.95) return "#ff917e";
  return fraction >= 0.75 ? "#f3c47f" : "#8ce4b4";
}

function fallbackCpuText(load: number | null): string {
  return load == null ? "—" : Math.round(load) + "%";
}

function writeMeter(id: string, text: string, fraction: number): void {
  const o = document.getElementById(id);
  if (!o?.parentElement) return;
  o.textContent = text;
  o.parentElement.style.setProperty("--usage", Math.min(100, 100 * fraction) + "%");
  o.parentElement.style.setProperty("--ink", inkColor(fraction));
}

function applyCpuSnapshot(snapshot: AudioHealthSnapshot | undefined): void {
  if (!snapshot) return;
  const cpuBtn = document.getElementById("cpuLoad")?.parentElement;
  if (!cpuBtn) return;
  cpuBtn.classList.toggle("overload", snapshot.overloaded);
  const labelEl = cpuBtn.querySelector("span");
  if (labelEl) labelEl.textContent = snapshot.badgeLabel;
  cpuBtn.dataset.help = JSON.stringify(snapshot.help);
}

export function showUsage(load: number | null, snapshot?: AudioHealthSnapshot) {
  const heap = (
    performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
  ).memory;
  const cpuText = snapshot ? snapshot.valueText : fallbackCpuText(load);
  const cpuFraction = snapshot?.overloaded ? 1 : (load || 0) / 100;
  writeMeter("cpuLoad", cpuText, cpuFraction);
  applyCpuSnapshot(snapshot);
  writeMeter(
    "memLoad",
    heap ? Math.round(heap.usedJSHeapSize / 1048576) + " MB" : "—",
    heap ? heap.usedJSHeapSize / heap.jsHeapSizeLimit : 0
  );
}
