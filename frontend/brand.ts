import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const blossom = await readFile("public/favicon.svg", "utf8");
const browser = await chromium.launch();
const page = await browser.newPage();

async function render(svg: string, width: number, height = width) {
  await page.setViewportSize({ width, height });
  await page.setContent("<style>body{margin:0}svg{display:block;width:100%}</style>" + svg);
  return page.screenshot({ omitBackground: true });
}

async function icons() {
  const sizes = [16, 32, 48, 180, 192, 512];
  const frames: Buffer[] = [];
  for (const size of sizes) {
    const svg = size >= 180 ? blossom.replace('rx="11"', 'rx="0"') : blossom;
    const image = await render(svg, size);
    if (size < 100) frames.push(image);
    if (size === 48) continue;
    const small = "favicon-" + size + "x" + size;
    const large = size === 180 ? "apple-touch-icon" : "icon-" + size;
    const name = size < 100 ? small : large;
    await writeFile("public/" + name + ".png", image);
  }
  // ICO directory followed by the original PNG payloads.
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach((image, index) => {
    const start = 6 + index * 16;
    header[start] = header[start + 1] = sizes[index];
    header.writeUInt16LE(1, start + 4);
    header.writeUInt16LE(32, start + 6);
    header.writeUInt32LE(image.length, start + 8);
    header.writeUInt32LE(offset, start + 12);
    offset += image.length;
  });
  await writeFile("public/favicon.ico", Buffer.concat([header, ...frames]));
}

function repeat(n: number, draw: (i: number) => string) {
  return Array.from({ length: n }, (_, i) => draw(i)).join("");
}
function traceStroke(index: number) {
  return index === 0 ? "#d1ffcc" : "url(#trace)";
}
function sidePetal(dir: number) {
  return repeat(16, (j) => {
    const u = j / 15;
    const c1x = (dir * (96 - u * 44)).toFixed(1);
    const c1y = (66 - u * 12).toFixed(1);
    const c2x = (dir * (146 - u * 70)).toFixed(1);
    const c2y = (-2 - u * 10).toFixed(1);
    const tipX = (dir * (142 - u * 72)).toFixed(1);
    const tipY = (-88 + u * 84).toFixed(1);
    const c3x = (dir * (92 - u * 42)).toFixed(1);
    const c3y = (-76 + u * 68).toFixed(1);
    const c4x = (dir * (56 - u * 20)).toFixed(1);
    const c4y = (-34 + u * 42).toFixed(1);
    const endX = (dir * (28 - u * 10)).toFixed(1);
    const endY = (8 + u * 34).toFixed(1);
    const width = j === 0 ? 3 : 1.3;
    return `<path d="M0 72C${c1x} ${c1y} ${c2x} ${c2y} ${tipX} ${tipY} ${c3x} ${c3y} ${c4x} ${c4y} ${endX} ${endY}" stroke="${traceStroke(j)}" stroke-opacity="${(1 - u * 0.42).toFixed(2)}" stroke-width="${width}"/>`;
  });
}
function centerPetal() {
  const mask =
    '<path d="M0 -164C-64 -92 -60 12 0 72 60 12 64 -92 0 -164Z" fill="#0f1b19" fill-opacity=".86" stroke="none"/>';
  const traces = repeat(16, (j) => {
    const u = j / 15;
    const topY = (-164 + u * 136).toFixed(1);
    const w1 = (64 - u * 52).toFixed(1);
    const w2 = (60 - u * 49).toFixed(1);
    const y1 = (-92 + u * 96).toFixed(1);
    const y2 = (12 + u * 34).toFixed(1);
    const width = j === 0 ? 3.1 : 1.3;
    return `<path d="M0 ${topY}C-${w1} ${y1} -${w2} ${y2} 0 72 ${w2} ${y2} ${w1} ${y1} 0 ${topY}Z" stroke="${traceStroke(j)}" stroke-opacity="${(1 - u * 0.38).toFixed(2)}" stroke-width="${width}"/>`;
  });
  return mask + traces;
}
function pulseWave() {
  return repeat(7, (j) => {
    const u = j / 6;
    const amp = 42 * (1 - u * 0.72);
    const opacity = j === 0 ? "1" : (0.48 - u * 0.34).toFixed(2);
    const width = j === 0 ? 3.2 : 1.25;
    return `<path d="M-144 126H-68L-33 ${(126 - amp).toFixed(1)} 33 ${(126 + amp).toFixed(1)} 68 126H144" stroke="#ffb884" stroke-opacity="${opacity}" stroke-width="${width}"/>`;
  });
}
function scope() {
  const ticks = repeat(
    120,
    (i) =>
      `<path transform="rotate(${3 * i})" d="M0 -247v${i % 5 ? 5 : 13}" stroke="${i % 5 ? "#47635d" : "#8eb9ad"}" stroke-width="${i % 5 ? 1 : 2}"/>`
  );
  return `<g transform="translate(903 315)" fill="none" stroke-linecap="round" stroke-linejoin="round">
 ${ticks}
 <circle r="224" stroke="#2f514a"/>
 <circle r="142" stroke="#2f514a" stroke-dasharray="3 7"/>
 <path d="M-224 0H224M0 -224V224" stroke="#294c42"/>
 ${sidePetal(-1)}${sidePetal(1)}${centerPetal()}${pulseWave()}
 </g>`;
}
function indicator(step: number) {
  if (step === 11) return "#ffb884";
  return step % 4 ? "#2a403b" : "#53766a";
}
function sequence() {
  const pitches = [0, 3, 5, 7, 5, 3, 5, 3, 0, 3, 5, 10, 7, 5, 7, 3];
  return repeat(
    16,
    (i) => `<g transform="translate(${74 + 32 * i} 480)">
 <rect width="27" height="7" rx="2" y="${-8 * pitches[i]}" fill="${i === 11 ? "#ffb884" : "#9df4bb"}"/>
 <rect width="27" height="6" y="29" rx="2" fill="${indicator(i)}"/>
 </g>`
  );
}
function card() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630">
 <defs>
 <radialGradient id="field" cx="75%" cy="50%" r="65%">
 <stop stop-color="#173b33"/><stop offset=".65" stop-color="#111c1b"/><stop offset="1" stop-color="#0e1516"/>
 </radialGradient>
 <linearGradient id="trace" x2="0" y2="1">
 <stop stop-color="#a5ffba"/><stop offset=".52" stop-color="#63d7b4"/><stop offset="1" stop-color="#429c9d"/>
 </linearGradient>
 <pattern id="grid" width="16" height="16" patternUnits="userSpaceOnUse">
 <circle cx="1" cy="1" r="1" fill="#36514a"/>
 </pattern>
 </defs>
 <rect width="1200" height="630" fill="url(#field)"/>
 <rect x="73" y="383" width="515" height="114" fill="url(#grid)"/>
 <g font-family="Red Hat Text,Arial,sans-serif">
 <text x="68" y="246" font-size="121" letter-spacing="-6" font-weight="700" fill="#f3fbf4">Voltaflora</text>
 <text x="74" y="310" font-size="33" letter-spacing="-.7" font-weight="500" fill="#b6d3c9">Modular synthesizer &amp; sequencer</text>
 </g>${sequence()}${scope()}</svg>`;
}
try {
  await icons();
  await writeFile("public/voltaflora-share.png", await render(card(), 1200, 630));
} finally {
  await browser.close();
}
