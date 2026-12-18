import { studioState } from "./state";
import { node } from "./selection";
import { zoom } from "../samples/waveform";
import { paint } from "./animation";

export function installWheel() {
  document.addEventListener(
    "wheel",
    (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>(".sampler canvas[data-display]");
      if (!el || studioState.drag) return;
      e.preventDefault();
      const n = node(el.dataset.display!),
        rect = el.getBoundingClientRect();
      zoom(n, e.deltaY > 0 ? 0.8 : 1.25, (e.clientX - rect.left) / rect.width);
      paint();
    },
    { passive: false }
  );
}
