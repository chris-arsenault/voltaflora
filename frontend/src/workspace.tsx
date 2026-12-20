import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Header, Transport, Variations, Scratchpad, type WorkspaceProps } from "./views/Workspace";
import { HelpSurfaces } from "./components/HelpSurfaces";
import { LessonCompanionDrawer } from "./components/LessonCompanionDrawer";

// The rack and score own long-lived canvas and pointer targets inside main.
// Keep that DOM mounted when the transport or editor selection changes.
const host = document.getElementById("studioRoot") ?? document.body;
const root = createRoot(host);
function Workspace({ state }: { state: WorkspaceProps | null }) {
  return (
    <>
      <header id="top">{state && <Header tab={state.tab} />}</header>
      <section id="transport" className={state?.expanded ? "expanded" : ""}>
        {state && <Transport {...state} />}
      </section>
      <div id="tracks">{state && <Variations bank={state.bank} />}</div>
      <main />
      <footer>{state && <Scratchpad {...state} />}</footer>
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
