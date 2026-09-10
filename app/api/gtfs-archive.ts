import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { DATA_DIR } from "./gtfs-data";

/**
 * The GTFS feeds a trip might belong to, beyond the one pinned by GTFS_DATA_DIR.
 *
 * PTV renumbers trip_ids and shape_ids between feed releases — of the trips in the feed we held before
 * 8 September, only 55% survived into the next one — so `trip_run` rows matched before a bootstrap point
 * into a database the running app no longer reads. Measured on this store: 13,714 runs resolve only in
 * the pre-bootstrap feed and 10,813 only in the current one. The visible symptom was the vehicle page's
 * chart drawing a run's recorded stops with no schedule beside them to judge early or late against,
 * for every run from 8 September on.
 *
 * A fallback rather than a per-run stamp, because the ids say which feed they came from unambiguously:
 * across all 24,527 matched runs, NOT ONE trip_id exists in both feeds. That is a property of this
 * dataset, not a guarantee — 188,437 trip_ids do appear in both, they just aren't ones we matched — so
 * if a third feed ever joins, stamp the feed on the row at build time instead of guessing here.
 *
 * Set GTFS_ARCHIVE_DIRS to a comma-separated list of data directories (each holding a gtfs.sqlite).
 * Unset, nothing changes and the pinned feed answers alone.
 */
const ARCHIVE_DIRS = (process.env.GTFS_ARCHIVE_DIRS ?? "")
  .split(",")
  .map((dir) => dir.trim())
  .filter(Boolean)
  // A feed already pinned is the one the caller has tried; don't open it twice.
  .filter((dir) => dir !== DATA_DIR);

// Opened once and kept, like the pinned feed. Read-only: these are historical feeds and nothing should
// be able to write to them. A directory that isn't there is skipped rather than throwing — an archive
// feed is a nicety, and the page it serves must still load without one.
const holder = globalThis as unknown as {
  __gtfsArchiveDbs?: DatabaseSync[];
};
function archives(): DatabaseSync[] {
  holder.__gtfsArchiveDbs ??= ARCHIVE_DIRS.flatMap((dir) => {
    try {
      return [new DatabaseSync(join(dir, "gtfs.sqlite"), { readOnly: true })];
    } catch {
      return [];
    }
  });
  return holder.__gtfsArchiveDbs;
}

/** The trip's calls from whichever archived feed has it, or [] if none does. Same shape as
 *  stopTimesForTrip, so a caller can fall through to this when the pinned feed comes back empty. */
export function stopTimesForTripInArchives(
  tripId: string,
): { stopId: string; time: string }[] {
  for (const db of archives()) {
    const rows = db
      .prepare(
        `SELECT stop_id, COALESCE(departure_time, arrival_time) AS t
           FROM stop_times WHERE trip_id = ? ORDER BY stop_sequence`,
      )
      .all(tripId) as { stop_id: string; t: string | null }[];
    if (rows.length > 0)
      return rows.flatMap((row) =>
        row.t ? [{ stopId: row.stop_id, time: row.t }] : [],
      );
  }
  return [];
}

/** Whether any archive feed is configured — for a page that wants to say why a schedule is missing. */
export const hasArchiveFeeds = () => ARCHIVE_DIRS.length > 0;
