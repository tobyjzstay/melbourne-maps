import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { tryFetch } from "./util";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Stub fetch with a script of outcomes, and record how many times it was called. */
const stub = (...outcomes: (Response | Error)[]) => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: string) => {
    calls.push(String(input));
    const next = outcomes[calls.length - 1] ?? outcomes[outcomes.length - 1];
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return calls;
};

const ok = () => new Response("{}", { status: 200 });
const serverError = () => new Response("", { status: 500 });
// Firefox's wording for an aborted request — the report this exists for.
const aborted = () =>
  Object.assign(new Error("The operation was aborted"), { name: "AbortError" });

describe("tryFetch", () => {
  test("returns the response when the request works", async () => {
    const calls = stub(ok());
    const res = await tryFetch("/api/gtfs/routes", undefined, []);
    assert.equal(res?.status, 200);
    assert.equal(calls.length, 1);
  });

  // The bug: an aborted fetch REJECTS, and every loader calls it outside its try/catch, so the
  // rejection escaped into a bare .then() and left the app with no routes and no way back.
  test("resolves to null instead of rejecting when the request is aborted", async () => {
    stub(aborted());
    const res = await tryFetch(
      "/api/gtfs/shapes?main_only=true",
      undefined,
      [0],
    );
    assert.equal(res, null);
  });

  test("retries a rejection and returns the eventual success", async () => {
    const calls = stub(aborted(), aborted(), ok());
    const res = await tryFetch(
      "/api/gtfs/shapes?main_only=true",
      undefined,
      [0, 0],
    );
    assert.equal(res?.status, 200);
    assert.equal(calls.length, 3, "two failures then the success");
  });

  test("gives up after the last backoff", async () => {
    const calls = stub(aborted());
    const res = await tryFetch("/api/gtfs/routes", undefined, [0, 0]);
    assert.equal(res, null);
    assert.equal(calls.length, 3, "the first try plus one per backoff");
  });

  // An HTTP error is an answer, not a dropped connection — the caller reads the status itself.
  test("does not retry an HTTP error", async () => {
    const calls = stub(serverError());
    const res = await tryFetch("/api/gtfs/routes", undefined, [0, 0]);
    assert.equal(res?.status, 500);
    assert.equal(calls.length, 1);
  });

  test("honours a caller's own abort rather than fighting it", async () => {
    const controller = new AbortController();
    controller.abort();
    const calls = stub(aborted());
    const res = await tryFetch(
      "/api/gtfs/routes",
      { signal: controller.signal },
      [0, 0],
    );
    assert.equal(res, null);
    assert.equal(calls.length, 1, "no retry once the caller has cancelled");
  });
});

describe("tryFetch — sharing a request in flight", () => {
  /** A fetch that does not resolve until released, so two callers really do overlap. */
  const deferred = () => {
    const calls: string[] = [];
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => (release = resolve));
    globalThis.fetch = (async (input: string) => {
      calls.push(String(input));
      return pending;
    }) as typeof fetch;
    return { calls, release };
  };

  // StrictMode calls every loader twice, ~30ms apart. Both should ride one request.
  test("a second caller joins the first rather than opening its own", async () => {
    const { calls, release } = deferred();
    const first = tryFetch("/api/gtfs/shapes?main_only=true", undefined, []);
    const second = tryFetch("/api/gtfs/shapes?main_only=true", undefined, []);
    release(new Response('{"geometries":[]}', { status: 200 }));
    const [a, b] = await Promise.all([first, second]);
    assert.equal(calls.length, 1, "one request for two callers");
    assert.equal(a?.status, 200);
    assert.equal(b?.status, 200);
  });

  // Sharing a Response is only useful if both callers can actually read the body.
  test("both callers can read the body independently", async () => {
    const { release } = deferred();
    const first = tryFetch("/api/gtfs/routes", undefined, []);
    const second = tryFetch("/api/gtfs/routes", undefined, []);
    release(new Response('{"hello":"world"}', { status: 200 }));
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(await a!.json(), { hello: "world" });
    assert.deepEqual(await b!.json(), { hello: "world" });
  });

  test("a later caller gets its own request once the first has finished", async () => {
    const calls = stub(ok(), ok());
    await tryFetch("/api/gtfs/routes", undefined, []);
    await tryFetch("/api/gtfs/routes", undefined, []);
    assert.equal(calls.length, 2, "not shared after it settled");
  });

  test("different urls are never shared", async () => {
    const { calls, release } = deferred();
    const first = tryFetch("/api/gtfs/routes", undefined, []);
    const second = tryFetch("/api/gtfs/stops", undefined, []);
    release(new Response("{}", { status: 200 }));
    await Promise.all([first, second]);
    assert.equal(calls.length, 2);
  });

  // A POST has a body and can have side effects, so two of them are two requests.
  test("does not share a POST", async () => {
    const { calls, release } = deferred();
    // The batch shape lookup, which is the app's one real POST — two different id lists must not be
    // collapsed into one request just because they share a url.
    const first = tryFetch(
      "/api/gtfs/shapes",
      { method: "POST", body: '{"shape_ids":["a"]}' },
      [],
    );
    const second = tryFetch(
      "/api/gtfs/shapes",
      { method: "POST", body: '{"shape_ids":["b"]}' },
      [],
    );
    release(new Response(null, { status: 204 }));
    await Promise.all([first, second]);
    assert.equal(calls.length, 2);
  });

  test("a shared failure is a failure for both callers", async () => {
    stub(aborted());
    const [a, b] = await Promise.all([
      tryFetch("/api/gtfs/routes", undefined, []),
      tryFetch("/api/gtfs/routes", undefined, []),
    ]);
    assert.equal(a, null);
    assert.equal(b, null);
  });
});
