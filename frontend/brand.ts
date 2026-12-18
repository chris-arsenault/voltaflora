import { readFile, writeFile } from "node:fs/promises";
import { chromium } from "playwright";

const flower = await readFile("public/favicon.svg", "utf8");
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
    const svg = size >= 180 ? flower.replace('rx="11"', 'rx="0"') : flower;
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
function scope() {
  const ticks = repeat(
    120,
    (i) =>
      `<path transform="rotate(${3 * i})" d="M0 -247v${i % 5 ? 5 : 13}" stroke="${i % 5 ? "#47635d" : "#8eb9ad"}" stroke-width="${i % 5 ? 1 : 2}"/>`
  );
  const petals = repeat(
    6,
    (i) =>
      `<g transform="rotate(${60 * i})">${repeat(
        21,
        (j) =>
          `<ellipse transform="rotate(${j * 1.08 - 9})" cy="${-106 + j * 1.36}" rx="${66 - j * 1.24}" ry="${106 - j * 1.36}" stroke="${j === 0 ? "#d1ffcc" : "url(#trace)"}" stroke-width="${j === 0 ? 3 : 1.3}"/>`
      )}</g>`
  );
  return `<g transform="translate(903 315)" fill="none">
 ${ticks}
 <circle r="224" stroke="#2f514a"/>
 <circle r="142" stroke="#2f514a" stroke-dasharray="3 7"/>
 <path d="M-224 0H224M0 -224V224" stroke="#294c42"/>
 ${petals}
 <circle r="20" fill="#101615"/><circle r="12" fill="#ffb884"/>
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
