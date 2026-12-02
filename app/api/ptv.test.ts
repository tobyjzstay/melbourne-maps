import assert from "node:assert/strict";
import { afterEach, before, describe, test } from "node:test";

// Read at import, so set before ptv.ts loads. No request leaves: fetch is stubbed per test.
process.env.PTV_DEV_ID = "test";
process.env.PTV_API_KEY = "test";
process.env.PTV_API_URL = "http://ptv.invalid";
let ptvGet: typeof import("./ptv").ptvGet;

const realFetch = globalThis.fetch;
let calls = 0;
const stubFetch = (respond: () => Promise<Response>) => {
  globalThis.fetch = (async () => {
    calls++;
    return respond();
  }) as typeof fetch;
};

describe("ptvGet", () => {
  before(async () => {
    ({ ptvGet } = await import("./ptv"));
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    calls = 0;
  });

  // In this order: the breaker is module state, and the outage test leaves it open.
  test("keeps asking after client errors", async () => {
    stubFetch(async () => new Response("{}", { status: 404 }));
    for (let attempt = 0; attempt < 5; attempt++)
      await assert.rejects(ptvGet("/v3/missing"), /404/);
    assert.equal(calls, 5);
  });

  test("fails fast after three outages in a row", async () => {
    stubFetch(async () => {
      throw new Error("timeout");
    });
    for (let attempt = 0; attempt < 3; attempt++)
      await assert.rejects(ptvGet("/v3/outage"), /timeout/);
    assert.equal(calls, 3);
    await assert.rejects(ptvGet("/v3/outage"), /marked down/);
    assert.equal(calls, 3);
  });
});
