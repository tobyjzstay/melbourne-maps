// Match every recorded run in a window and store the result (data/tram-history.sqlite, trip_run).
//
//   pnpm build:tram-runs                     the last 24 hours
//   pnpm build:tram-runs --hours 40          a longer window
//   pnpm build:tram-runs --rebuild           clear the table first
//
// The expensive pass, deliberately kept out of the request path: a day of the network is ~7,000 runs and
// each is matched both directions. Re-run it after any change to the splitting or matching logic — the
// table is a cache of a derivation, and stale rows would be worse than none.
import { buildTripRuns } from "@/app/api/tram-index";
import { tramDb } from "@/app/lib/tram-db";
import { getTimestamp } from "@/app/lib/timestamp";

async function main() {
  const args = process.argv.slice(2);
  const hours = Number(args[args.indexOf("--hours") + 1]) || 24;
  const to = Date.now();
  const from = to - hours * 3_600_000;
  if (args.includes("--rebuild")) {
    tramDb().exec("DELETE FROM trip_run");
    console.info(`${getTimestamp()} cleared trip_run`);
  }

  const started = Date.now();
  let lastLogged = 0;
  const { trams, runs } = await buildTripRuns(from, to, (done, total) => {
    if (done - lastLogged < 25 && done !== total) return;
    lastLogged = done;
    console.info(`${getTimestamp()} ${done}/${total} trams`);
  });
  console.info(
    `${getTimestamp()} built ${runs} runs across ${trams} trams in ${(
      (Date.now() - started) /
      1000
    ).toFixed(1)}s`,
  );

  const byDay = tramDb()
    .prepare(
      `SELECT service_day AS day, COUNT(*) AS runs,
              SUM(CASE WHEN trip_id IS NULL THEN 1 ELSE 0 END) AS unmatched
         FROM trip_run GROUP BY service_day ORDER BY service_day`,
    )
    .all() as { day: string; runs: number; unmatched: number }[];
  for (const row of byDay)
    console.info(
      `${getTimestamp()}   service day ${row.day || "(unmatched)"}: ${row.runs} runs, ${row.unmatched} unmatched`,
    );
  // The block digests are cached with a long TTL and memory-cache holds a timer per entry, so the process
  // would otherwise idle for half an hour after the work is done.
  process.exit(0);
}

void main();
