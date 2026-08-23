// Offline pre-builder for the heavy-rail track network. Fetches the Victorian rail
// network from OSM (Overpass) once and writes it as a gzipped blob under ./data, so the
// /api/rail-track endpoint serves it instantly at runtime instead of hitting Overpass
// on the first request (a slow whole-of-Victoria query). Re-run when the OSM rail network changes.
//
//   pnpm run generate:rail-tracks
import { DATA_DIR, RAIL_TRACK_PATH } from "@/app/api/gtfs-data";
import { buildRailLayout, getRailNetwork } from "@/app/api/osmrail";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzip = promisify(zlib.gzip);
// getRailNetwork already tries every Overpass endpoint (with a per-endpoint abort timeout), so one
// "attempt" here is a full sweep of the mirror list; a couple of sweeps covers transient busy-ness
// without letting the total run balloon (retries × endpoints × timeout).
const RETRIES = 2;
const RETRY_DELAY_MS = 15_000;

async function fetchWithRetry() {
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      return await getRailNetwork();
    } catch (err) {
      if (attempt === RETRIES) throw err;
      // Public Overpass is frequently busy; back off and retry the whole endpoint sweep.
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

// getRailNetwork caches via memory-cache, whose put() schedules a ref'd expiry timer that keeps the event
// loop alive — so the process would hang after writing the layout. Exit explicitly (mirrors build-tram-tracks).
main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
