import { registerCache } from "@/app/api/memory-report";
import {
  blocksFor,
  callsInBlock,
  recordCall,
  sightingsInBlock,
  VISIT_GAP_MS,
  type HistoryStop,
  type Sighting,
  type TramHistory,
} from "@/app/api/tram-history";
import { indexedBlocks, tramDb } from "@/app/lib/tram-db";
import type { DatabaseSync } from "node:sqlite";
import { cache } from "@/app/api/shared-cache";
import fs from "node:fs";
import path from "node:path";

// Reading the archive into the derived store, one block at a time and only once.
//
// Not a plain insert: TramTracker re-predicts a stop for the whole approach, so each mention either joins a
// call already in the table or opens a new one, by the same rule as the in-memory read (recordCall). Blocks
// are indexed in write order because that rule depends on it; an already-indexed block is skipped, so this is
// safe to run repeatedly or beside the archiver. Sightings come out of the same parse (see mergeSightings).

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";

/** Every archive block on disk, oldest first; the file name is the instant it opened. */
export function allBlocks(): { openedAt: number; path: string }[] {
  if (!fs.existsSync(ARCHIVE_DIR)) return [];
  const out: { openedAt: number; path: string }[] = [];
  for (const day of fs.readdirSync(ARCHIVE_DIR).sort()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    for (const file of fs.readdirSync(path.join(ARCHIVE_DIR, day)).sort()) {
      if (!file.endsWith(".zst")) continue;
      const openedAt = Date.parse(
        file
          .replace(".zst", "")
          .replace(
            /^(\d{4}-\d{2}-\d{2}T\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/,
            "$1:$2:$3.$4Z",
          ),
      );
      if (!Number.isNaN(openedAt))
        out.push({ path: path.join(ARCHIVE_DIR, day, file), openedAt });
    }
  }
  return out.sort((a, b) => a.openedAt - b.openedAt);
}

/** Booleans are integers, and the row carries its own id. */
type StoredCall = {
  at: number;
  headboard: string;
  headsign: string;
  heardAt: number;
  id: number;
  routeNo: string;
  source: string;
  stopId: string;
  tentative: number;
  up: number | null;
};

const asStop = (row: StoredCall): HistoryStop & { id: number } => ({
  id: row.id,
  stopId: row.stopId,
  routeNo: row.routeNo,
  at: row.at,
  heardAt: row.heardAt,
  source: row.source === "plan" ? "plan" : "board",
  headboard: row.headboard,
  headsign: row.headsign,
  up: row.up == null ? null : row.up === 1,
  tentative: row.tentative === 1,
});

/**
 * How long a silence ends a tram's stint on a route. Measured over 47,960 gaps between fleet scans naming the
 * same (tram, route) on 2026-09-09: 46,612 within the 2.5-minute scan interval, 1,278 within 5 (a missed
 * scan), one between 5 and 10, then 70 above 10 (signed off, changed route). Ten minutes sits in that floor.
 */
export const SIGHTING_GAP_MS = 10 * 60_000;

type Intern = (value: string) => number;

/**
 * The service day an instant falls in, YYYYMMDD, with the break at 03:00 Melbourne: +7 hours (AEST's +10,
 * less 3) moves it onto UTC midnight. AEST-only, so an hour out during DST.
 */
export function serviceDayOf(at: number): string {
  return new Date(at + 7 * 3_600_000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");
}

/**
 * Merge one scan's sightings into the store, extending stints rather than inserting rows.
 *
 * Looks for a stint within the gap on either side, because indexWindow reads blocks out of order. The service
 * day is in the key so a stint never straddles 03:00 (the fleet endpoint names a parked tram's last route all
 * night, which ran three days of tram 6030 together). The stint's up/headboard/at_layover are the latest
 * scan's word; the CASE guards stop an older scan overwriting them.
 */
export function mergeSightings(
  db: DatabaseSync,
  sightings: Sighting[],
  intern: Intern,
): void {
  const near = db.prepare(
    `SELECT id FROM sighting_row
      WHERE vehicle_no = ? AND route_no = ? AND day = ? AND last_at >= ? AND first_at <= ?
      ORDER BY ABS(last_at - ?) LIMIT 1`,
  );
  const insert = db.prepare(
    `INSERT INTO sighting_row (vehicle_no, route_no, day, first_at, last_at, scans, with_stops,
       up, headboard, at_layover)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  );
  const extend = db.prepare(
    `UPDATE sighting_row
        SET first_at = MIN(first_at, ?), last_at = MAX(last_at, ?),
            scans = scans + 1, with_stops = with_stops + ?,
            up         = CASE WHEN ? >= last_at THEN ? ELSE up END,
            headboard  = CASE WHEN ? >= last_at THEN ? ELSE headboard END,
            at_layover = CASE WHEN ? >= last_at THEN ? ELSE at_layover END
      WHERE id = ?`,
  );

  for (const sighting of sightings) {
    const routeNo = intern(sighting.routeNo);
    const up = sighting.up == null ? null : sighting.up ? 1 : 0;
    const headboard = intern(sighting.headboard);
    const atLayover = sighting.atLayover ? 1 : 0;
    const withStops = sighting.withStops ? 1 : 0;
    const day = serviceDayOf(sighting.at);
    const hit = near.get(
      sighting.vehicleNo,
      routeNo,
      day,
      sighting.at - SIGHTING_GAP_MS,
      sighting.at + SIGHTING_GAP_MS,
      sighting.at,
    ) as { id: number } | undefined;
    if (hit)
      extend.run(
        sighting.at,
        sighting.at,
        withStops,
        sighting.at,
        up,
        sighting.at,
        headboard,
        sighting.at,
        atLayover,
        hit.id,
      );
    else
      insert.run(
        sighting.vehicleNo,
        routeNo,
        day,
        sighting.at,
        sighting.at,
        withStops,
        up,
        headboard,
        atLayover,
      );
  }
}

/** The cache lives for one call: a block's ~2,000 mentions of "96" cost one lookup, and it can't go stale
 *  against the table. */
export function interner(db: DatabaseSync): Intern {
  const findText = db.prepare("SELECT id FROM text_value WHERE value = ?");
  const addText = db.prepare("INSERT INTO text_value (value) VALUES (?)");
  const interned = new Map<string, number>();
  return (value: string): number => {
    const hit = interned.get(value);
    if (hit !== undefined) return hit;
    const row = findText.get(value) as { id: number } | undefined;
    const id = row ? row.id : Number(addText.run(value).lastInsertRowid);
    interned.set(value, id);
    return id;
  };
}

/**
 * Read one block's calls and sightings into the store; returns how many calls it contributed. Each call
 * merges against what the table already holds for its (tram, route, stop), so a block landing after its
 * neighbours refines rather than duplicates. One transaction, since the ledger is what stops a block being
 * read twice. Returns 0 for a block already in the ledger: a stint's scan count is an increment, so a re-read
 * would double it.
 */
export function indexBlock(file: string, openedAt: number): number {
  const db = tramDb();
  const calls = callsInBlock(file);
  const near = db.prepare(
    `SELECT id, at, heard_at AS heardAt, source, headboard, headsign, up, tentative,
            stop_id AS stopId, route_no AS routeNo
       FROM call
      WHERE vehicle_no = ? AND route_no = ? AND stop_id = ?
        AND at BETWEEN ? AND ?`,
  );
  // Writes go to call_row (the call view is read-only), whose text columns are text_value ids.
  const intern = interner(db);
  const sightings = sightingsInBlock(file);

  const insert = db.prepare(
    `INSERT INTO call_row (vehicle_no, route_no, stop_id, at, heard_at, source, headboard, headsign, up, tentative)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE call_row SET at = ?, heard_at = ?, source = ?, headboard = ?, headsign = ?, up = ?, tentative = 0
      WHERE id = ?`,
  );

  // BEGIN IMMEDIATE and claim the ledger row before any work: the dev server (indexWindow) and pnpm
  // index:trams can both find the same fresh block pending, and a stint's scan count is an increment that
  // would come out doubled.
  db.exec("BEGIN IMMEDIATE");
  try {
    const claim = db
      .prepare(
        `INSERT INTO block (path, opened_at, indexed_at, calls, sightings) VALUES (?, ?, ?, 0, 0)
         ON CONFLICT (path) DO NOTHING`,
      )
      .run(file, openedAt, Date.now());
    if (claim.changes === 0) {
      db.exec("ROLLBACK");
      return 0;
    }
    for (const call of calls) {
      const existing = near.all(
        call.vehicleNo,
        call.routeNo,
        call.stopId,
        call.at - VISIT_GAP_MS,
        call.at + VISIT_GAP_MS,
      ) as StoredCall[];
      // Existing rows go through recordCall too, so there is one merge rule, and the table is made to agree
      // with it.
      const before = existing.map(asStop);
      const working = before.map((row) => ({ ...row }));
      recordCall(
        working as HistoryStop[],
        {
          stopId: call.stopId,
          at: call.at,
          heardAt: call.heardAt,
          routeNo: call.routeNo,
          source: call.source,
          headboard: call.headboard,
          headsign: call.headsign,
          up: call.up,
          tentative: call.tentative,
        },
        call.tentative,
      );
      const added =
        working.length > before.length ? working[working.length - 1] : null;
      if (added)
        insert.run(
          call.vehicleNo,
          intern(call.routeNo),
          intern(call.stopId),
          added.at,
          added.heardAt,
          intern(added.source),
          intern(added.headboard),
          intern(added.headsign),
          added.up == null ? null : added.up ? 1 : 0,
          added.tentative ? 1 : 0,
        );
      else
        working.forEach((row, index) => {
          const was = before[index];
          if (row.at === was.at && row.heardAt === was.heardAt) return;
          update.run(
            row.at,
            row.heardAt,
            intern(row.source),
            intern(row.headboard),
            intern(row.headsign),
            row.up == null ? null : row.up ? 1 : 0,
            row.id,
          );
        });
    }
    mergeSightings(db, sightings, intern);
    db.prepare("UPDATE block SET calls = ?, sightings = ? WHERE path = ?").run(
      calls.length,
      sightings.length,
      file,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return calls.length;
}

/**
 * Index every block not already read. `limit` bounds one pass so a backfill can be watched.
 */
export function indexArchive(limit = Infinity): {
  blocks: number;
  calls: number;
  remaining: number;
} {
  const done = indexedBlocks();
  const pending = allBlocks().filter((block) => !done.has(block.path));
  let blocks = 0;
  let calls = 0;
  for (const block of pending.slice(0, limit)) {
    try {
      calls += indexBlock(block.path, block.openedAt);
      blocks++;
    } catch {
      // A half-written block is history we don't have, not a reason to stop the pass. It stays out of
      // the ledger, so the next run tries it again once the archiver has finished it.
    }
  }
  return { blocks, calls, remaining: pending.length - blocks };
}

/** Index whatever the archive has for a window that isn't in the store yet. */
export function indexWindow(from: number, to: number): number {
  const done = indexedBlocks();
  const pending = blocksFor(from, to).filter((file) => !done.has(file));
  if (pending.length === 0) return 0;
  const openedAt = new Map(
    allBlocks().map((block) => [block.path, block.openedAt]),
  );
  let blocks = 0;
  for (const file of pending)
    try {
      indexBlock(file, openedAt.get(file) ?? Date.now());
      blocks++;
    } catch {
      // See indexArchive.
    }
  return blocks;
}

/**
 * Every tram the store saw between `from` and `to`; the same answer as readTramHistoryFromBlocks from a table
 * instead of ~300 compressed blocks. The window is indexed first, so a read picks up whatever the archiver
 * has written since.
 */
export function readTramHistory(
  from: number,
  to: number,
): Map<number, TramHistory> {
  const key = `tram-history:v6:${Math.floor(from / 60_000)}:${Math.floor(to / 60_000)}`;
  const hit = cache.get(key) as Map<number, TramHistory> | null;
  if (hit) return hit;

  indexWindow(from, to);
  const rows = tramDb()
    .prepare(
      `SELECT vehicle_no AS vehicleNo, route_no AS routeNo, stop_id AS stopId,
              at, heard_at AS heardAt, source, headboard, headsign, up, tentative
         FROM call
        WHERE at BETWEEN ? AND ?
        ORDER BY heard_at, at`,
    )
    .all(from, to) as (StoredCall & { vehicleNo: number })[];

  const out = new Map<number, TramHistory>();
  for (const row of rows) {
    let tram = out.get(row.vehicleNo);
    if (!tram) {
      tram = { vehicleNo: row.vehicleNo, routes: [], stops: [] };
      out.set(row.vehicleNo, tram);
    }
    if (row.routeNo && !tram.routes.includes(row.routeNo))
      tram.routes.push(row.routeNo);
    const { id, ...stop } = asStop(row as StoredCall);
    void id;
    tram.stops.push(stop);
  }
  cache.put(key, out, 30_000);
  return out;
}

/**
 * The archive as it stood at an instant: every call heard by `at`, for runs active in the window before it.
 * One accessor so no two readers describe one moment differently.
 *
 * Filters on heard_at, not the predicted `at` (as readTramHistory does): that dropped every prediction about
 * the future, so tram 2075's replayed timeline lost its whole forward half. No upper bound on `at` for the
 * same reason.
 *
 * `call` keeps only the last word per stop, so a stop whose final prediction arrived after `at` is absent
 * rather than showing the earlier one.
 */
export function readTramHistoryAsAt(
  at: number,
  windowMs: number,
): Map<number, TramHistory> {
  const from = at - windowMs;
  const key = `tram-history-as-at:v1:${Math.floor(from / 60_000)}:${Math.floor(at / 60_000)}`;
  const hit = cache.get(key) as Map<number, TramHistory> | null;
  if (hit) return hit;

  indexWindow(from, at);
  const rows = tramDb()
    .prepare(
      `SELECT vehicle_no AS vehicleNo, route_no AS routeNo, stop_id AS stopId,
              at, heard_at AS heardAt, source, headboard, headsign, up, tentative
         FROM call
        WHERE heard_at <= ? AND at >= ?
        ORDER BY heard_at, at`,
    )
    .all(at, from) as (StoredCall & { vehicleNo: number })[];

  const out = new Map<number, TramHistory>();
  for (const row of rows) {
    let tram = out.get(row.vehicleNo);
    if (!tram) {
      tram = { vehicleNo: row.vehicleNo, routes: [], stops: [] };
      out.set(row.vehicleNo, tram);
    }
    if (row.routeNo && !tram.routes.includes(row.routeNo))
      tram.routes.push(row.routeNo);
    const { id, ...stop } = asStop(row as StoredCall);
    void id;
    tram.stops.push(stop);
  }
  cache.put(key, out, 30_000);
  return out;
}

/**
 * Build and store the trip rows for a window. The expensive pass (~7,000 runs a network day, each matched in
 * both directions), so it stays out of the request path: run it with pnpm build:tram-runs.
 */
export async function buildTripRuns(
  from: number,
  to: number,
  onProgress?: (done: number, total: number) => void,
): Promise<{ runs: number; trams: number }> {
  const { tripRowBuilder } = await import("@/app/api/tram-trips");
  const history = readTramHistory(from, to);
  const buildRows = await tripRowBuilder();
  const db = tramDb();
  const upsert = db.prepare(
    `INSERT INTO trip_run (vehicle_no, route_no, service_day, from_at, to_at, stops, segments,
       tt_headboard, tt_headsign, up, trip_id, shape_id, gtfs_headboard, gtfs_headsign,
       via, tier, score, delta_ms, first_stop, last_stop, out_of_order, built_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (vehicle_no, from_at) DO UPDATE SET
       route_no = excluded.route_no, service_day = excluded.service_day, to_at = excluded.to_at,
       stops = excluded.stops, segments = excluded.segments, tt_headboard = excluded.tt_headboard,
       tt_headsign = excluded.tt_headsign, up = excluded.up, trip_id = excluded.trip_id,
       shape_id = excluded.shape_id, gtfs_headboard = excluded.gtfs_headboard,
       gtfs_headsign = excluded.gtfs_headsign, via = excluded.via, tier = excluded.tier,
       score = excluded.score, delta_ms = excluded.delta_ms, first_stop = excluded.first_stop,
       last_stop = excluded.last_stop, out_of_order = excluded.out_of_order, built_at = excluded.built_at`,
  );

  let runs = 0;
  let done = 0;
  const now = Date.now();
  for (const [vehicleNo, tram] of history) {
    const rows = buildRows(tram.stops);
    db.exec("BEGIN");
    try {
      for (const row of rows) {
        upsert.run(
          vehicleNo,
          row.routeNo,
          row.serviceDay,
          row.startAt,
          row.endAt,
          row.stops.length,
          row.segments,
          row.ttHeadboard,
          row.ttHeadsign,
          row.up == null ? null : row.up ? 1 : 0,
          row.tripId,
          row.shapeId,
          row.gtfsHeadboard,
          row.destination,
          row.via,
          row.tier,
          row.score,
          row.deltaMs,
          row.stops[0]?.name ?? "",
          row.stops[row.stops.length - 1]?.name ?? "",
          row.outOfOrder,
          now,
        );
        runs++;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    onProgress?.(++done, history.size);
  }
  return { trams: history.size, runs };
}

// Sizes for /api/debug/memory.
registerCache("tram-index", cache);
