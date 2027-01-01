import "../styles/style.css";
import "../styles/piano-roll.css";
import "../styles/sketch-desk.css";
import "../styles/drum-circle.css";
import "../styles/files.css";
import "../styles/workspace.css";
import "../styles/automation.css";
import "../styles/sound-browser.css";
import "../styles/mobile.css";
import "../styles/visualizer.css";
import "../styles/help.css";
import "../styles/catalog.css";
import { mountWorkspace } from "../workspace";

let booted: Promise<void> | null = null;

export function bootStudioApp(): Promise<void> {
  if (!booted) {
    booted = (async () => {
      mountWorkspace();
      await import("./app");
      const { initStudioWorkspace } = await import("../storage/studioSessionBridge");
      void initStudioWorkspace();
    })();
  }
  return booted;
}
