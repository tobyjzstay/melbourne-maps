import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { fetchRealtimeFeed } from "./realtime-fetch";

const realFetch = globalThis.fetch;
const config = (url: string) => ({ key: undefined, keyHeader: "KeyID", url });
// Copied into a fresh ArrayBuffer-backed array, which is what Response accepts as a body.
const feedBytes = (id: string) =>
  new Uint8Array(
    transit_realtime.FeedMessage.encode({
      header: { gtfsRealtimeVersion: "2.0" },
      entity: [{ id }],
    }).finish(),
  );
const stubFetch = (respond: () => Promise<Response>) => {
  globalThis.fetch = (async () => respond()) as typeof fetch;
};

describe("fetchRealtimeFeed", () => {
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  test("decodes a good response", async () => {
    stubFetch(async () => new Response(feedBytes("a")));
    const feed = await fetchRealtimeFeed(
      "test",
      config("http://feed.invalid/good"),
    );
    assert.equal(feed?.entity?.[0]?.id, "a");
  });

  test("returns null on failure without a kept copy", async () => {
    stubFetch(async () => new Response("", { status: 503 }));
    assert.equal(
      await fetchRealtimeFeed("test", config("http://feed.invalid/none")),
      null,
    );
  });

  test("serves the last good copy within keepFor", async () => {
    const url = "http://feed.invalid/kept";
    stubFetch(async () => new Response(feedBytes("kept")));
    await fetchRealtimeFeed("test", config(url), { keepFor: 60_000 });
    stubFetch(async () => {
      throw new Error("timeout");
    });
    const feed = await fetchRealtimeFeed("test", config(url), {
      keepFor: 60_000,
    });
    assert.equal(feed?.entity?.[0]?.id, "kept");
  });
});
