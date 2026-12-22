// Help content is data. Names from patches and samples are always rendered as text.
export function help(details: any) {
  const payload = JSON.stringify(details)
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return 'data-help="' + payload + '"';
}

export function drawHint(tip: any, { title, tag, body, fields = [], gestures = [], key }: any) {
  tip.replaceChildren();
  const add = (parent: any, tag: string, cls: any, text?: string) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    parent.append(el);
    return el;
  };
  const head = add(tip, "div", "hintHead");
  add(head, "strong", "", title);
  if (tag) add(head, "span", "hintTag", tag);
  if (key) add(head, "kbd", "", key);
  if (body) add(tip, "p", "", body);
  for (const [list, cls] of [
    [fields, "hintFields"],
    [gestures, "hintGestures"],
  ]) {
    if (!list.length) continue;
    const rows = add(tip, "dl", cls);
    for (const [term, detail] of list) {
      add(rows, "dt", "", term);
      add(rows, "dd", "", detail);
    }
  }
}

const selector =
  "[data-help],[data-hint],button[title],summary[title],select[title],.signature[title],.patternLoop[title],button[aria-label]";
function content(el: any) {
  if (el.dataset.help) {
    const details = JSON.parse(el.dataset.help);
    if (el.dataset.monitor) (details.fields ??= []).push(["Monitor", el.dataset.monitor]);
    if (el.dataset.targets !== undefined) {
      details.fields.push(["To", el.dataset.targets.replaceAll(" · ", " / ") || "Unpatched"]);
    }
    return details;
  }
  const text = el.dataset.hint || el.getAttribute("title") || el.getAttribute("aria-label");
  if (!text || (text === el.textContent.trim() && el.scrollWidth <= el.clientWidth)) return;
  const [title, ...lines] = text.split(" · ");
  return { title, body: lines.join("\n") };
}

export function bindHints(onCable: any) {
  const tip = document.createElement("div");
  if (!tip.showPopover) return;
  tip.id = "controlHint";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("popover", "manual");
  document.body.append(tip);
  let anchor: any, timer: any, title: any, prior: any, release: any;
  const observer = new MutationObserver(() => {
    if (!anchor?.isConnected) return hide();
    const value = tip.querySelector("[data-live-monitor]");
    if (value) {
      const text = anchor.dataset.monitor || "Inactive";
      if (value.textContent !== text) value.textContent = text;
    }
  });
  function hide() {
    release?.();
    release = null;
    observer.disconnect();
    clearTimeout(timer);
    if (!anchor) return;
    if (title && !anchor.hasAttribute("title")) anchor.setAttribute("title", title);
    if (prior) anchor.setAttribute("aria-describedby", prior);
    else anchor.removeAttribute("aria-describedby");
    anchor = null;
    if (tip.matches(":popover-open")) tip.hidePopover();
  }
  function anchorFor(target: any) {
    const cable = target?.closest?.(".cableHit");
    if (cable)
      return cable.ownerSVGElement.querySelector('.wire[data-edge="' + cable.dataset.edge + '"]');
    return target?.closest?.(selector);
  }
  function show(e: any) {
    if (e.buttons || e.pointerType === "touch") return;
    if (document.querySelector("#cableMenu:popover-open")) return;
    const el = anchorFor(e.target as HTMLInputElement);
    if (el && el === anchor) return;
    hide();
    if (
      !el ||
      (el.matches(".dmStep,.dmLevel,.patternCell,[data-tick]") && !el.hasAttribute("data-help")) ||
      el.disabled
    )
      return;
    const hint = content(el);
    if (!hint) return;
    anchor = el;
    title = el.getAttribute("title");
    prior = el.getAttribute("aria-describedby");
    if (title) el.removeAttribute("title");
    const delay = e.type === "focusin" ? 120 : el.hasAttribute("data-edge") ? 190 : 360;
    timer = setTimeout(
      () => {
        if (!el.isConnected || el !== anchor || !el.getClientRects().length) return hide();
        drawHint(tip, el.dataset.monitor ? content(el) : hint);
        if (el.dataset.monitor) {
          const name = Array.from(tip.querySelectorAll("dt")).find(
            (dt) => dt.textContent === "Monitor"
          );
          if (name) (name.nextElementSibling as HTMLElement).dataset.liveMonitor = "";
          observer.observe(el, { attributeFilter: ["data-monitor"] });
        }
        if (el.hasAttribute("data-edge")) release = onCable?.(tip, el);
        const style = getComputedStyle(el);
        const accent =
          style.getPropertyValue("--c").trim() || style.getPropertyValue("--pad").trim();
        tip.style.setProperty("--tint", accent || "#a2ebc3");
        tip.showPopover();
        observer.observe(document.body, { childList: true, subtree: true });
        el.setAttribute("aria-describedby", prior ? prior + " " + tip.id : tip.id);
        const r = el.getBoundingClientRect(),
          w = tip.offsetWidth,
          h = tip.offsetHeight;
        const cable = el.hasAttribute("data-edge") && e.type === "pointerover";
        const x =
          e.type === "pointerover" && (cable || r.width > w) ? e.clientX : r.left + r.width / 2;
        const above = (cable ? e.clientY : r.top) - h - 9,
          below = (cable ? e.clientY : r.bottom) + 9;
        const y = below + h + 8 <= innerHeight ? below : above >= 8 ? above : innerHeight - h - 8;
        tip.style.left = Math.max(8, Math.min(innerWidth - w - 8, x - w / 2)) + "px";
        tip.style.top = Math.max(8, y) + "px";
      },
      el.classList.contains("dmStep") && e.type !== "focusin" ? 420 : delay
    );
  }
  document.addEventListener("pointerover", show);
  document.addEventListener("focusin", (e) => {
    if ((e.target as HTMLInputElement).matches(":focus-visible")) show(e);
  });
  document.addEventListener("pointerout", (e) => {
    if (anchor && anchor !== anchorFor(e.relatedTarget)) hide();
  });
  for (const event of ["pointerdown", "focusout", "keydown", "scroll", "close", "dragstart"])
    document.addEventListener(event, hide, true);
  window.addEventListener("blur", hide);
  window.addEventListener("resize", hide);
}
