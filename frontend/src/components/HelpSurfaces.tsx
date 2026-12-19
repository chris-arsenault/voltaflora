import { useSyncExternalStore } from "react";
import { getHelpTopic, subscribeHelp } from "../help/helpStore";
import { HelpDialog } from "./HelpDialog";
import { OrientationOffer } from "./OrientationOffer";

export function HelpSurfaces() {
  const topic = useSyncExternalStore(subscribeHelp, getHelpTopic);
  return (
    <>
      {topic !== null && <HelpDialog topic={topic} />}
      <OrientationOffer />
    </>
  );
}
