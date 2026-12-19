import { DEFAULT_TOPIC } from "./topics";

const ORIENTATION_KEY = "voltaflora-orientation-1";

let currentTopic: string | null = null;
let tourActive = false;
let pendingTour = false;
let tourRunner: ((onEnd: () => void) => void) | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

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

export function isOrientationActive(): boolean {
  return tourActive;
}

function runRegisteredTour(): void {
  if (!tourRunner) {
    pendingTour = true;
    return;
  }
  pendingTour = false;
  tourActive = true;
  emit();
  tourRunner(() => {
    tourActive = false;
    emit();
  });
}

export function registerTourRunner(runner: (onEnd: () => void) => void): void {
  tourRunner = runner;
  if (pendingTour) requestAnimationFrame(runRegisteredTour);
}

export function subscribeHelp(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getHelpTopic(): string | null {
  return currentTopic;
}

export function openHelp(topic = DEFAULT_TOPIC): void {
  currentTopic = topic;
  emit();
}

export function closeHelp(): void {
  if (currentTopic === null) return;
  currentTopic = null;
  emit();
}

/** Closes Help if open, waits one frame for focus to settle, and starts the guided tour. */
export function launchTour(): void {
  markOrientationSeen();
  closeHelp();
  emit();
  requestAnimationFrame(runRegisteredTour);
}
