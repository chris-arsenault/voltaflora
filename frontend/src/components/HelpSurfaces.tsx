import { useHelpStore } from "../help/helpStore";
import { HelpDialog } from "./HelpDialog";
import { OrientationOffer } from "./OrientationOffer";

export function HelpSurfaces() {
  const topic = useHelpStore((s) => s.topic);
  return (
    <>
      {topic !== null && <HelpDialog topic={topic} />}
      <OrientationOffer />
    </>
  );
}
