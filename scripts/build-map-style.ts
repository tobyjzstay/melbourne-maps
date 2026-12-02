// Bake the PTV geographic base map into a static style JSON.
//
// Fetches the upstream Liberty style, applies the PTV base transform (app/lib/map-base-style.ts) and
// writes public/map-style.json, so the map renders the PTV palette on the first frame instead of
// restyling on load. Re-run (pnpm run generate:map-style) whenever the upstream Liberty style
// changes. The vector tiles still come from openfreemap; only the look becomes ours.
import { writeFile } from "node:fs/promises";
import { StyleJson, transformBaseStyle } from "@/app/lib/map-base-style";

const LIBERTY_URL = "https://tiles.openfreemap.org/styles/liberty";
const OUTPUT_PATH = "public/map-style.json";
// Node's fetch has no default timeout, so a stalled CDN connection would hang this step forever.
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
