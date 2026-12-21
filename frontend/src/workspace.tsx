import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Header, Transport, Variations, Scratchpad, type WorkspaceProps } from "./views/Workspace";
import { HelpSurfaces } from "./components/HelpSurfaces";
import { LessonCompanionDrawer } from "./components/LessonCompanionDrawer";
import { SiteCredits } from "./components/SiteCredits";

// The rack and score own long-lived canvas and pointer targets inside main.
// Keep that DOM mounted when the transport or editor selection changes.
// Live share pages can start with only #root. Mounting React on body would
// discard the already-mounted Seedbank drawer and its destination picker.
function studioHost() {
  const existing = document.getElementById("studioRoot");
  if (existing) return existing;
  const host = document.createElement("div");
  host.id = "studioRoot";
  document.body.prepend(host);
  return host;
}
const root = createRoot(studioHost());
function Workspace({ state }: { state: WorkspaceProps | null }) {
  return (
    <>
      <header id="top">{state && <Header tab={state.tab} />}</header>
      <section id="transport" className={state?.expanded ? "expanded" : ""}>
        {state && <Transport {...state} />}
      </section>
      <div id="tracks">{state && <Variations bank={state.bank} />}</div>
      <main />
      <footer>
        {state && <Scratchpad {...state} />}
        <SiteCredits />
      </footer>
      <dialog />
      {state && <HelpSurfaces />}
      {state && <LessonCompanionDrawer />}
      <div id="toast" role="status" />
    </>
  );
}
export function mountWorkspace() {
  flushSync(() => root.render(<Workspace state={null} />));
}
export function renderWorkspace(state: WorkspaceProps) {
  flushSync(() => root.render(<Workspace state={state} />));
}
