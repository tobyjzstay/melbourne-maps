// Read the archive into the derived store (data/tram-history.sqlite).
//
//   pnpm index:trams            index everything not yet read, then stop
//   pnpm index:trams --watch    keep going, picking up blocks as the archiver writes them
//
// Safe to run repeatedly and safe to run beside the archiver: a block already in the ledger is skipped,
// and the store is WAL so the dev server can read while this writes.
import { indexArchive } from "@/app/api/tram-index";
import { hasIndexedBlocks, tramDb } from "@/app/lib/tram-db";
import { getTimestamp } from "@/app/lib/timestamp";

const WATCH_MS = Number(process.env.INDEX_WATCH_MS) || 60_000;

function summarise() {
  const db = tramDb();
  // call_row, not the call view: these need no text, and going through the view makes SQLite join five
  // dictionaries across every row to count them — 159ms against 2ms.
  const calls = db.prepare("SELECT COUNT(*) AS n FROM call_row").get() as {
    n: number;
  };
  const blocks = db.prepare("SELECT COUNT(*) AS n FROM block").get() as {
    n: number;
  };
  const stints = db
    .prepare(
      "SELECT COUNT(*) AS n, SUM(with_stops = 0) AS bare FROM sighting_row",
    )
    .get() as { n: number; bare: number | null };
  const span = db
    .prepare("SELECT MIN(at) AS lo, MAX(at) AS hi FROM call_row")
    .get() as { lo: number | null; hi: number | null };
  const local = (ms: number | null) =>
    ms == null
      ? "—"
      : new Date(ms).toLocaleString("en-AU", {
          timeZone: "Australia/Melbourne",
        });
  console.info(
    `${getTimestamp()} store: ${blocks.n} blocks, ${calls.n} calls, ${stints.n} stints ` +
      `(${stints.bare ?? 0} with no calls), ${local(span.lo)} → ${local(span.hi)}`,
  );
}

async function main() {
  const watch = process.argv.includes("--watch");
  if (!hasIndexedBlocks())
    console.info(
      `${getTimestamp()} store is empty — backfilling from the archive`,
    );
  for (;;) {
    const started = Date.now();
    const { blocks, calls, remaining } = indexArchive();
    if (blocks > 0)
      console.info(
        `${getTimestamp()} indexed ${blocks} block(s), ${calls} calls in ${(
          (Date.now() - started) /
          1000
        ).toFixed(1)}s${remaining ? `, ${remaining} left` : ""}`,
      );
    if (blocks > 0 || !watch) summarise();
    // Explicitly, because the block digests are cached with a 30-minute TTL and memory-cache holds a
    // timer per entry: the work finishes in seconds and the process would otherwise sit there for half
    // an hour waiting for them to expire.
    if (!watch) process.exit(0);
    await new Promise((resolve) => setTimeout(resolve, WATCH_MS));
  }
}

void main();
