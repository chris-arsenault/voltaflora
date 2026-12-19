import { useCallback, useState, useSyncExternalStore } from "react";
import {
  getHelpTopic,
  isOrientationActive,
  launchTour,
  markOrientationSeen,
  orientationSeen,
  subscribeHelp,
} from "../help/helpStore";

function CompassIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <polygon points="15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2" />
    </svg>
  );
}

/**
 * First-visit corner invitation for the workspace tour.
 * Taking or dismissing it records the choice in localStorage; Help can run the tour anytime.
 */
export function OrientationOffer() {
  const helpTopic = useSyncExternalStore(subscribeHelp, getHelpTopic);
  const [dismissed, setDismissed] = useState(() => orientationSeen());

  const handleDismiss = useCallback(() => {
    markOrientationSeen();
    setDismissed(true);
  }, []);

  const handleStart = useCallback(() => {
    markOrientationSeen();
    setDismissed(true);
    launchTour();
  }, []);

  const hasShareHash = typeof window !== "undefined" && window.location.hash.startsWith("#v1.");

  if (
    dismissed ||
    orientationSeen() ||
    isOrientationActive() ||
    helpTopic !== null ||
    hasShareHash
  ) {
    return null;
  }

  return (
    <section className="orientationOffer" aria-label="Tour offer">
      <CompassIcon />
      <div>
        <strong>New to Voltaflora?</strong>
        <p>A short tour points out where everything lives and leaves your project untouched.</p>
        <div className="orientationActions">
          <button
            type="button"
            className="primary"
            data-hint="Walk through every workspace area one highlighted step at a time"
            onClick={handleStart}
          >
            Take the tour
          </button>
          <button
            type="button"
            data-hint="Dismiss this offer · Open Help (?) anytime to take the tour"
            onClick={handleDismiss}
          >
            Not now
          </button>
        </div>
      </div>
    </section>
  );
}
