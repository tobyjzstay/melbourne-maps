import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { blockStartAt } from "./archive-store";

// The archive has no index — a block's filename IS its position in time, so the lookup is only as
// correct as this parse. A name that fails to parse drops the block out of the listing silently, which
// would read as a gap in the capture rather than a bug.
describe("blockStartAt", () => {
  test("reads the archiver's own filename format", () => {
    assert.equal(
      blockStartAt("data/tram-archive/2026-09-11/2026-09-11T13-06-43-549Z.zst"),
      Date.parse("2026-09-11T13:06:43.549Z"),
    );
  });

  test("works on a bare filename as well as a path", () => {
    assert.equal(
      blockStartAt("2026-09-04T09-32-33-656Z.zst"),
      Date.parse("2026-09-04T09:32:33.656Z"),
    );
  });

  test("rejects anything that isn't one of ours", () => {
    assert.equal(blockStartAt("notes.zst"), null);
    assert.equal(blockStartAt("2026-09-11.zst"), null);
    // Close, but the milliseconds are missing — Date.parse would take it and land on the wrong instant.
    assert.equal(blockStartAt("2026-09-11T13-06-43Z.zst"), null);
  });

  test("keeps midnight on the right day", () => {
    assert.equal(
      blockStartAt("2026-09-11T00-00-00-000Z.zst"),
      Date.parse("2026-09-11T00:00:00.000Z"),
    );
  });
});
