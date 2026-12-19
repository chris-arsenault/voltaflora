import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { FAVICON_VERSION } from "../src/favicons";

const asset = (name: string) => readFileSync(new URL("../public/" + name, import.meta.url));

test.each([
  ["favicon-16x16.png", 16, 16],
  ["favicon-32x32.png", 32, 32],
  ["apple-touch-icon.png", 180, 180],
  ["icon-192.png", 192, 192],
  ["icon-512.png", 512, 512],
  ["voltaflora-share.png", 1200, 630],
] as const)("%s is a correctly sized PNG", (name, width, height) => {
  const data = asset(name);
  expect(data.toString("hex", 0, 8)).toBe("89504e470d0a1a0a");
  expect([data.readUInt32BE(16), data.readUInt32BE(20)]).toEqual([width, height]);
});

test("the local page and app manifest reference cache-busted icons served with the OG page", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  for (const name of [
    "favicon.svg",
    "favicon-16x16.png",
    "favicon-32x32.png",
    "favicon.ico",
    "apple-touch-icon.png",
  ]) {
    expect(html).toContain(`href="/${name}?v=${FAVICON_VERSION}"`);
    expect(asset(name).length).toBeGreaterThan(0);
  }
  expect(html).toContain('href="/manifest.webmanifest"');
  expect(asset("manifest.webmanifest").length).toBeGreaterThan(0);
  const manifest = JSON.parse(asset("manifest.webmanifest").toString());
  expect(manifest.icons).toEqual(
    [192, 512].map((size) => ({
      src: `/icon-${size}.png?v=${FAVICON_VERSION}`,
      sizes: size + "x" + size,
      type: "image/png",
    }))
  );
  const ico = asset("favicon.ico");
  expect(ico.readUInt16LE(2)).toBe(1);
  expect(ico.readUInt16LE(4)).toBe(3);
  expect([6, 22, 38].map((offset) => ico[offset])).toEqual([16, 32, 48]);
});
