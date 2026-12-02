// Offline pre-builder for the heavy-rail track network: fetches it from OSM (Overpass) once into a gzipped
// blob under ./data, so /api/rail-track never runs the slow whole-of-Victoria query at runtime. Re-run when
// the OSM rail network changes.
//
//   pnpm run generate:rail-tracks
import { DATA_DIR, RAIL_TRACK_PATH } from "@/app/api/gtfs-data";
import { buildRailLayout, getRailNetwork } from "@/app/api/osmrail";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzip = promisify(zlib.gzip);
// One attempt is already a full sweep of every Overpass mirror (getRailNetwork), so keep retries low.
const RETRIES = 2;
const RETRY_DELAY_MS = 15_000;

async function fetchWithRetry() {
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      return await getRailNetwork();
    } catch (err) {
      if (attempt === RETRIES) throw err;
      console.warn(
        `  Overpass fetch failed (attempt ${attempt}/${RETRIES}): ${err}. Retrying…`,
      );
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
  }
  throw new Error("unreachable");
}

async function main() {
  await mkdir(DATA_DIR, { recursive: true });
  console.log("Fetching rail track network from Overpass…");
  const tracks = await fetchWithRetry();
  const layout = buildRailLayout(tracks);
  const body = await gzip(JSON.stringify(layout));
  await writeFile(RAIL_TRACK_PATH, body);
  console.log(
    `Wrote ${RAIL_TRACK_PATH} — ${layout.features.length} ways, ${body.length} bytes gz`,
  );
}

// memory-cache's put() schedules a ref'd expiry timer, so the process would hang after writing.
main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
