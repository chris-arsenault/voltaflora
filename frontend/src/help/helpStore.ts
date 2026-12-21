import { create } from "zustand";
import { DEFAULT_TOPIC } from "./topics";

const ORIENTATION_KEY = "voltaflora-orientation-1";

type TourRunner = (onEnd: () => void) => void;

export const useHelpStore = create<{
  topic: string | null;
  tourActive: boolean;
  pendingTour: boolean;
  tourRunner: TourRunner | null;
}>(() => ({ topic: null, tourActive: false, pendingTour: false, tourRunner: null }));

/** Whether this browser has already taken or dismissed the first-visit tour offer. */
export function orientationSeen(): boolean {
  try {
    return localStorage.getItem(ORIENTATION_KEY) === "done";
  } catch {
    return true;
  }
}

export function markOrientationSeen(): void {
  try {
    localStorage.setItem(ORIENTATION_KEY, "done");
  } catch {
    // Without storage access, the offer simply reappears next visit.
  }
}

function runRegisteredTour(): void {
  const { tourRunner } = useHelpStore.getState();
  if (!tourRunner) {
    useHelpStore.setState({ pendingTour: true });
    return;
  }
  useHelpStore.setState({ pendingTour: false, tourActive: true });
  tourRunner(() => useHelpStore.setState({ tourActive: false }));
}

export function registerTourRunner(tourRunner: TourRunner): void {
  useHelpStore.setState({ tourRunner });
  if (useHelpStore.getState().pendingTour) requestAnimationFrame(runRegisteredTour);
}

export function openHelp(topic = DEFAULT_TOPIC): void {
  useHelpStore.setState({ topic });
}

export function closeHelp(): void {
  useHelpStore.setState({ topic: null });
}

/** Closes Help if open, waits one frame for focus to settle, and starts the guided tour. */
export function launchTour(): void {
  markOrientationSeen();
  closeHelp();
  requestAnimationFrame(runRegisteredTour);
}
