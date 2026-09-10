// Fill sighting_row for blocks that were indexed before sightings existed.
//
//   pnpm migrate:sightings              read every block still marked unread, then stop
//   pnpm migrate:sightings --limit 200  do 200 and stop, so a long backfill can be watched
//
// The calls in those blocks are already in the store and are not touched. What is missing is the other
// half of what a block says: which trams TramTracker answered for at all. See sighting_row in tram-db.ts.
//
// Resumable and safe to re-run. The worklist is `block.sightings < 0` and each block sets its own count
// inside the same transaction that writes its rows, so an interrupted run loses nothing and repeats
// nothing — which matters here more than for calls, because extending a stint is an increment and a
// block read twice would count its scans twice.
//
// Safe to run beside the archiver and the indexer: WAL, one block per transaction.
import { interner, mergeSightings } from "@/app/api/tram-index";
import { sightingsInBlock } from "@/app/api/tram-history";
import { getTimestamp } from "@/app/lib/timestamp";
import { tramDb } from "@/app/lib/tram-db";

function main() {
  const db = tramDb();
  const limitAt = process.argv.indexOf("--limit");
  const limit =
    limitAt >= 0 ? Number(process.argv[limitAt + 1]) || Infinity : Infinity;

  // Oldest first, the order the archiver wrote them. Stints are extended by proximity in time rather
  // than by arrival order, so this is not strictly required — but it keeps the store's growth readable
  // if the run is watched, and matches how indexArchive reads.
  const pending = db
    .prepare(
      "SELECT path FROM block WHERE sightings < 0 ORDER BY opened_at LIMIT ?",
    )
    .all(Number.isFinite(limit) ? limit : -1) as { path: string }[];

  const outstanding = (
    db
      .prepare("SELECT COUNT(*) AS n FROM block WHERE sightings < 0")
      .get() as { n: number }
  ).n;
  if (outstanding === 0) {
    console.info(`${getTimestamp()} nothing to backfill — every block is read`);
    return;
  }
  console.info(
    `${getTimestamp()} backfilling ${pending.length} of ${outstanding} block(s)`,
  );

  // AND sightings < 0 makes the update the claim: two of these running at once, or one racing the
  // indexer, then have exactly one of them do the work. A stint's scan count is an increment, so a block
  // counted twice would inflate it — the same reason indexBlock claims its ledger row up front.
  const claim = db.prepare(
    "UPDATE block SET sightings = ? WHERE path = ? AND sightings < 0",
  );
  const started = Date.now();
  let done = 0;
  let rows = 0;
  let empty = 0;
  for (const block of pending) {
    const sightings = sightingsInBlock(block.path);
    // A block can honestly contribute nothing: the archiver polls the feeds every 30s and TramTracker
    // every 120s, so a block cut around a restart holds GTFS-R frames and no fleet scan. Marked 0 rather
    // than left pending either way — including if it is half-written and did not read at all — or every
    // later run would try it again forever.
    if (sightings.length === 0) empty++;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (claim.run(sightings.length, block.path).changes === 0) {
        db.exec("ROLLBACK");
        continue;
      }
      mergeSightings(db, sightings, interner(db));
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    rows += sightings.length;
    if (++done % 100 === 0)
      console.info(
        `${getTimestamp()}   ${done}/${pending.length} blocks, ${rows} sightings`,
      );
  }

  const stints = db
    .prepare(
      "SELECT COUNT(*) AS n, SUM(scans) AS scans, SUM(with_stops = 0) AS bare FROM sighting_row",
    )
    .get() as { n: number; scans: number | null; bare: number | null };
  const trams = db
    .prepare("SELECT COUNT(DISTINCT vehicle_no) AS n FROM sighting_row")
    .get() as { n: number };
  console.info(
    `${getTimestamp()} read ${done} block(s) in ${((Date.now() - started) / 1000).toFixed(1)}s` +
      `${empty ? `, ${empty} with no fleet scan in them` : ""}`,
  );
  console.info(
    `${getTimestamp()} store: ${stints.n} stints over ${trams.n} trams, ${stints.scans ?? 0} scans, ` +
      `${stints.bare ?? 0} stints with no calls at all`,
  );
  const left = (
    db
      .prepare("SELECT COUNT(*) AS n FROM block WHERE sightings < 0")
      .get() as { n: number }
  ).n;
  if (left) console.info(`${getTimestamp()} ${left} block(s) still to read`);
  // The block digests are cached with a 30-minute TTL and memory-cache holds a timer per entry, so the
  // process would otherwise sit idle waiting for them to expire. Same reason as index-trams.
  process.exit(0);
}

main();
