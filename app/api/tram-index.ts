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
import cache from "memory-cache";
import fs from "node:fs";
import path from "node:path";

// Reading the archive into the derived store, one block at a time and only once.
//
// The merge is the reason this isn't a plain insert. A call is refined across blocks — TramTracker keeps
// re-predicting a stop for the whole approach, from both endpoints, and what we want to keep is the last
// word before the tram passed. So each incoming mention either JOINS a call already in the table or opens
// a new one, by exactly the rule the in-memory read used (recordCall): nearest call within VISIT_GAP_MS,
// last heard wins, a clock reading may open a call but never overwrite one.
//
// Blocks are indexed in the order they were written, because that rule depends on it. A block already in
// `block` is skipped, which makes this safe to run repeatedly, on a schedule, or beside the archiver.
//
// Sightings ride along on the same pass, by the same shape of rule — see mergeSightings. They are what a
// block says about trams the calls cannot describe, so they come out of the same parse rather than a
// second one.

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";

/** Every archive block on disk, oldest first — the name is the instant it opened. */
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

/** A call as SQLite hands it back: booleans are integers, and the row carries its own id. */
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

/** The same call in the shape the merge rule works in. */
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
 * How long a silence ends a tram's stint on a route.
 *
 * Measured, not chosen: over 47,960 gaps between consecutive fleet scans naming the same (tram, route)
 * on 2026-09-09, 46,612 were within the 2.5-minute scan interval and another 1,278 within 5 minutes (a
 * scan missed). Then a floor — ONE gap in the whole day fell between 5 and 10 minutes — and above 10
 * minutes, 70: a tram signed off, changed route, or finished for the night. Ten minutes is five missed
 * scans, and sits in the floor, so it can neither cut a stint in half nor join two.
 */
export const SIGHTING_GAP_MS = 10 * 60_000;

/** Interns a string into text_value, returning its id. */
type Intern = (value: string) => number;

/**
 * The service day an instant falls in, YYYYMMDD, as a tram day rather than a calendar one.
 *
 * 03:00 Melbourne is the boundary, so 02:00 belongs to the night before and 04:00 to the morning after.
 * Offsetting UTC by 7 hours (+10 for AEST, less the 3) puts the day break on midnight, which is what
 * toISOString then reads off. The same rule the debug/vehicle route groups calls by, written the same
 * way — and AEST-only in both places, so it is an hour out for the DST half of the year.
 */
export function serviceDayOf(at: number): string {
  return new Date(at + 7 * 3_600_000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");
}

/**
 * Merge one scan's worth of sightings into the store, extending stints rather than inserting rows.
 *
 * Symmetric in time — it looks for a stint the scan falls within GAP of on EITHER side, not just before —
 * because blocks are not always read in order: indexWindow reads whatever a page asked for. Extending
 * backwards is then the same operation as extending forwards.
 *
 * The service day is part of the key, so a stint never straddles 03:00. Without it the fleet endpoint's
 * habit of naming a parked tram's last route all night ran three days of tram 6030 together.
 *
 * The stint's up/headboard/at_layover are the LAST scan's word, so an out-of-order read of an older scan
 * must not overwrite them; that is what the CASE guards do.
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

/** Turn strings into text_value ids, remembering what it has already looked up.
 *
 *  The map's lifetime is one call, which is the right one: long enough that a block's ~2,000 mentions of
 *  "96" cost one lookup, short enough that it cannot go stale against the table. */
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
 * Read one block into the store — its calls and its sightings both. Returns how many calls it contributed.
 *
 * Everything the block says about a (tram, route, stop) is merged against what the table already holds
 * for that key, so a block landing after its neighbours still refines rather than duplicates. The whole
 * block is one transaction: a half-indexed block would be worse than an unindexed one, since the ledger
 * is what stops it being read twice.
 *
 * Returns 0 without doing anything if the block was already in the ledger, which is what makes the
 * sighting counts honest: extending a stint is an increment, not a merge, so a block read twice would
 * count its scans twice. The backfill has the same guard in block.sightings.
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
  // Writers go to call_row, not the call view: a SQLite view is read-only. The five text columns are
  // keys into text_value, so each string is turned into its id first — inserting the string if this is
  // the first time it has been seen.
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

  // BEGIN IMMEDIATE, and the ledger row claimed before any work: the dev server indexes on demand (see
  // indexWindow) while pnpm index:trams runs on a timer, so both can find the same fresh block pending.
  // Merging its calls twice is harmless — they merge by key — but a stint's scan count is an INCREMENT,
  // and would come out doubled. Taking the write lock up front makes the claim the thing that decides.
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
      // recordCall decides; the table is then made to agree with what it decided. Putting the rows we
      // already have through the same function is what keeps ONE rule for the merge instead of two.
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
 * Index every block not already read. Returns what it did.
 *
 * `limit` bounds one pass so a backfill can be watched rather than waited on; without it, everything
 * outstanding is read.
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
 * Every tram the store saw between `from` and `to`, with the stops it was predicted at.
 *
 * The same answer readTramHistoryFromBlocks gives, from a table instead of 300 compressed blocks. The
 * window is indexed first, so a page asking for "up to now" picks up whatever the archiver has written
 * since the last read — the store stays current without anything having to remember to refresh it.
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
 * The archive as it stood AT an instant: every call we had HEARD by `at`, for runs active in the window
 * before it.
 *
 * The single accessor for "what did we know then", shared by the replayed sweep and the debug pages so
 * they cannot describe one moment differently. The distinction it exists for is between the two times a
 * call carries: `heard_at`, when TramTracker told us, and `at`, the minute it predicted. Filtering on the
 * PREDICTED time — which is what readTramHistory does, and what a window over recorded history wants —
 * silently drops every prediction about the future, so a replay built from it saw a tram's run only up to
 * the instant and nothing ahead of it. Tram 2075's stop timeline lost its whole forward half that way:
 * 52 stops, the last of them 30 seconds before the instant.
 *
 * There is no upper bound on the predicted time for the same reason. A tram told us at 19:59 where it
 * would be at 20:06, and at 20:01 that is exactly what we knew.
 *
 * One loss is unavoidable and worth stating: `call` keeps the LAST word about each stop, so a stop whose
 * final prediction arrived after `at` is absent here rather than showing the earlier one we did have.
 * The store cannot answer otherwise, and a stop we are unsure of is better dropped than back-dated.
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
 * Build the trip rows for a window and store them.
 *
 * This is the expensive pass — every run in the window is matched, twice over (both directions), and a
 * day of the network is around 7,000 of them. It is kept out of the request path entirely: the table it
 * writes is what the fleet-wide view reads, and rebuilding is a deliberate act (pnpm build:tram-runs)
 * rather than something a page can trigger by being opened.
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
