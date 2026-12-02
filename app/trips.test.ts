import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { getTrips } from "./util";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stub /api/trips, recording every URL asked for. One trip per requested id, with calls when asked. */
const stub = () => {
  const urls: string[] = [];
  globalThis.fetch = (async (input: string) => {
    const url = new URL(String(input), "https://x");
    urls.push(url.pathname + url.search);
    const ids = (url.searchParams.get("trip_id") ?? "").split(",").filter(Boolean);
    const wantsCalls = url.searchParams.get("calls") === "1";
    return new Response(
      JSON.stringify(
        ids.map((id) => ({
          id,
          routeId: "R",
          ...(wantsCalls
            ? { calls: [{ stopId: "S1", sequence: 1 }] }
            : { calls: [] }),
        })),
      ),
      { status: 200 },
    );
  }) as typeof fetch;
  return urls;
};

// Selecting a vehicle asks for its trip from three places at once (selection wants the shape, timeline
// the calls, plus the origin lookup); the cache must collapse them into one request whatever order they
// arrive in. A record cached without calls once couldn't answer an ask that wanted them.
describe("getTrips — one trip, many askers", () => {
  const unique = (() => {
    let n = 0;
    return () => `trip-${++n}`;
  })();

  test("collapses concurrent asks into one request", async () => {
    const urls = stub();
    const id = unique();
    await Promise.all([
      getTrips({ tripIds: [id] }),
      getTrips({ tripIds: [id] }),
      getTrips({ tripIds: [id] }),
    ]);
    assert.equal(urls.length, 1, urls.join(" | "));
  });

  test("answers a later ask from the cache", async () => {
    const urls = stub();
    const id = unique();
    await getTrips({ tripIds: [id] });
    await getTrips({ tripIds: [id] });
    assert.equal(urls.length, 1, urls.join(" | "));
  });

  test("asks only for the ids it does not hold", async () => {
    const urls = stub();
    const held = unique();
    const fresh = unique();
    await getTrips({ tripIds: [held] });
    await getTrips({ tripIds: [held, fresh] });
    assert.equal(urls.length, 2);
    assert.match(urls[1], new RegExp(`trip_id=${fresh}$`));
  });

  // `at` decides whether a run counts as scheduled, so the same trip at two instants is two answers.
  test("keeps the debug instant out of the cache key's way", async () => {
    const urls = stub();
    const id = unique();
    await getTrips({ tripIds: [id] });
    await getTrips({ tripIds: [id], at: 1_700_000_000_000 });
    assert.equal(urls.length, 2, urls.join(" | "));
  });

  test("a block query is not served from the by-id cache", async () => {
    const urls = stub();
    await getTrips({ blockId: "B1" });
    assert.match(urls[0], /block_id=B1/);
  });
});
