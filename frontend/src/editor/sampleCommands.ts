import { node } from "./selection";
import { windowOf, zoom } from "../samples/waveform";
import { paint } from "./animation";
import { sampleLibrary, loadFiles } from "./samplePanel";
import { mapEditor } from "../views/mappingUi";
import { modal, dlg, esc } from "./dom";
import { update } from "./history";
import type { Command } from "./installActions";
function handleZoomIn({ key, action }: Command) {
  const n = node(key),
    v = windowOf(n);
  if (action === "fit") {
    v.left = 0;
    v.span = 1;
  } else zoom(n, action === "zoomIn" ? 2 : 0.5);
  paint();
}

function handleBrowseSample({ key }: Command) {
  sampleLibrary(node(key));
}

function handleMapSample({ key }: Command) {
  mapEditor(node(key), { modal, dlg, update, esc, loadFiles, paint });
}

function handleWavFile({ key }: Command) {
  const input = document.createElement("input"),
    n = node(key);
  input.type = "file";
  input.accept = "audio/*,.wav";
  input.multiple = true;
  input.onchange = () => loadFiles(n, input.files);
  input.click();
}
export const sampleCommands = {
  zoomIn: handleZoomIn,
  zoomOut: handleZoomIn,
  fit: handleZoomIn,
  browseSample: handleBrowseSample,
  mapSample: handleMapSample,
  wavFile: handleWavFile,
};
