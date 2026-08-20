// Offline pre-builder for the tram track layout. Fetches the physical tram network
// from OSM (Overpass) once and writes it as a gzipped blob under ./data, so the
// /api/tracklayout endpoint serves it instantly at runtime instead of hitting
// Overpass on the first request. Re-run when the OSM tram network changes.
//
//   pnpm run generate:tracks
import { DATA_DIR, TRACKLAYOUT_PATH } from "@/app/api/gtfs-data";
import { buildTrackLayout, getTramTracks } from "@/app/api/osmtracks";
import { mkdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzip = promisify(zlib.gzip);
// getTramTracks already tries every Overpass endpoint (with a per-endpoint abort timeout), so one
// "attempt" here is a full sweep of the mirror list; a couple of sweeps covers transient busy-ness
// without letting the total run balloon (retries × endpoints × timeout).
const RETRIES = 2;
const RETRY_DELAY_MS = 15_000;

async function fetchWithRetry() {
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      return await getTramTracks();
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
  console.log("Fetching tram track network from Overpass…");
  const tracks = await fetchWithRetry();
  const layout = buildTrackLayout(tracks);
  const body = await gzip(JSON.stringify(layout));
  await writeFile(TRACKLAYOUT_PATH, body);
  console.log(
    `Wrote ${TRACKLAYOUT_PATH} — ${layout.ways.length} ways, ${layout.switches.length} switches, ${body.length} bytes gz`,
  );
}

// getTramTracks caches via memory-cache, whose put() schedules a ref'd expiry timer that keeps the event
// loop alive — so the process would hang after writing the layout. Exit explicitly (mirrors build-future-rail).
main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
