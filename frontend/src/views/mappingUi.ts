import type { ModuleNode } from "../engine/model";
import { mapping } from "../samples/sampleBanks";
import { windowOf } from "../samples/waveform";
import { clamp, roots } from "../engine/values";
const name = (x: number) => roots[x % 12] + (Math.floor(x / 12) - 1);
const keys = () =>
  Array.from(
    { length: 128 },
    (_, i) => `<i data-key="${i}" class="${[1, 3, 6, 8, 10].includes(i % 12) ? "black" : ""}"></i>`
  ).join("");
export function keyboard(n: ModuleNode) {
  return mapping(n.sample) ? '<div class="sampleKeys">' + keys() + "</div>" : "";
}
export function makeMap(files: any, zone: any, previous: any) {
  const zones = zone && previous?.zones ? previous.zones.slice() : [];
  if (files.length + zones.length > 128) throw Error("Maximum 128 samples per map");
  for (const [i, file] of files.entries()) {
    const note = file.name.match(/(?:^|[ _-])([a-g])(#|b)?(-?\d)(?=[ ._-])/i);
    const suggested = note
      ? 12 * (+note[3] + 1) +
        ({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 } as Record<string, number>)[
          note[1].toUpperCase()
        ] +
        (note[2] === "#" ? 1 : note[2] ? -1 : 0)
      : 60 + 3 * (i - Math.floor(files.length / 2));
    const root = clamp(zone?.root ?? suggested, 0, 127);
    zones.push({ file, root, lo: root, hi: root, cents: 0, layer: zone?.layer ?? 0 });
  }
  return spread({
    name: "User map",
    layers: Math.max(...zones.map((z: any) => z.layer)) + 1,
    zones: zones.map((z: any) => ({ ...z })),
  });
}
function spread(map: any) {
  for (const z of map.zones) {
    let lo = 0,
      hi = 127;
    for (const a of map.zones)
      if (a.layer === z.layer) {
        const mid = Math.floor((a.root + z.root) / 2);
        if (a.root < z.root) lo = Math.max(lo, mid + 1);
        if (a.root > z.root) hi = Math.min(hi, mid);
      }
    z.lo = lo;
    z.hi = hi;
  }
  return map;
}
export function mapEditor(n: ModuleNode, { modal, dlg, update, esc, loadFiles, paint }: any) {
  const map = mapping(n.sample),
    editable = !!n.sample?.zones;
  const zones = map?.zones || [],
    layers = map?.layers || 1;
  let selected = windowOf(n).index;
  modal(
    "Sample map",
    `<div class="zoneMap"><strong>${esc(n.sample?.name || "Single sample")}</strong> · ${zones.length || 1} recordings · ${layers} velocity layers
 <div class="keymap"></div><div class="sampleKeys">${keys()}</div><div class="mapInfo"></div>
 <p>Drop audio at a key and velocity to ${editable ? "add to this map" : "start a user map"}. Drop several files onto the rack to map by note names such as C4 or F#3. Matching zones alternate takes.</p>
 <p>Patch Pitch, Gate, Trigger and Velocity for melodic playback. Select accepts a zero-based zone or a normalized CV.</p>
 <a href="./audio/credits.txt" target="_blank" rel="noopener">Recording credits and licenses ↗</a></div>`
  );
  const grid = dlg.querySelector(".keymap"),
    info = dlg.querySelector(".mapInfo");
  const refresh = () => {
    grid.innerHTML = zones
      .map((z: any, i: any) => {
        const peers = zones.filter(
          (a: any) => a.layer === z.layer && a.lo === z.lo && a.hi === z.hi
        );
        const h = 100 / layers;
        return `<button data-zone-id="${i}" aria-label="${name(z.root)} layer ${z.layer + 1} take ${peers.indexOf(z) + 1}" class="${selected === i ? "current" : ""}" style="left:${(100 * z.lo) / 128}%;width:${(100 * (z.hi + 1 - z.lo)) / 128}%;bottom:${h * (z.layer + peers.indexOf(z) / peers.length)}%;height:${h / peers.length}%">${name(z.root)}</button>`;
      })
      .join("");
    const z = zones[selected];
    info.innerHTML = z
      ? `<b>${selected + 1} · ${name(z.root)}</b> ${name(z.lo)} – ${name(z.hi)} · Layer ${z.layer + 1} ${editable ? esc(z.file.name) : ""}`
      : "Drop files in the grid";
    if (editable && z)
      info.innerHTML +=
        "<div>" +
        ["lo", "root", "hi", "layer"]
          .map(
            (k) =>
              `<label>${k}<input data-map-field="${k}" type="range" min="0" max="${k === "layer" ? 15 : 127}" value="${z[k]}"></label>`
          )
          .join("") +
        "<button data-spread>Auto range</button></div>";
  };
  refresh();
  grid.onclick = (e: any) => {
    const i = e.target.dataset.zoneId;
    if (i != null) {
      windowOf(n).index = selected = +i;
      refresh();
      paint();
    }
  };
  grid.ondragover = (e: any) => e.preventDefault();
  grid.ondrop = (e: any) => {
    e.preventDefault();
    e.stopPropagation();
    const rect = grid.getBoundingClientRect();
    loadFiles(n, e.dataTransfer.files, {
      root: clamp(Math.floor((128 * (e.clientX - rect.left)) / rect.width), 0, 127),
      layer: clamp(
        Math.floor(((rect.bottom - e.clientY) * Math.max(4, layers)) / rect.height),
        0,
        15
      ),
    });
  };
  info.onchange = (e: any) => {
    e.stopPropagation();
    const z = zones[selected],
      k = e.target.dataset.mapField;
    update(() => {
      z[k] = +e.target.value;
      if (k === "lo") z.hi = Math.max(z.lo, z.hi);
      if (k === "hi") z.lo = Math.min(z.lo, z.hi);
      n.sample.layers = Math.max(...zones.map((a: any) => a.layer)) + 1;
    });
    mapEditor(n, { modal, dlg, update, esc, loadFiles, paint });
  };
  info.onclick = (e: any) => {
    if (e.target.hasAttribute("data-spread")) {
      update(() => spread(n.sample));
      refresh();
    }
  };
}
