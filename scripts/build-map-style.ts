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
// Node's fetch has NO default timeout, so a stalled CDN connection would hang this step (and any
// bootstrap it's part of) forever. Bound each attempt with an AbortController and retry a few times.
const FETCH_TIMEOUT_MS = 30_000;
const RETRIES = 3;
const RETRY_DELAY_MS = 5_000;

async function fetchLibertyStyle(): Promise<StyleJson> {
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(LIBERTY_URL, { signal: ac.signal });
      if (!response.ok)
        throw new Error(
          `Failed to fetch Liberty style (${response.status} ${response.statusText})`,
        );
      return (await response.json()) as StyleJson;
    } catch (err) {
      if (attempt === RETRIES) throw err;
      console.warn(
        `  Liberty style fetch failed (attempt ${attempt}/${RETRIES}): ${err}. Retrying…`,
      );
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error("unreachable");
}

async function main() {
  console.log("Fetching Liberty base style…");
  const style = await fetchLibertyStyle();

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
