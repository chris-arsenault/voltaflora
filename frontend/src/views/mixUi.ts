import type { Patch } from "../engine/model";
import { types } from "../modules/modules";
import { isConsoleNode } from "../library/instrumentRack";
import { safe } from "./studio";
import { effects } from "../engine/returns";
const options = (list: any, current: any) =>
  list
    .map(
      ([v, l]: any) =>
        `<option value="${safe(v)}" ${current === v ? "selected" : ""}>${safe(l)}</option>`
    )
    .join("");
const slider = (id: string, label: string, v: any, min = 0, max = 1) =>
  `<label>${label}<input type="range" data-mix="${id}" min="${min}" max="${max}" step=".01" value="${v}"><output>${(+v).toFixed(2)}</output></label>`;
export function compare(
  g: Patch,
  alt: any,
  dlg: any,
  open: any,
  update: any,
  sync: any,
  checkpoint: any
) {
  const src = structuredClone(g.nodes);
  const other = alt;
  const changes: any[] = [];
  for (const n of g.nodes) {
    if (isConsoleNode(n)) continue;
    const target = other?.nodes.find((x: any) => x.id === n.id && x.t === n.t);
    if (target)
      for (const k in n.p)
        if (Object.hasOwn(target.p, k) && n.p[k] !== target.p[k])
          changes.push([n, k, n.p[k], target.p[k]]);
  }
  open(
    "Compare variations",
    `<p>${changes.length} different base controls on matching modules. Morph applies to the active bank. Undo restores your starting point.</p>${slider("morph", "Morph toward other bank", 0)}<div class="locklist">${changes.map(([n, k, a, z]) => `<p>${types[n.t].name} · ${k} &nbsp; ${Math.round(a * 100)}% → ${Math.round(z * 100)}%</p>`).join("")}</div><h3>Mutation history</h3>${(g.variations || []).map((v: any, i: number) => `<button data-restore="${i}">Before mutation ${i + 1}</button>`).join("") || "<p>Mutate the instrument to create a snapshot.</p>"}`
  );
  dlg.oninput = (e: any) => {
    const x = +e.target.value;
    for (const [n, k, a, z] of changes) n.p[k] = a + (z - a) * x;
    e.target.nextElementSibling.textContent = x.toFixed(2);
    sync();
  };
  dlg.onclick = (e: any) => {
    if (e.target.dataset.restore === undefined) return;
    const snap = g.variations[+e.target.dataset.restore];
    update(() => {
      for (const n of g.nodes) {
        if (isConsoleNode(n)) continue;
        if (snap[n.id]) for (const k in n.p) if (k in snap[n.id]) n.p[k] = snap[n.id][k];
      }
    });
    dlg.close();
  };
}
