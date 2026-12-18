import { safe } from "../views/studio";

// All data loads stage a proposal. Only the affirmative button can commit it.
// Keep the underlying browser, current selection and draft intact on cancel.
export function confirmLoad(proposal: any, choices: any = []) {
  if (document.querySelector(".loadConfirm[open]")) return;
  const box = document.createElement("dialog");
  box.className = "loadConfirm";
  box.setAttribute("aria-labelledby", "loadHeading");
  box.setAttribute("aria-describedby", "loadSummary");
  box.setAttribute("role", "alertdialog");
  let current = proposal;
  function render() {
    const { kind, name, destination, replaces, description, meta, action, accent } = current;
    box.dataset.accent = accent || "main";
    box.innerHTML = `<div class="loadHeader"><h2 id="loadHeading">Load ${safe(kind === "MIDI" ? kind : kind.toLowerCase())}?</h2></div>
     ${choices.length > 1 ? '<div class="fileKinds">' + choices.map(({ label }: any, i: any) => '<button data-choice="' + i + '" aria-pressed="' + (label === kind) + '">' + safe(label) + "</button>").join("") + "</div>" : ""}
     <div id="loadSummary">
       <div class="loadRoute"><div class="loadSource"><span>Incoming ${safe(kind)}</span><strong>${safe(name)}</strong>${meta ? "<small>" + safe(meta) + "</small>" : ""}</div>
       <div class="loadTarget"><span>Destination</span><strong>${safe(destination)}</strong>${replaces ? "<small>Replaces <b>" + safe(replaces) + "</b></small>" : ""}</div></div>
       <p>${safe(description)}</p>
     </div>
     <div role="alert"></div>
     <div class="loadActions"><button data-cancel autofocus>Cancel</button><button data-apply>${safe(action || "Load " + kind.toLowerCase())}</button></div>`;
  }
  render();
  box.onkeydown = (e) => e.stopPropagation();
  box.onclose = () => {
    if (!box.open) box.remove();
  };
  box.onclick = (e) => {
    e.stopPropagation();
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if (b.hasAttribute("data-cancel")) return box.close();
    try {
      if (b.dataset.choice !== undefined) {
        current = choices[+b.dataset.choice].stage();
        render();
        box.querySelector<HTMLElement>("[aria-pressed=true]")!.focus();
        return;
      }
      if (b.hasAttribute("data-apply") && box.open) {
        box.close();
        current.apply();
      }
    } catch (error: any) {
      if (!box.open) box.showModal();
      box.querySelector("[role=alert]")!.textContent = error.message;
    }
  };
  document.body.append(box);
  box.showModal();
}
