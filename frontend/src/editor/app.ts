import { installWheel } from "./installWheel";
import { installInspector } from "./installInspector";
import { refreshUsage } from "./scratchpad";
import { scratchStore } from "./history";
import { studioState } from "./state";
import { bindHints } from "../components/hints";
import { watchCable, cables } from "./connections";
import { active } from "./selection";
import { $, main } from "./dom";
import { activeDisplay, requestDisplay } from "./samplePanel";
import { pitchLabel } from "../components/visualPanels";
import { initLocks } from "../documents/validation";
import { draw } from "./draw";
import { animate, paint } from "./animation";
import { installActions } from "./installActions";
import { installControls } from "./installControls";
import { installPointer } from "./installPointer";
import { installDrag } from "./installDrag";
import { installKeys } from "./installKeys";
import { installOrientation } from "../help/orientation";
import { preloadWasmKernel } from "../audio/wasmLoader";
import { initCatalogAuth, onBeforeAuthRedirect } from "../catalog/auth";
import { installShareHashRouter } from "./shareLink";
import { loadUiViewState } from "../storage/uiViewState";
import { folded } from "./selection";
import { setDeskPage } from "../views/desk";
import { setDrumViewMode } from "../views/drumEditor";

installWheel();
installInspector();
installActions();
installControls();
installPointer();
installDrag();
installKeys();
installOrientation();

setInterval(refreshUsage, 500);

const restoredView = loadUiViewState();
if (restoredView.tab) studioState.tab = restoredView.tab;
if (restoredView.folded) {
  folded.clear();
  for (const key of restoredView.folded) folded.add(key);
}
if (restoredView.deskPage) setDeskPage(restoredView.deskPage);
if (restoredView.drumView) setDrumViewMode(restoredView.drumView);

const restored = scratchStore.read();

if (restored) {
  ({ g: studioState.g, alternate: studioState.alternate, bank: studioState.bank } = restored);
  studioState.patchOriginals = restored.patchOriginals;
  studioState.elapsed = studioState.g.loop?.[0] ?? 0;
  studioState.pattern = "Custom";
}

bindHints((tip: any, el: any) => {
  if (!el.dataset.ribbon) return watchCable(tip, +el.dataset.edge!);
  const keys = el.dataset.ribbon.split(",").map((i: any) => active().wires[i][0]);
  const fields = tip.querySelectorAll(".hintFields dd");
  const refresh = () =>
    fields.forEach((field: any, i: any) => {
      const key = keys[i],
        name = key.split(".")[1],
        v = studioState.signals[key] ?? 0;
      const reading = key.startsWith("note.")
        ? $('[data-value="' + name + '"]')?.textContent
        : null;
      field.textContent = !activeDisplay()
        ? "–"
        : (reading ??
          (name === "Pitch"
            ? pitchLabel(v)
            : name === "Velocity"
              ? Math.round(v * 127)
              : v
                ? "High"
                : "Low"));
    });
  refresh();
  const timer = setInterval(refresh, 60);
  return () => clearInterval(timer);
});

initLocks(studioState.g);
draw();
scratchStore.baseline();
onBeforeAuthRedirect(scratchStore.flush);
void initCatalogAuth().then(() => {
  installShareHashRouter();
});

window.addEventListener("pagehide", scratchStore.flush);

document.addEventListener("visibilitychange", () => {
  if (document.hidden) scratchStore.flush();
});

requestAnimationFrame(animate);

// Previews that run the audio kernel stay blank until it arrives. Play reports a failed download.
void preloadWasmKernel().then(
  () => paint(),
  () => {}
);

let scrollFrame = 0;
main.addEventListener(
  "scroll",
  () => {
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      requestDisplay();
      if (studioState.tab === "Rack") paint(true);
    });
  },
  { passive: true }
);

new ResizeObserver(() => {
  cables();
  requestDisplay();
}).observe(main);

new ResizeObserver(() =>
  document.body.style.setProperty("--scratchHeight", $("footer").offsetHeight + "px")
).observe($("footer"));
