import assert from "node:assert/strict";
import { mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, test } from "node:test";

// DB_PATH is read at import, so point it at a scratch directory first.
const dir = mkdtempSync(join(tmpdir(), "gtfs-db-test-"));
process.env.GTFS_DATA_DIR = dir;
const feed = (path: string, value: number) => {
  const db = new DatabaseSync(path);
  db.exec(
    `CREATE TABLE marker (value INTEGER); INSERT INTO marker VALUES (${value});`,
  );
  db.close();
};
feed(join(dir, "gtfs.sqlite"), 1);

let db: typeof import("./db");
const marker = () =>
  (db.getDb().prepare("SELECT value FROM marker").get() as { value: number })
    .value;

describe("checkForNewFeed", () => {
  before(async () => {
    db = await import("./db");
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  test("keeps the open database while the file is unchanged", () => {
    assert.equal(marker(), 1);
    assert.equal(db.checkForNewFeed(), false);
  });

  test("switches to a file renamed over the path and runs the hooks", () => {
    let hooks = 0;
    db.onFeedChange(() => hooks++);
    feed(join(dir, "gtfs.next.sqlite"), 2);
    renameSync(join(dir, "gtfs.next.sqlite"), join(dir, "gtfs.sqlite"));
    assert.equal(db.checkForNewFeed(), true);
    assert.equal(marker(), 2);
    assert.equal(hooks, 1);
    assert.equal(db.checkForNewFeed(), false);
  });
});
