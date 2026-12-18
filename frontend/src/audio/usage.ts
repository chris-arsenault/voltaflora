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
export function showUsage(load: number | null) {
  const heap = (
    performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
  ).memory;
  function write(id: string, text: string, fraction: number) {
    const o = document.getElementById(id);
    if (!o?.parentElement) return;
    o.textContent = text;
    o.parentElement.style.setProperty("--usage", Math.min(100, 100 * fraction) + "%");
    o.parentElement.style.setProperty(
      "--ink",
      fraction >= 0.95 ? "#ff917e" : fraction >= 0.75 ? "#f3c47f" : "#8ce4b4"
    );
  }
  write("cpuLoad", load == null ? "—" : Math.round(load) + "%", (load || 0) / 100);
  write(
    "memLoad",
    heap ? Math.round(heap.usedJSHeapSize / 1048576) + " MB" : "—",
    heap ? heap.usedJSHeapSize / heap.jsHeapSizeLimit : 0
  );
}
