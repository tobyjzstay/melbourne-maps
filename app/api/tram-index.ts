import {
  blocksFor,
  callsInBlock,
  recordCall,
  VISIT_GAP_MS,
  type HistoryStop,
  type TramHistory,
} from "@/app/api/tram-history";
import { indexedBlocks, tramDb } from "@/app/lib/tram-db";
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

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";

/** Every archive block on disk, oldest first — the name is the instant it opened. */
export function allBlocks(): { path: string; openedAt: number }[] {
  if (!fs.existsSync(ARCHIVE_DIR)) return [];
  const out: { path: string; openedAt: number }[] = [];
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
  id: number;
  stopId: string;
  routeNo: string;
  at: number;
  heardAt: number;
  source: string;
  headboard: string;
  headsign: string;
  up: number | null;
  tentative: number;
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
 * Read one block into the store. Returns how many calls it contributed.
 *
 * Everything the block says about a (tram, route, stop) is merged against what the table already holds
 * for that key, so a block landing after its neighbours still refines rather than duplicates. The whole
 * block is one transaction: a half-indexed block would be worse than an unindexed one, since the ledger
 * is what stops it being read twice.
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
  const insert = db.prepare(
    `INSERT INTO call (vehicle_no, route_no, stop_id, at, heard_at, source, headboard, headsign, up, tentative)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const update = db.prepare(
    `UPDATE call SET at = ?, heard_at = ?, source = ?, headboard = ?, headsign = ?, up = ?, tentative = 0
      WHERE id = ?`,
  );

  db.exec("BEGIN");
  try {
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
      const added = working.length > before.length ? working[working.length - 1] : null;
      if (added)
        insert.run(
          call.vehicleNo,
          call.routeNo,
          call.stopId,
          added.at,
          added.heardAt,
          added.source,
          added.headboard,
          added.headsign,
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
            row.source,
            row.headboard,
            row.headsign,
            row.up == null ? null : row.up ? 1 : 0,
            row.id,
          );
        });
    }
    db.prepare(
      "INSERT OR REPLACE INTO block (path, opened_at, indexed_at, calls) VALUES (?, ?, ?, ?)",
    ).run(file, openedAt, Date.now(), calls.length);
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
  const openedAt = new Map(allBlocks().map((block) => [block.path, block.openedAt]));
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
): Promise<{ trams: number; runs: number }> {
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
