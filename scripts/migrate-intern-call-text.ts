/**
 * Intern `call`'s five text columns into one string dictionary.
 *
 * The table stores 1.07M rows of text drawn from tiny alphabets — 67 distinct headsigns repeated at
 * 14.4 characters a row is 15.5 MB on its own, and `source` spends 4.4 MB saying one of two words.
 * Replacing each with a small integer key into a shared `text_value` table removes that repetition;
 * the four indexes shrink with it, since three of them lead with an interned column.
 *
 * The table becomes `call_row` (integer keys) and `call` becomes a VIEW that joins the dictionary back,
 * with the original column names, order and types. Every existing SELECT — including whatever anyone
 * types into /debug/sql — keeps working untouched. Only the two writers in app/api/tram-index.ts have
 * to change, because a SQLite view is not writable.
 *
 * Runs on a COPY and verifies before anything is swapped: the whole point is that this is a lossless
 * re-encoding, so it is made to prove it row by row rather than asserted. `''` is interned as a value
 * like any other — 118,538 rows carry an empty headsign and it is a real value, not a missing one.
 *
 *   pnpm tsx scripts/migrate-intern-call-text.ts <source.sqlite> <out.sqlite>
 */
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";

const [, , sourcePath, outPath] = process.argv;
if (!sourcePath || !outPath) {
  console.error(
    "usage: migrate-intern-call-text.ts <source.sqlite> <out.sqlite>",
  );
  process.exit(1);
}

const TEXT_COLUMNS = [
  "route_no",
  "stop_id",
  "source",
  "headboard",
  "headsign",
] as const;

fs.copyFileSync(sourcePath, outPath);
for (const suffix of ["-wal", "-shm"])
  fs.rmSync(outPath + suffix, { force: true });
const db = new DatabaseSync(outPath);

const started = Date.now();
const before = db.prepare("SELECT COUNT(*) AS n FROM call").get() as {
  n: number;
};
console.info(`source: ${before.n.toLocaleString()} calls`);

db.exec("PRAGMA foreign_keys = OFF");
db.exec("BEGIN");

db.exec(`
  CREATE TABLE text_value (
    id    INTEGER PRIMARY KEY,
    value TEXT NOT NULL UNIQUE
  );
  -- One dictionary for all five columns rather than five: they overlap (a route_no and a headboard are
  -- often the same string), the whole thing is under 2,000 rows, and one table is one thing to keep.
  INSERT INTO text_value (value)
    ${TEXT_COLUMNS.map((c) => `SELECT DISTINCT ${c} FROM call`).join("\n    UNION ")};

  CREATE TABLE call_row (
    id         INTEGER PRIMARY KEY,
    vehicle_no INTEGER NOT NULL,
    route_no   INTEGER NOT NULL REFERENCES text_value(id),
    stop_id    INTEGER NOT NULL REFERENCES text_value(id),
    at         INTEGER NOT NULL,
    heard_at   INTEGER NOT NULL,
    source     INTEGER NOT NULL REFERENCES text_value(id),
    headboard  INTEGER NOT NULL REFERENCES text_value(id),
    headsign   INTEGER NOT NULL REFERENCES text_value(id),
    up         INTEGER,
    tentative  INTEGER NOT NULL DEFAULT 0
  );

  INSERT INTO call_row (id, vehicle_no, route_no, stop_id, at, heard_at, source, headboard, headsign, up, tentative)
    SELECT c.id, c.vehicle_no, r.id, s.id, c.at, c.heard_at, src.id, hb.id, hs.id, c.up, c.tentative
      FROM call c
      JOIN text_value r   ON r.value   = c.route_no
      JOIN text_value s   ON s.value   = c.stop_id
      JOIN text_value src ON src.value = c.source
      JOIN text_value hb  ON hb.value  = c.headboard
      JOIN text_value hs  ON hs.value  = c.headsign;
`);

const moved = db.prepare("SELECT COUNT(*) AS n FROM call_row").get() as {
  n: number;
};
if (moved.n !== before.n) {
  db.exec("ROLLBACK");
  throw new Error(
    `row count changed: ${before.n} -> ${moved.n}. A join dropped rows; aborting.`,
  );
}

// Verify against the ORIGINAL table while both still exist. Every column of every row, compared in
// SQL so the whole 1.07M is checked rather than a sample.
const view = `
  SELECT c.id, c.vehicle_no, r.value AS route_no, s.value AS stop_id, c.at, c.heard_at,
         src.value AS source, hb.value AS headboard, hs.value AS headsign, c.up, c.tentative
    FROM call_row c
    JOIN text_value r ON r.id = c.route_no
    JOIN text_value s ON s.id = c.stop_id
    JOIN text_value src ON src.id = c.source
    JOIN text_value hb ON hb.id = c.headboard
    JOIN text_value hs ON hs.id = c.headsign`;
const mismatched = db
  .prepare(
    `SELECT COUNT(*) AS n FROM call o JOIN (${view}) v ON v.id = o.id
      WHERE v.vehicle_no IS NOT o.vehicle_no OR v.route_no IS NOT o.route_no
         OR v.stop_id IS NOT o.stop_id OR v.at IS NOT o.at OR v.heard_at IS NOT o.heard_at
         OR v.source IS NOT o.source OR v.headboard IS NOT o.headboard
         OR v.headsign IS NOT o.headsign OR v.up IS NOT o.up OR v.tentative IS NOT o.tentative`,
  )
  .get() as { n: number };
const orphaned = db
  .prepare(
    `SELECT COUNT(*) AS n FROM call o LEFT JOIN call_row c ON c.id = o.id WHERE c.id IS NULL`,
  )
  .get() as { n: number };
if (mismatched.n > 0 || orphaned.n > 0) {
  db.exec("ROLLBACK");
  throw new Error(
    `verification failed: ${mismatched.n} rows differ, ${orphaned.n} missing. Aborting.`,
  );
}
console.info(
  `verified: all ${before.n.toLocaleString()} rows round-trip identically`,
);

db.exec(`
  DROP TABLE call;
  CREATE VIEW call AS ${view};
  CREATE INDEX call_at      ON call_row (at);
  CREATE INDEX call_vehicle ON call_row (vehicle_no, at);
  CREATE INDEX call_route   ON call_row (route_no, at);
  CREATE INDEX call_key     ON call_row (vehicle_no, route_no, stop_id, at);
`);
db.exec("COMMIT");
db.exec("VACUUM");

const after = db.prepare("SELECT COUNT(*) AS n FROM call").get() as {
  n: number;
};
const dict = db.prepare("SELECT COUNT(*) AS n FROM text_value").get() as {
  n: number;
};
db.close();

const mb = (p: string) => fs.statSync(p).size / 1e6;
console.info(
  `through the view: ${after.n.toLocaleString()} calls · dictionary ${dict.n} strings\n` +
    `${mb(sourcePath).toFixed(1)} MB -> ${mb(outPath).toFixed(1)} MB ` +
    `(${(100 * (1 - mb(outPath) / mb(sourcePath))).toFixed(1)}% smaller) in ${((Date.now() - started) / 1000).toFixed(1)}s`,
);
