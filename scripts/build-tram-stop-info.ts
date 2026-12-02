// Offline builder for per-stop TramTracker detail: GetStopInformation for every StopNo in the bridge
// (app/lib/tram-stops.ts), written as a gzipped blob keyed by StopNo so the stop panel never hits
// TramTracker per request.
//
//   pnpm run generate:tram-stop-info
import { TRAM_STOP_INFO_PATH } from "@/app/api/gtfs-data";
import { getTramTrackerStopInformation } from "@/app/api/tramtracker/ws3";
import { TtStop } from "@/types/tramtracker";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gzip = promisify(zlib.gzip);
const CONCURRENCY = 6; // parallel TramTracker requests — polite but not glacial
const RETRIES = 2; // transient failures per stop before giving up on it

async function fetchWithRetry(stopNo: number): Promise<TtStop | null> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await getTramTrackerStopInformation(stopNo);
    } catch (err) {
      if (attempt >= RETRIES) {
        console.warn(`  StopNo ${stopNo} failed: ${(err as Error).message}`);
        return null;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main() {
  const stopNos = Object.keys(TRAM_STOP_MAP)
    .map(Number)
    .sort((a, b) => a - b);
  console.log(
    `Fetching TramTracker stop information for ${stopNos.length} StopNos…`,
  );

  const info: Record<string, TtStop> = {};
  let done = 0;
  let missing = 0;

  // Worker pool: cursor++ is atomic between awaits, so workers never claim the same index.
  let cursor = 0;
  const worker = async () => {
    while (cursor < stopNos.length) {
      const stopNo = stopNos[cursor++];
      const detail = await fetchWithRetry(stopNo);
      if (detail) info[String(stopNo)] = detail;
      else missing++;
      if (++done % 200 === 0) console.log(`  ${done}/${stopNos.length}…`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  const body = await gzip(JSON.stringify(info));
  await writeFile(TRAM_STOP_INFO_PATH, body);
  console.log(
    `Wrote ${TRAM_STOP_INFO_PATH} — ${Object.keys(info).length} stops (${missing} missing/unavailable), ${body.length} bytes gz`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
