import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { DATA_DIR } from "./gtfs-data";

/**
 * The GTFS feeds a trip might belong to, beyond the one pinned by GTFS_DATA_DIR.
 *
 * PTV renumbers trip_ids and shape_ids between releases (55% of trips survived the 8 September one), so
 * `trip_run` rows matched before a bootstrap point into a database the app no longer reads: 13,714 runs
 * resolve only in the pre-bootstrap feed.
 *
 * A fallback rather than a per-run stamp, because across all 24,527 matched runs not one trip_id exists
 * in both feeds. That's this dataset, not a guarantee (188,437 unmatched trip_ids are in both), so if a
 * third feed joins, stamp the feed on the row at build time instead.
 *
 * GTFS_ARCHIVE_DIRS: comma-separated data directories, each holding a gtfs.sqlite. Unset, the pinned
 * feed answers alone.
 */
const ARCHIVE_DIRS = (process.env.GTFS_ARCHIVE_DIRS ?? "")
  .split(",")
  .map((dir) => dir.trim())
  .filter(Boolean)
  // A feed already pinned is the one the caller has tried; don't open it twice.
  .filter((dir) => dir !== DATA_DIR);

// Read-only: these are historical feeds. A missing directory is skipped rather than thrown, so the page
// still loads without it.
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

/** Same shape as stopTimesForTrip, for a caller to fall through to when the pinned feed is empty. */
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

/** For a page that wants to say why a schedule is missing. */
export const hasArchiveFeeds = () => ARCHIVE_DIRS.length > 0;
