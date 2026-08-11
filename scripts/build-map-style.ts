// Bake the PTV geographic base map into a static style JSON.
//
// Fetches the upstream Liberty style once, applies the PTV base transform (see
// app/lib/map-base-style.ts), and writes public/map-style.json. The map loads that file directly, so
// it renders the PTV palette on the first frame instead of flashing Liberty's defaults and restyling
// on load. Re-run (pnpm run generate:map-style) whenever the upstream Liberty style changes.
//
// The vector TILES still come from openfreemap (the style keeps Liberty's `openmaptiles`/`ne2_shaded`
// sources); only the paint/layout/glyphs — the look — become ours.
import { writeFile } from "node:fs/promises";
import { StyleJson, transformBaseStyle } from "@/app/lib/map-base-style";

const LIBERTY_URL = "https://tiles.openfreemap.org/styles/liberty";
const OUTPUT_PATH = "public/map-style.json";

async function main() {
  const response = await fetch(LIBERTY_URL);
  if (!response.ok)
    throw new Error(
      `Failed to fetch Liberty style (${response.status} ${response.statusText})`,
    );
  const style = (await response.json()) as StyleJson;

  transformBaseStyle(style);

  await writeFile(OUTPUT_PATH, JSON.stringify(style, null, 2) + "\n");
  console.log(
    `Wrote ${OUTPUT_PATH} — ${style.layers.length} layers, glyphs=${style.glyphs}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
