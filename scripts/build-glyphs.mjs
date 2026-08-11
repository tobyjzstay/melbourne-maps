/**
 * Regenerate the MapLibre SDF glyph PBFs for the map label font from the woff2 in
 * public/fonts. Output: public/fonts/glyphs/<STACK>/<start>-<end>.pbf, one file per
 * covered 256-codepoint block. The app points MapLibre at these via MAP.glyphsUrl
 * (app/constants.ts) and sets text-font to [MAP.font] on every label layer.
 *
 * One-off maintenance tool — NOT part of the app build, so its deps are intentionally
 * kept out of package.json. To run:
 *
 *   npm i --no-save fontnik wawoff2 fontkit
 *   node scripts/build-glyphs.mjs
 *
 * (fontnik generates the SDF glyphs; wawoff2 decompresses woff2 → ttf; fontkit reads
 * the cmap so we only emit ranges the font actually covers.)
 */
import * as fontkit from "fontkit";
import fontnik from "fontnik";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import wawoff2 from "wawoff2";

const STACK = "NetworkSans";
const SRC = "public/fonts/NetworkSans.woff2";
const OUT = `public/fonts/glyphs/${STACK}`;

const range = promisify(fontnik.range);

const woff2 = fs.readFileSync(SRC);
const ttf = Buffer.from(await wawoff2.decompress(woff2));
const font = fontkit.create(ttf);

// The 256-codepoint blocks the font has glyphs for (skip empty ranges).
const blocks = [...new Set(font.characterSet.map((cp) => cp >> 8))].sort(
  (a, b) => a - b,
);

fs.mkdirSync(OUT, { recursive: true });
for (const b of blocks) {
  const start = b * 256;
  const end = start + 255;
  const data = await range({ font: ttf, start, end });
  fs.writeFileSync(path.join(OUT, `${start}-${end}.pbf`), data);
  console.log(`${start}-${end}.pbf  ${data.length} bytes`);
}
console.log(`Wrote ${blocks.length} ranges to ${OUT}`);
