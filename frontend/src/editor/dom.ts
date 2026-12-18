import { paths } from "../components/icons";
import { help } from "../components/hints";
import { studioState } from "./state";

export const bevel =
  '<svg width="0" height="0" style="position:absolute"><defs><linearGradient id="face" x2="0" y2="1"><stop stop-color="#53585b"/><stop offset="1" stop-color="#222528"/></linearGradient><linearGradient id="bevel" x2="0" y2="1"><stop stop-color="#767c80"/><stop offset=".42" stop-color="#383c3e"/><stop offset="1" stop-color="#101315"/></linearGradient></defs></svg>';

export const $ = (q: string): any => document.querySelector(q),
  all = (q: string): any[] => [...document.querySelectorAll(q)],
  main = $("main"),
  dlg = $("dialog");

export const esc = (v: any) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll('"', "&quot;")
    .replaceAll(">", "&gt;");

export const icon = (k: any) =>
  k
    ? '<svg viewBox="0 0 24 24" fill="' +
      (["play", "pause", "stop"].includes(k) ? "currentColor" : "none") +
      '" stroke="currentColor" stroke-width="' +
      (k === "more" ? 3.5 : 1.8) +
      '" stroke-linecap="round" stroke-linejoin="round"><path d="' +
      (paths[k] || paths.Scope) +
      '"/></svg>'
    : "";

export const btn = (id: string, label = "", ic = "", cls = "ghost", title = label, details?: any) =>
  '<button data-do="' +
  id +
  '" class="' +
  cls +
  '" ' +
  (details ? help(details) : 'title="' + esc(title) + '"') +
  ' aria-label="' +
  esc(title || id) +
  '">' +
  icon(ic) +
  label +
  "</button>";

export const arr = (n: any, f: any) => Array.from({ length: n }, (_, i) => f(i)).join(""),
  pad = (n: any) => String(n).padStart(2, "0");

export function toast(s: any) {
  $("#toast").textContent = s;
  clearTimeout(studioState.timer);
  studioState.timer = setTimeout(() => ($("#toast").textContent = ""), 2900);
}

export function modal(title: string, html: any) {
  dlg.onclick = dlg.onchange = dlg.oninput = dlg.onclose = null;
  dlg.classList.remove("routing", "studio", "networkEditor", "instrumentDesk", "deleteDesk");
  dlg.innerHTML =
    '<div class="bar"><h2>' +
    esc(title) +
    "</h2>" +
    btn("close", "", "close", "ghost", "Close") +
    "</div>" +
    html;
  if (!dlg.open) dlg.showModal();
}
